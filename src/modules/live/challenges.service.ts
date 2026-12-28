import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ChallengeStatus, LiveStatus, NotificationType, Prisma, ReportStatus, ReportTargetType, Visibility, WalletEntryType } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { BLOCKED_COMMENT_MESSAGE, blockedComment } from '../../common/content-filter';
import { ACCEPT_SECONDS, CHALLENGE_SELECT, OPEN, PLATFORM_MINUTES, POT_POINTS_PER_COIN, Tier, VIEW_SECONDS, creatorLevel, levelError, potLevel, tierPoints } from './challenges';
import { LaunchDto, PlatformChallengeDto } from './dto';
import { LiveService } from './live.service';
import { WalletService } from './wallet.service';

type Tx = Prisma.TransactionClient;
type ChallengeView = Prisma.ChallengeGetPayload<{ select: typeof CHALLENGE_SELECT }>;
const TICK_SECONDS = 15;
const TAKEN_TTL_MS = 48 * 3_600_000; // un reto de Ventigo tomado y no empezado libera su cupo
const MIN_VIEWER_AGE_DAYS = 3; // cuentas recién creadas no cuentan para los premios que paga Ventigo
const HOLD_MS = 14 * 86_400_000; // los puntos esperan 14 días: hasta entonces un reto se puede anular
const OPEN_REPORT = [ReportStatus.OPEN, ReportStatus.IN_REVIEW];
const isDuplicate = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/**
 * Retos en vivo. Las monedas salen de la billetera al lanzar o sumar y quedan guardadas en el reto; al cerrarlo, o pasan
 * a puntos de quien lo cumplió o vuelven enteras a cada quien. No es una apuesta: nadie gana si el reto falla.
 * Orden de los candados: primero el reto, después la persona (si no, sumar y cerrar a la vez se trabarían entre sí).
 */
@Injectable()
export class ChallengeService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(ChallengeService.name);
  private timer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService, private readonly live: LiveService, private readonly wallet: WalletService) {}

  // ponytail: cada instancia cuenta solo las salas que tiene en memoria (igual que el chat). Con varias réplicas, los
  // segundos mirados se suman bien mientras cada persona esté conectada a una sola.
  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void Promise.all([this.sweep(), this.countViewers(TICK_SECONDS)]).catch((e) => this.log.error(e)), TICK_SECONDS * 1000);
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private tell(c: ChallengeView) {
    if (c.liveSessionId) this.live.emit(c.liveSessionId, 'challenge', c);
    return c;
  }
  private view(id: string, tx: Tx = this.prisma) {
    return tx.challenge.findUniqueOrThrow({ where: { id }, select: CHALLENGE_SELECT });
  }

  /** Retos cumplidos, seguidores y nivel de quien transmite. */
  async creator(userId: string) {
    const [done, followers] = await Promise.all([
      this.prisma.challenge.count({ where: { hostId: userId, status: ChallengeStatus.DONE } }),
      this.prisma.follow.count({ where: { followedId: userId } }),
    ]);
    return { done, followers, level: creatorLevel(done) };
  }

  private assertLevel(level: number, who: { followers: number; done: number }) {
    const error = levelError(level, who);
    if (error) throw new ForbiddenException({ code: 'CHALLENGE_LEVEL', message: error });
  }

  // ---------- Retos de quien mira ----------

  async launch(userId: string, liveId: string, dto: LaunchDto) {
    const text = dto.text.trim().replace(/\s+/g, ' ');
    if (text.length < 5) throw new BadRequestException('Escribe el reto (5 letras o más)');
    if (blockedComment(text)) throw new BadRequestException(BLOCKED_COMMENT_MESSAGE);
    const l = await this.prisma.liveSession.findFirst({
      where: { id: liveId, host: { blocking: { none: { blockedId: userId } } } }, select: { hostId: true, status: true, settings: true },
    });
    if (!l || !(await this.live.canWatch(userId, liveId))) throw new NotFoundException('LIVE no encontrado');
    if (l.status !== LiveStatus.LIVE) throw new ConflictException('El LIVE no está al aire');
    if (l.hostId === userId) throw new ForbiddenException('No puedes retarte a ti');
    if ((l.settings as { acceptsChallenges?: boolean } | null)?.acceptsChallenges !== true) {
      throw new ConflictException({ code: 'CHALLENGES_OFF', message: 'Este LIVE no está aceptando retos' });
    }
    this.assertLevel(potLevel(dto.coins), await this.creator(l.hostId));
    try {
      const r = await this.prisma.$transaction(async (tx) => {
        const c = await tx.challenge.create({
          data: { liveSessionId: liveId, hostId: l.hostId, launcherId: userId, text, expiresAt: new Date(Date.now() + ACCEPT_SECONDS * 1000) }, select: { id: true },
        });
        const coins = await this.putCoins(tx, c.id, userId, dto.coins);
        return { coins, challenge: await this.view(c.id, tx) };
      });
      this.tell(r.challenge);
      return r;
    } catch (e) {
      if (isDuplicate(e)) throw new ConflictException({ code: 'CHALLENGE_OPEN', message: 'Ya hay un reto en este LIVE. Espera a que termine' });
      throw e;
    }
  }

  /** Cualquiera que mira suma al pozo de un reto aceptado. */
  async stake(userId: string, id: string, coins: number) {
    const c = await this.prisma.challenge.findFirst({
      where: { id, platformId: null, host: { blocking: { none: { blockedId: userId } } } }, select: { hostId: true, liveSessionId: true },
    });
    if (!c?.liveSessionId || !(await this.live.canWatch(userId, c.liveSessionId))) throw new NotFoundException('Reto no encontrado');
    if (c.hostId === userId) throw new ForbiddenException('No puedes sumar a tu propio reto');
    const who = await this.creator(c.hostId);
    const r = await this.prisma.$transaction(async (tx) => {
      const [now] = await tx.$queryRaw<{ status: ChallengeStatus; pot: number }[]>`SELECT status, pot FROM challenges WHERE id = ${id} FOR UPDATE`;
      if (now?.status !== ChallengeStatus.ACCEPTED) throw new ConflictException('Este reto ya no recibe monedas');
      this.assertLevel(potLevel(now.pot + coins), who); // con el pozo de este instante: varios aportes a la vez no se saltan el límite
      const left = await this.putCoins(tx, id, userId, coins);
      return { coins: left, challenge: await this.view(id, tx) };
    });
    this.tell(r.challenge);
    return r;
  }

  private async putCoins(tx: Tx, challengeId: string, userId: string, amount: number) {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`; // un gasto a la vez por persona
    const { coins } = await this.wallet.balance(userId, tx);
    if (coins < amount) throw new ConflictException({ code: 'NO_COINS', message: `Te faltan ${amount - coins} monedas`, missing: amount - coins });
    const s = await tx.challengeStake.create({ data: { challengeId, userId, coins: amount }, select: { id: true } });
    await tx.walletEntry.create({
      data: { userId, type: WalletEntryType.CHALLENGE_STAKE, coins: -amount, referenceType: 'challenge', referenceId: challengeId, idempotencyKey: `stake:${s.id}` },
    });
    await tx.challenge.update({ where: { id: challengeId }, data: { pot: { increment: amount } } });
    return coins - amount;
  }

  // ---------- Quien transmite ----------

  private async own(hostId: string, id: string) {
    const c = await this.prisma.challenge.findFirst({ where: { id, hostId }, select: { id: true, liveSession: { select: { status: true } } } });
    if (!c) throw new NotFoundException('Reto no encontrado');
    return c;
  }

  async answer(hostId: string, id: string, accept: boolean) {
    await this.own(hostId, id);
    if (!accept) return this.close(id, ChallengeStatus.PENDING, ChallengeStatus.REJECTED);
    const { count } = await this.prisma.challenge.updateMany({
      where: { id, status: ChallengeStatus.PENDING, expiresAt: { gt: new Date() }, liveSession: { status: LiveStatus.LIVE } },
      data: { status: ChallengeStatus.ACCEPTED, expiresAt: null },
    });
    if (!count) throw new ConflictException('Este reto ya venció');
    return this.tell(await this.view(id));
  }

  /** «Cumplido» o «Me rindo»: lo marca quien lo hizo. Quien crea que hizo trampa, lo denuncia. */
  async finish(hostId: string, id: string, done: boolean) {
    const c = await this.own(hostId, id);
    if (done && c.liveSession?.status !== LiveStatus.LIVE) throw new ConflictException('El LIVE ya terminó: las monedas vuelven a quienes las pusieron');
    return this.close(id, ChallengeStatus.ACCEPTED, done ? ChallengeStatus.DONE : ChallengeStatus.GAVE_UP);
  }

  /** Cierra el reto una sola vez y reparte: puntos si se cumplió, monedas de vuelta si no. */
  private async close(id: string, from: ChallengeStatus, to: ChallengeStatus) {
    const c = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.challenge.updateMany({ where: { id, status: from }, data: { status: to, resolvedAt: new Date() } });
      if (!count) return null;
      if (to !== ChallengeStatus.DONE) {
        await this.refund(tx, id);
        return this.view(id, tx);
      }
      const now = await tx.challenge.findUniqueOrThrow({ where: { id }, select: { hostId: true, pot: true, platform: { select: { tiers: true } } } });
      const viewers = now.platform ? await tx.challengeView.count({ where: { challengeId: id, seconds: { gte: VIEW_SECONDS } } }) : 0;
      const points = now.platform ? tierPoints(now.platform.tiers as unknown as Tier[], viewers) : Math.floor(now.pot * POT_POINTS_PER_COIN);
      await tx.challenge.update({ where: { id }, data: { prizePoints: points, viewers } });
      if (points) {
        await tx.walletEntry.create({
          data: { userId: now.hostId, type: WalletEntryType.CHALLENGE_PRIZE, points, referenceType: 'challenge', referenceId: id, idempotencyKey: `challenge:${id}:prize` },
        });
      }
      return this.view(id, tx);
    });
    if (!c) throw new ConflictException('Este reto ya terminó');
    return this.tell(c);
  }

  private async refund(tx: Tx, id: string) {
    const stakes = await tx.challengeStake.findMany({ where: { challengeId: id }, select: { id: true, userId: true, coins: true } });
    await tx.walletEntry.createMany({
      data: stakes.map((s) => ({
        userId: s.userId, type: WalletEntryType.CHALLENGE_REFUND, coins: s.coins, referenceType: 'challenge', referenceId: id, idempotencyKey: `stake:${s.id}:refund`,
      })),
    });
  }

  /** Cierra lo que se quedó sin respuesta, lo que pasó de tiempo y lo que dejó abierto un LIVE que terminó. */
  async sweep(now = new Date()) {
    const late = await this.prisma.challenge.findMany({
      where: {
        OR: [
          { status: { in: OPEN }, OR: [{ expiresAt: { lt: now } }, { liveSession: { status: { not: LiveStatus.LIVE } } }] },
          { status: ChallengeStatus.TAKEN, platform: { OR: [{ endsAt: { lt: now } }, { closedAt: { not: null } }] } },
          { status: ChallengeStatus.TAKEN, platformId: { not: null }, liveSessionId: null, createdAt: { lt: new Date(now.getTime() - TAKEN_TTL_MS) } },
        ],
      },
      select: { id: true, status: true }, take: 200,
    });
    for (const c of late) {
      await this.close(c.id, c.status, ChallengeStatus.EXPIRED).catch((e) => {
        if (!(e instanceof ConflictException)) this.log.error(e); // Conflict: lo cerró otra instancia o la persona
      });
    }
  }

  // ---------- Retos de Ventigo ----------

  async createPlatform(actorId: string, dto: PlatformChallengeDto, ip: string) {
    const tiers = [...dto.tiers].sort((a, b) => a.viewers - b.viewers).map(({ viewers, soles }) => ({ viewers, soles }));
    if (tiers.some((t, i) => i > 0 && (t.viewers === tiers[i - 1].viewers || t.soles <= tiers[i - 1].soles))) {
      throw new BadRequestException('Cada escalón debe pedir más gente y pagar más que el anterior');
    }
    if (new Date(dto.endsAt) <= new Date()) throw new BadRequestException('La fecha límite ya pasó');
    return this.prisma.$transaction(async (tx) => {
      const p = await tx.platformChallenge.create({ data: { ...dto, tiers, endsAt: new Date(dto.endsAt), createdById: actorId } });
      await tx.auditLog.create({
        data: { actorId, action: 'challenge.platform.create', entityType: 'platform_challenge', entityId: p.id, after: { title: p.title, tiers, slots: p.slots }, ipAddress: ip },
      });
      return p;
    });
  }

  async closePlatform(actorId: string, id: string, ip: string) {
    const { count } = await this.prisma.platformChallenge.updateMany({ where: { id, closedAt: null }, data: { closedAt: new Date() } });
    if (!count) throw new NotFoundException('Ese reto no existe o ya estaba cerrado');
    await this.prisma.auditLog.create({ data: { actorId, action: 'challenge.platform.close', entityType: 'platform_challenge', entityId: id, ipAddress: ip } });
    return { ok: true };
  }

  /** Los abiertos y los que esta persona ya tomó, con cupos y si llega al nivel. */
  async platforms(userId: string) {
    const now = new Date();
    const [list, who] = await Promise.all([
      this.prisma.platformChallenge.findMany({
        where: { OR: [{ closedAt: null, endsAt: { gt: now } }, { challenges: { some: { hostId: userId } } }] }, orderBy: { createdAt: 'desc' }, take: 50,
        select: {
          id: true, title: true, description: true, level: true, tiers: true, slots: true, endsAt: true, closedAt: true,
          challenges: { where: { hostId: userId }, select: { id: true, status: true, viewers: true, prizePoints: true, liveSessionId: true } },
          _count: { select: { challenges: { where: { status: { not: ChallengeStatus.EXPIRED } } } } },
        },
      }),
      this.creator(userId),
    ]);
    return list.map(({ challenges, _count, closedAt, ...p }) => ({
      ...p, open: !closedAt && p.endsAt > now, slotsLeft: Math.max(0, p.slots - _count.challenges), mine: challenges[0] ?? null, locked: levelError(p.level, who),
    }));
  }

  async take(userId: string, platformId: string) {
    const p = await this.prisma.platformChallenge.findUnique({ where: { id: platformId }, select: { title: true, level: true, slots: true, endsAt: true, closedAt: true } });
    if (!p || p.closedAt || p.endsAt <= new Date()) throw new NotFoundException('Ese reto ya cerró');
    if (!(await this.prisma.user.count({ where: { id: userId, emailVerifiedAt: { not: null } } }))) throw new ForbiddenException({ code: 'EMAIL_NOT_VERIFIED', message: 'Verifica tu correo para tomar retos' });
    this.assertLevel(p.level, await this.creator(userId));
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM platform_challenges WHERE id = ${platformId} FOR UPDATE`; // el último cupo es de una sola persona
        if ((await tx.challenge.count({ where: { platformId, status: { not: ChallengeStatus.EXPIRED } } })) >= p.slots) throw new ConflictException('Ya no quedan cupos');
        await tx.challenge.create({ data: { platformId, hostId: userId, text: p.title, status: ChallengeStatus.TAKEN } });
      });
    } catch (e) {
      if (isDuplicate(e)) throw new ConflictException('Ya tomaste este reto');
      throw e;
    }
    return this.platforms(userId);
  }

  /** Empieza en un LIVE público propio: desde aquí se cuenta quién mira, hasta 30 minutos. */
  async startPlatform(hostId: string, id: string, liveId: string) {
    const l = await this.prisma.liveSession.findFirst({ where: { id: liveId, hostId, status: LiveStatus.LIVE }, select: { visibility: true } });
    if (!l) throw new ConflictException('Primero empieza tu LIVE');
    if (l.visibility !== Visibility.PUBLIC) throw new ConflictException('Los retos de Ventigo se hacen en un LIVE para todos');
    try {
      const { count } = await this.prisma.challenge.updateMany({
        where: { id, hostId, status: ChallengeStatus.TAKEN, platform: { closedAt: null, endsAt: { gt: new Date() } } },
        data: { status: ChallengeStatus.ACCEPTED, liveSessionId: liveId, expiresAt: new Date(Date.now() + PLATFORM_MINUTES * 60_000) },
      });
      if (!count) throw new NotFoundException('Ese reto ya no está disponible');
    } catch (e) {
      if (isDuplicate(e)) throw new ConflictException({ code: 'CHALLENGE_OPEN', message: 'Ya hay un reto en este LIVE. Termínalo primero' });
      throw e;
    }
    return this.tell(await this.view(id));
  }

  /** Suma [seconds] a cada cuenta verificada que mira un reto de Ventigo (una vez por cuenta, aunque tenga dos pantallas). */
  async countViewers(seconds: number) {
    const list = await this.prisma.challenge.findMany({
      where: { status: ChallengeStatus.ACCEPTED, platformId: { not: null }, liveSessionId: { not: null } }, select: { id: true, hostId: true, liveSessionId: true, viewers: true },
    });
    for (const c of list) {
      const sockets = (await this.live.server?.in(c.liveSessionId!).fetchSockets()) ?? [];
      const ids = [...new Set(sockets.map((s) => (s.data.user as { id: string } | null | undefined)?.id))].filter((x): x is string => !!x && x !== c.hostId);
      if (!ids.length) continue;
      await this.prisma.$executeRaw`
        INSERT INTO challenge_views ("challengeId", "userId", seconds)
        SELECT ${c.id}, u.id, ${seconds}::int FROM users u WHERE u.id = ANY(${ids}) AND u."emailVerifiedAt" IS NOT NULL AND u.status::text NOT IN ('BANNED', 'SUSPENDED', 'DELETED')
          AND u."createdAt" < (now() AT TIME ZONE 'UTC') - make_interval(days => ${MIN_VIEWER_AGE_DAYS}::int)
        ON CONFLICT ("challengeId", "userId") DO UPDATE SET seconds = challenge_views.seconds + EXCLUDED.seconds`;
      const viewers = await this.prisma.challengeView.count({ where: { challengeId: c.id, seconds: { gte: VIEW_SECONDS } } });
      if (viewers === c.viewers) continue;
      const { count } = await this.prisma.challenge.updateMany({ where: { id: c.id, status: ChallengeStatus.ACCEPTED }, data: { viewers } });
      if (count) this.tell(await this.view(c.id));
    }
  }

  // ---------- Moderación ----------

  /** Retos con denuncias abiertas. */
  async reported() {
    const reports = await this.prisma.report.findMany({
      where: { targetType: ReportTargetType.CHALLENGE, status: { in: OPEN_REPORT } }, orderBy: { createdAt: 'asc' }, take: 200,
      select: { id: true, targetId: true, reason: true, details: true, createdAt: true, reporter: { select: { id: true, username: true } } },
    });
    const list = await this.prisma.challenge.findMany({
      where: { id: { in: [...new Set(reports.map((r) => r.targetId))] } },
      select: { ...CHALLENGE_SELECT, resolvedAt: true, createdAt: true, host: { select: { id: true, username: true, displayName: true } }, _count: { select: { stakes: true } } },
    });
    return list.map((c) => ({ ...c, voidable: this.voidable(c), reports: reports.filter((r) => r.targetId === c.id) }));
  }

  private voidable(c: { status: ChallengeStatus; resolvedAt: Date | null }) {
    return c.status === ChallengeStatus.DONE && !!c.resolvedAt && c.resolvedAt.getTime() > Date.now() - HOLD_MS;
  }

  /** Anular un reto cumplido (los puntos siguen en espera: se quitan y las monedas vuelven) o descartar las denuncias. */
  async resolveReport(actorId: string, id: string, cancel: boolean, note: string, ip: string) {
    const c = await this.prisma.challenge.findUnique({ where: { id }, select: { hostId: true, status: true, resolvedAt: true, prizePoints: true, text: true } });
    if (!c) throw new NotFoundException('Reto no encontrado');
    if (cancel && !this.voidable(c)) throw new ConflictException('Solo se anula un reto cumplido en los últimos 14 días');
    await this.prisma.$transaction(async (tx) => {
      if (cancel) {
        // resolvedAt no cambia: los puntos anulados salen de «en espera» el mismo día en que habrían quedado libres.
        const { count } = await tx.challenge.updateMany({ where: { id, status: ChallengeStatus.DONE }, data: { status: ChallengeStatus.VOIDED } });
        if (!count) throw new ConflictException('Este reto ya se anuló');
        if (c.prizePoints) {
          await tx.walletEntry.create({
            data: {
              userId: c.hostId, type: WalletEntryType.CHALLENGE_PRIZE, points: -c.prizePoints, referenceType: 'challenge', referenceId: id,
              idempotencyKey: `challenge:${id}:void`, note, createdById: actorId,
            },
          });
        }
        await this.refund(tx, id);
        await tx.notification.create({ data: { userId: c.hostId, type: NotificationType.SYSTEM, payload: { kind: 'CHALLENGE_VOID', text: c.text, reason: note } } });
      }
      await tx.report.updateMany({
        where: { targetType: ReportTargetType.CHALLENGE, targetId: id, status: { in: OPEN_REPORT } },
        data: { status: cancel ? ReportStatus.ACTIONED : ReportStatus.DISMISSED, resolvedById: actorId, resolvedAt: new Date() },
      });
      await tx.auditLog.create({
        data: { actorId, action: cancel ? 'challenge.void' : 'challenge.dismiss', entityType: 'challenge', entityId: id, after: { points: c.prizePoints }, reason: note, ipAddress: ip },
      });
    });
    return { id, voided: cancel };
  }
}
