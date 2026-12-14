import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  BlockKind, ChatMessageStatus, CreditEntryType, CreditReservationStatus, HoldStatus, LiveMode, LiveStatus, ModerationActionType, NotificationType, Prisma,
  ProductStatus, StoreStatus, VerificationStatus, Visibility,
} from '@prisma/client';
import { randomBytes } from 'crypto';
import { Namespace } from 'socket.io';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { CommerceService } from '../commerce/commerce.service';
import { HOLD_CHOICES, MAX_ACTIVE_HOLDS, discounted, holdMinutesOf } from '../commerce/pricing';
import { Perm, StoreAccessService, can } from '../commerce/store-access';
import { CreateLiveDto, GameDto, LiveSettingsDto, OfferDto, ProductRefDto } from './dto';
import { HoldGate } from './gate';
import { matchOption, parseHoldIntent } from './intent';
import { HIDDEN_OWNER } from '../videos/feed.service';
import { STRIKE_WINDOW_DAYS } from '../moderation/strikes';
import { BLOCKED_COMMENT_MESSAGE, blockedComment } from '../../common/content-filter';

// Para transmitir (como TikTok): cuenta con estos días, o tienda ya verificada, y sin sanciones recientes.
export const LIVE_MIN_ACCOUNT_DAYS = 7;

export const MIN_CREDIT_SECONDS = 60;
export const MAX_RESERVE_SECONDS = 4 * 3600; // un LIVE comercial reserva hasta 4 h de saldo
export const GAME_SECONDS = 15; // 12 s en pantalla + margen por la latencia del video
export const COUPON_GRACE_MINUTES = 30; // al terminar el LIVE el cupón dura lo que un separado
export const ABANDON_MS = 15 * 60_000; // cerrar la app deja el LIVE en pausa; si no vuelve en este tiempo, se termina


const USER_CARD = { id: true, username: true, displayName: true, avatarUrl: true } satisfies Prisma.UserSelect;
const PRODUCT_CARD = {
  id: true, title: true, price: true, currency: true, stock: true, images: true, options: true, variantGroups: true, variants: { select: { label: true, stock: true } },
} satisfies Prisma.ProductSelect;
const ACTIVE = [LiveStatus.CREATED, LiveStatus.LIVE];
const dateEs = (d: Date) => d.toLocaleDateString('es-PE', { day: 'numeric', month: 'long', year: 'numeric' });

// Opciones del LIVE (botón ⋯ de quien transmite). Lo nuevo viene encendido; lo que más tapa el video, apagado.
// Yapa: meta de pedidos del LIVE (0 = sin yapa) y lo que la tienda regala al llegar. holdMinutes: cuánto se guarda lo separado.
/** Productos encendidos a la vez en la vitrina de un LIVE. */
export const MAX_SHOWCASE = 6;

export type LiveSettings = { commentToHold: boolean; keyword: string; announce: boolean; showChat: boolean; showHolds: boolean; yapaGoal: number; yapaPrize: string; holdMinutes: number };
export const DEFAULT_SETTINGS: LiveSettings = { commentToHold: true, keyword: '', announce: true, showChat: true, showHolds: false, yapaGoal: 0, yapaPrize: '', holdMinutes: 30 };
const settingsOf = (j: Prisma.JsonValue | null | undefined): LiveSettings => ({
  ...DEFAULT_SETTINGS,
  ...(j && typeof j === 'object' && !Array.isArray(j) ? (j as Partial<LiveSettings>) : {}),
});

/** Respuesta privada a quien escribió «lo quiero» (va en el ack del chat, solo la recibe esa persona). */
export type HoldReply =
  | { status: 'HELD'; product: { id: string; title: string }; option: string | null; hold: { id: string; unitPrice: Prisma.Decimal; expiresAt: Date; offerId: string | null } }
  | { status: 'CHOOSE'; product: { id: string; title: string }; options: { label: string; stock: number }[] }
  | { status: 'SOLD_OUT' | 'ALREADY' | 'LIMIT' | 'OWN'; product: { id: string; title: string } }
  | { status: 'NO_PRODUCT' | 'NOT_FOUND' | 'BUSY' };
const withCode = <T extends { id: string }>(p: T, ids: string[]) => ({ ...p, code: ids.indexOf(p.id) + 1 || null });
const PRIVATE_LIVE: Visibility[] = [Visibility.FRIENDS, Visibility.CLOSE_FRIENDS];

@Injectable()
export class LiveService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(LiveService.name);
  private timer?: NodeJS.Timeout;
  private hostGone = new Map<string, number>(); // LIVE → desde cuándo su sala no tiene video
  private codes = new Map<string, { at: number; ids: string[] }>(); // tienda → productos en orden de creación
  private gate!: HoldGate;
  // Un pedido a la vez por persona: así el tope de 10 y «1 por producto» no se saltan con pedidos simultáneos.
  // ponytail: vive en memoria de esta instancia; con varias réplicas, pasarlo a un candado en Redis.
  private inflight = new Set<string>();
  private lastHold = new Map<string, number>();
  server?: Namespace; // lo asigna el gateway al iniciar
  private lastChat = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly commerce: CommerceService,
    private readonly access: StoreAccessService,
  ) {}

  onModuleInit() {
    this.gate = new HoldGate(this.config.get<string>('REDIS_URL'), Math.max(...HOLD_CHOICES) * 60);
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => this.sweep().catch((e) => this.log.error(e)), 15_000);
  }
  onModuleDestroy() {
    clearInterval(this.timer);
    this.gate?.close();
  }

  emit(liveId: string, event: string, data: unknown) {
    this.server?.to(liveId).emit(event, data);
  }
  viewers(liveId: string) {
    return this.server?.adapter.rooms.get(liveId)?.size ?? 0;
  }

  // Juegos sin resolver (si el proceso se reinició antes del temporizador) y LIVEs comerciales sin saldo.
  async sweep(now = new Date()) {
    const games = await this.prisma.liveGame.findMany({ where: { resolvedAt: null, endsAt: { lt: now } }, select: { id: true } });
    for (const g of games) await this.resolveGame(g.id);
    await this.enforceAudience();
    await this.endAbandoned(now.getTime());
    await this.endRevokedTeamLives();
    const reservations = await this.prisma.creditReservation.findMany({
      where: { status: CreditReservationStatus.ACTIVE, liveSession: { status: LiveStatus.LIVE } },
      select: { reservedSeconds: true, liveSession: { select: { id: true, hostId: true, startedAt: true } } },
    });
    for (const r of reservations) {
      const elapsed = (now.getTime() - (r.liveSession.startedAt?.getTime() ?? now.getTime())) / 1000;
      if (elapsed >= r.reservedSeconds) await this.end(r.liveSession.hostId, r.liveSession.id, 'Se acabó el saldo de minutos');
    }
  }

  // Si a quien transmite lo sacan del equipo, le quitan el LIVE o suspenden la tienda, su LIVE se corta (lo paga la dueña).
  private async endRevokedTeamLives() {
    const lives = await this.prisma.liveSession.findMany({
      where: { status: { in: ACTIVE }, mode: LiveMode.COMMERCE, storeId: { not: null } },
      select: { id: true, hostId: true, storeId: true },
    });
    for (const l of lives) {
      const a = await this.access.access(l.hostId, l.storeId);
      if (!a || !can(a, 'LIVE') || a.status !== StoreStatus.ACTIVE) await this.end(l.hostId, l.id, 'Ya no tienes permiso para vender en vivo con esta tienda');
    }
  }

  // ---------- Ciclo de vida ----------

  creditBalance(userId: string, tx: Prisma.TransactionClient = this.prisma) {
    return tx.creditLedger.aggregate({ where: { userId }, _sum: { secondsDelta: true } }).then((r) => r._sum.secondsDelta ?? 0);
  }

  /** El LIVE que esta persona dejó abierto (preparado o al aire), o null. */
  async mine(hostId: string) {
    return (await this.prisma.liveSession.findFirst({ where: { hostId, status: { in: ACTIVE } }, select: { id: true, title: true, status: true, mode: true } })) ?? null;
  }

  // Una falta (WARN) deja sin LIVE durante la ventana: devuelve hasta cuándo, o null.
  private async liveBanUntil(userId: string) {
    const strike = await this.prisma.moderationAction.findFirst({
      where: { targetUserId: userId, action: ModerationActionType.WARN, createdAt: { gt: new Date(Date.now() - STRIKE_WINDOW_DAYS * 86_400_000) } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    return strike ? new Date(strike.createdAt.getTime() + STRIKE_WINDOW_DAYS * 86_400_000) : null;
  }

  // LIVE social: cualquiera con correo verificado. LIVE comercial: tienda aprobada y saldo de minutos.
  private async assertCanBroadcast(user: AuthUser) {
    const [until, verifiedStore] = await Promise.all([
      this.liveBanUntil(user.id),
      this.prisma.store.findFirst({ where: { ownerId: user.id, verificationStatus: VerificationStatus.APPROVED }, select: { id: true } }),
    ]);
    if (until) throw new ForbiddenException({ code: 'LIVE_STRIKE', message: `Tienes una sanción reciente. Podrás hacer LIVE desde el ${dateEs(until)}` });
    if (!verifiedStore && user.createdAt > new Date(Date.now() - LIVE_MIN_ACCOUNT_DAYS * 86_400_000)) {
      throw new ForbiddenException({ code: 'LIVE_ACCOUNT_TOO_NEW', message: `Podrás hacer LIVE cuando tu cuenta tenga ${LIVE_MIN_ACCOUNT_DAYS} días` });
    }
  }

  async create(user: AuthUser, dto: CreateLiveDto) {
    if (!user.emailVerifiedAt) throw new ForbiddenException({ code: 'EMAIL_NOT_VERIFIED', message: 'Verifica tu correo para transmitir' });
    await this.assertCanBroadcast(user);
    if (await this.prisma.liveSession.findFirst({ where: { hostId: user.id, status: { in: ACTIVE } }, select: { id: true } })) {
      throw new ConflictException({ code: 'LIVE_ALREADY_ACTIVE', message: 'Ya tienes un LIVE abierto. Termínalo antes de crear otro' });
    }
    let storeId: string | undefined;
    if (dto.mode === LiveMode.COMMERCE) {
      // La tienda elegida (la dueña, un administrador con permiso de LIVE o quien presenta). Los minutos los pone la dueña.
      const a = await this.access.access(user.id, dto.storeId);
      if (!a) throw new BadRequestException({ code: 'NO_STORE', message: 'Abre tu tienda para vender en vivo' });
      await this.access.require(user.id, a.storeId, 'LIVE', { active: false });
      // Las faltas de los LIVE de la tienda caen en la cuenta de la dueña: con una falta, nadie del equipo vende en vivo por ella.
      const ownerBan = a.ownerId !== user.id ? await this.liveBanUntil(a.ownerId) : null;
      if (ownerBan) throw new ForbiddenException({ code: 'STORE_LIVE_STRIKE', message: `Esta tienda tiene una sanción. Podrá hacer LIVE desde el ${dateEs(ownerBan)}` });
      const store = await this.prisma.store.findUniqueOrThrow({ where: { id: a.storeId }, select: { id: true, status: true, verificationStatus: true } });
      if (store.status !== StoreStatus.ACTIVE || store.verificationStatus !== VerificationStatus.APPROVED) {
        throw new ForbiddenException({ code: 'STORE_NOT_APPROVED', message: 'Esta tienda aún no está aprobada para vender en vivo' });
      }
      if ((await this.creditBalance(a.ownerId)) < MIN_CREDIT_SECONDS) {
        throw new ForbiddenException({ code: 'NO_CREDITS', message: a.ownerId === user.id ? 'No tienes minutos para un LIVE de venta' : 'La tienda no tiene minutos para un LIVE de venta. Avísale a la dueña' });
      }
      storeId = store.id;
    }
    const visibility = dto.visibility ?? Visibility.PUBLIC;
    if (visibility !== Visibility.PUBLIC && dto.mode === LiveMode.COMMERCE) {
      throw new BadRequestException({ code: 'COMMERCE_IS_PUBLIC', message: 'Los LIVE de venta son para toda la comunidad. Para amigos usa un LIVE social' });
    }
    return this.prisma.liveSession.create({
      data: {
        hostId: user.id, mode: dto.mode, title: dto.title, description: dto.description, storeId, visibility, status: LiveStatus.CREATED, provider: 'livekit',
        ...(dto.rulesAccepted && { rulesAcceptedAt: new Date() }),
      },
      select: { id: true, mode: true, status: true, title: true, visibility: true },
    });
  }

  // Público del LIVE: comunidad (todos), amigos (se siguen mutuamente) o súper amigos (lista elegida).
  // Un LIVE privado solo lo ven quien transmite y su público; para los demás "no existe".
  async canWatch(viewerId: string | null, id: string) {
    const l = await this.prisma.liveSession.findUnique({ where: { id }, select: { hostId: true, visibility: true } });
    if (!l) return false;
    if (!PRIVATE_LIVE.includes(l.visibility)) return true;
    if (!viewerId) return false;
    if (viewerId === l.hostId) return true;
    if (l.visibility === Visibility.FRIENDS) {
      return (await this.prisma.follow.count({ where: { OR: [{ followerId: viewerId, followedId: l.hostId }, { followerId: l.hostId, followedId: viewerId }] } })) === 2;
    }
    return !!(await this.prisma.closeFriend.findUnique({ where: { ownerId_friendId: { ownerId: l.hostId, friendId: viewerId } }, select: { ownerId: true } }));
  }

  // Quiénes pueden ver un LIVE privado (sin contar a quien transmite).
  private async audience(hostId: string, visibility: Visibility, take?: number) {
    if (visibility === Visibility.FRIENDS) {
      const rows = await this.prisma.follow.findMany({ where: { followerId: hostId, followed: { following: { some: { followedId: hostId } } } }, select: { followedId: true }, take });
      return rows.map((r) => r.followedId);
    }
    const rows = await this.prisma.closeFriend.findMany({ where: { ownerId: hostId }, select: { friendId: true }, take });
    return rows.map((r) => r.friendId);
  }

  private async assertWatch(viewerId: string | null, id: string) {
    if (!(await this.canWatch(viewerId, id))) throw new NotFoundException('LIVE no encontrado');
  }

  private async hostLive(hostId: string, id: string) {
    const l = await this.prisma.liveSession.findFirst({ where: { id, hostId }, select: { id: true, status: true, mode: true, storeId: true, startedAt: true, title: true, visibility: true, settings: true } });
    if (!l) throw new NotFoundException('LIVE no encontrado');
    return l;
  }

  async start(hostId: string, id: string) {
    const l = await this.hostLive(hostId, id);
    if (l.status !== LiveStatus.CREATED) throw new ConflictException('Este LIVE ya empezó o terminó');
    // Entre crear y empezar le pudieron quitar el permiso o suspender la tienda: se revisa otra vez antes de gastar minutos.
    if (l.mode === LiveMode.COMMERCE && l.storeId) await this.access.require(hostId, l.storeId, 'LIVE');
    await this.prisma.$transaction(async (tx) => {
      if (l.mode === LiveMode.COMMERCE) {
        // Paga los minutos la dueña de la tienda, aunque transmita alguien de su equipo.
        const payer = l.storeId ? (await tx.store.findUniqueOrThrow({ where: { id: l.storeId }, select: { ownerId: true } })).ownerId : hostId;
        const balance = await this.creditBalance(payer, tx);
        if (balance < MIN_CREDIT_SECONDS) throw new ForbiddenException({ code: 'NO_CREDITS', message: payer === hostId ? 'No tienes minutos para un LIVE de venta' : 'La tienda no tiene minutos para un LIVE de venta' });
        const reserved = Math.min(balance, MAX_RESERVE_SECONDS);
        await tx.creditReservation.create({ data: { liveSessionId: id, userId: payer, reservedSeconds: reserved } });
        await tx.creditLedger.create({ data: { userId: payer, type: CreditEntryType.RESERVE, secondsDelta: -reserved, referenceType: 'live_session', referenceId: id, idempotencyKey: `live:${id}:reserve` } });
      }
      const { count } = await tx.liveSession.updateMany({ where: { id, status: LiveStatus.CREATED }, data: { status: LiveStatus.LIVE, startedAt: new Date() } });
      if (!count) throw new ConflictException('Este LIVE ya empezó');
    });
    // ponytail: avisa a los primeros 1000 seguidores en la misma petición. Pasar a la outbox cuando haya creadores con más.
    // LIVE privado: se avisa solo a su público.
    const to = PRIVATE_LIVE.includes(l.visibility)
      ? await this.audience(hostId, l.visibility, 1000)
      : (await this.prisma.follow.findMany({ where: { followedId: hostId }, select: { followerId: true }, take: 1000 })).map((f) => f.followerId);
    if (to.length) {
      const { username: host } = await this.prisma.user.findUniqueOrThrow({ where: { id: hostId }, select: { username: true } });
      await this.prisma.notification.createMany({
        data: to.map((userId) => ({ userId, type: NotificationType.LIVE_STARTED, payload: { liveId: id, host, title: l.title, audience: l.visibility, closeFriends: l.visibility === Visibility.CLOSE_FRIENDS } })),
      });
    }
    return this.detail(hostId, id);
  }

  // Termina el LIVE: liquida los minutos usados, cierra la oferta y deja el cupón 30 min más para pagar lo separado.
  async end(hostId: string, id: string, reason?: string) {
    const l = await this.hostLive(hostId, id);
    if (!ACTIVE.includes(l.status as (typeof ACTIVE)[number])) return { id, status: l.status };
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.liveSession.updateMany({ where: { id, status: { in: ACTIVE } }, data: { status: LiveStatus.ENDED, endedAt: now, failureReason: reason } });
      if (!count) return;
      const r = await tx.creditReservation.findUnique({ where: { liveSessionId: id } });
      if (r && r.status === CreditReservationStatus.ACTIVE) {
        const used = Math.min(r.reservedSeconds, Math.ceil((now.getTime() - (l.startedAt ?? now).getTime()) / 1000));
        await tx.creditReservation.update({ where: { id: r.id }, data: { status: CreditReservationStatus.SETTLED, consumedSeconds: used, settledAt: now } });
        await tx.creditLedger.createMany({
          data: [
            { userId: r.userId, type: CreditEntryType.RELEASE, secondsDelta: r.reservedSeconds, referenceType: 'live_session', referenceId: id, idempotencyKey: `live:${id}:release` },
            { userId: r.userId, type: CreditEntryType.CONSUME, secondsDelta: -used, referenceType: 'live_session', referenceId: id, idempotencyKey: `live:${id}:consume` },
          ],
        });
      }
      await tx.liveOffer.updateMany({ where: { liveSessionId: id, endsAt: { gt: now } }, data: { endsAt: now } });
      await tx.coupon.updateMany({
        where: { game: { liveSessionId: id }, usedAt: null, expiresAt: { gt: new Date(now.getTime() + COUPON_GRACE_MINUTES * 60_000) } },
        data: { expiresAt: new Date(now.getTime() + COUPON_GRACE_MINUTES * 60_000) },
      });
    });
    this.emit(id, 'ended', { reason: reason ?? null });
    return { id, status: LiveStatus.ENDED };
  }

  // Token de LiveKit firmado aquí (HS256 con la clave del proyecto). Solo quien transmite puede publicar video.
  async token(viewer: AuthUser | null, id: string) {
    const url = this.config.get<string>('LIVEKIT_URL');
    const key = this.config.get<string>('LIVEKIT_API_KEY');
    const secret = this.config.get<string>('LIVEKIT_API_SECRET');
    if (!url || !key || !secret) throw new ServiceUnavailableException({ code: 'LIVE_NOT_CONFIGURED', message: 'La transmisión en vivo aún no está activada' });
    await this.assertWatch(viewer?.id ?? null, id);
    const l = await this.prisma.liveSession.findUnique({ where: { id }, select: { hostId: true, status: true, visibility: true } });
    const isHost = !!viewer && l?.hostId === viewer.id;
    if (!l || !(l.status === LiveStatus.LIVE || (isHost && l.status === LiveStatus.CREATED))) throw new NotFoundException('Este LIVE no está al aire');
    const identity = viewer?.id ?? `anon-${randomBytes(6).toString('hex')}`;
    const token = new JwtService().sign(
      { name: viewer?.username ?? 'invitado', video: { room: id, roomJoin: true, canPublish: isHost, canSubscribe: true, canPublishData: false } },
      // En LIVE de mejores amigos el token de quien mira dura 5 min (LiveKit lo renueva mientras siga conectado):
      // a quien sacan de la lista no le sirve para volver a entrar.
      { secret, issuer: key, subject: identity, jwtid: identity, expiresIn: !isHost && PRIVATE_LIVE.includes(l.visibility) ? '5m' : '6h', algorithm: 'HS256' },
    );
    return { url, token, canPublish: isHost };
  }

  // ---------- Lectura ----------

  async list(viewerId: string | null, mode?: LiveMode) {
    const lives = await this.prisma.liveSession.findMany({
      where: {
        status: LiveStatus.LIVE, ...(mode && { mode }),
        OR: [
          { visibility: Visibility.PUBLIC },
          ...(viewerId
            ? [
                { visibility: { in: PRIVATE_LIVE }, hostId: viewerId },
                { visibility: Visibility.CLOSE_FRIENDS, host: { closeFriends: { some: { friendId: viewerId } } } },
                { visibility: Visibility.FRIENDS, host: { followers: { some: { followerId: viewerId } }, following: { some: { followedId: viewerId } } } },
              ]
            : []),
        ],
        host: { status: { notIn: HIDDEN_OWNER }, ...(viewerId && { blocking: { none: { blockedId: viewerId, kind: BlockKind.BLOCK } } }) },
      },
      orderBy: { startedAt: 'desc' },
      take: 50,
      select: {
        id: true, title: true, mode: true, visibility: true, startedAt: true, thumbnailUrl: true, host: { select: USER_CARD },
        store: { select: { id: true, name: true, slug: true } },
        products: { where: { pinnedAt: { not: null } }, orderBy: { pinnedAt: 'desc' }, take: MAX_SHOWCASE, select: { product: { select: PRODUCT_CARD } } },
      },
    });
    return lives.map(({ products, ...l }) => ({ ...l, pinned: products[0]?.product ?? null, viewers: this.viewers(l.id) }));
  }

  async detail(viewerId: string | null, id: string) {
    await this.assertWatch(viewerId, id);
    const now = new Date();
    const l = await this.prisma.liveSession.findFirst({
      where: { id, host: { status: { notIn: HIDDEN_OWNER } } },
      select: {
        id: true, title: true, description: true, mode: true, visibility: true, status: true, startedAt: true, endedAt: true, hostId: true, host: { select: USER_CARD }, settings: true,
        store: { select: { id: true, name: true, slug: true, whatsappNumber: true } },
        products: { where: { pinnedAt: { not: null } }, orderBy: { pinnedAt: 'desc' }, take: MAX_SHOWCASE, select: { product: { select: PRODUCT_CARD } } },
        offers: { where: { endsAt: { gt: now } }, take: 1, orderBy: { createdAt: 'desc' }, select: { id: true, percent: true, units: true, unitsLeft: true, endsAt: true, product: { select: PRODUCT_CARD } } },
        games: { where: { resolvedAt: null, endsAt: { gt: now } }, take: 1, select: { id: true, question: true, options: true, prizePercent: true, endsAt: true } },
      },
    });
    if (!l) throw new NotFoundException('LIVE no encontrado');
    const { products, offers, games, hostId, settings, ...rest } = l;
    const ids = l.store ? await this.productCodes(l.store.id) : [];
    const game = games[0] ?? null;
    const yapaCount = settingsOf(settings).yapaGoal > 0 ? await this.yapaCount(id) : 0;
    const myChoice = game && viewerId ? (await this.prisma.liveGameAnswer.findUnique({ where: { gameId_userId: { gameId: game.id, userId: viewerId } } }))?.choice ?? null : null;
    return {
      ...rest,
      isHost: viewerId === hostId,
      ...(viewerId === hostId && l.store && { tools: await this.hostTools(hostId, l.store.id) }),
      viewers: this.viewers(id),
      settings: settingsOf(settings),
      // Vitrina: lo encendido, lo último primero. pinned = el primero (apps viejas y «lo quiero» sin número).
      showcase: products.map((p) => withCode(p.product, ids)),
      pinned: products[0] ? withCode(products[0].product, ids) : null,
      offer: offers[0] ? offerView(offers[0]) : null,
      game: game && { ...game, myChoice },
      yapaCount,
    };
  }

  async chat(viewerId: string | null, id: string) {
    await this.assertWatch(viewerId, id);
    const rows = await this.prisma.chatMessage.findMany({
      where: { liveSessionId: id, status: ChatMessageStatus.VISIBLE }, orderBy: { createdAt: 'desc' }, take: 50,
      select: { id: true, body: true, createdAt: true, user: { select: USER_CARD } },
    });
    return rows.reverse();
  }

  // Catálogo del LIVE: en pantalla, ya mostrado, próximo u oferta. Nunca dice quién separó.
  async catalog(id: string) {
    const l = await this.prisma.liveSession.findUnique({ where: { id }, select: { storeId: true } });
    if (!l?.storeId) return [];
    const now = new Date();
    const [products, shown, offer, ids] = await Promise.all([
      this.prisma.product.findMany({ where: { storeId: l.storeId, status: ProductStatus.ACTIVE }, orderBy: { createdAt: 'desc' }, select: PRODUCT_CARD }),
      this.prisma.liveProduct.findMany({ where: { liveSessionId: id }, select: { productId: true, pinnedAt: true } }),
      this.prisma.liveOffer.findFirst({ where: { liveSessionId: id, endsAt: { gt: now } }, select: { productId: true, percent: true, unitsLeft: true, endsAt: true } }),
      this.productCodes(l.storeId),
    ]);
    const state = (pid: string) =>
      offer?.productId === pid ? 'OFFER' : shown.find((s) => s.productId === pid)?.pinnedAt ? 'ON_SCREEN' : shown.some((s) => s.productId === pid) ? 'SHOWN' : 'UPCOMING';
    const rank: Record<string, number> = { OFFER: 0, ON_SCREEN: 1, UPCOMING: 2, SHOWN: 3 };
    return products
      .map((p) => ({ ...withCode(p, ids), state: state(p.id), ...(offer?.productId === p.id && { offerPrice: discounted(p.price, offer.percent), offerPercent: offer.percent, offerEndsAt: offer.endsAt }) }))
      .sort((a, b) => rank[a.state] - rank[b.state]);
  }

  // Para quien transmite: cifras agregadas, sin nombres.
  async stats(hostId: string, id: string) {
    const l = await this.hostLive(hostId, id);
    const [held, orders, reservation, recent] = await Promise.all([
      this.prisma.hold.groupBy({ by: ['productId'], where: { liveSessionId: id, status: { in: [HoldStatus.ACTIVE, HoldStatus.ORDERED] } }, _count: { _all: true } }),
      this.prisma.order.count({ where: { liveSessionId: id } }),
      this.prisma.creditReservation.findUnique({ where: { liveSessionId: id }, select: { reservedSeconds: true } }),
      // Solo quien transmite ve quién separó qué (para atenderlo); en la sala nunca se muestra.
      this.prisma.hold.findMany({
        where: { liveSessionId: id, status: { in: [HoldStatus.ACTIVE, HoldStatus.ORDERED] } }, orderBy: { createdAt: 'desc' }, take: 30,
        select: { id: true, option: true, status: true, createdAt: true, user: { select: { username: true } }, product: { select: { title: true } } },
      }),
    ]);
    const elapsed = l.startedAt ? Math.floor((Date.now() - l.startedAt.getTime()) / 1000) : 0;
    return {
      viewers: this.viewers(id),
      held: held.reduce((s, h) => s + h._count._all, 0),
      heldByProduct: Object.fromEntries(held.map((h) => [h.productId, h._count._all])),
      orders,
      secondsLeft: reservation ? Math.max(0, reservation.reservedSeconds - elapsed) : null,
      recent,
    };
  }

  // ---------- Interacción ----------

  // Chat en vivo. Mensajes cortos, uno cada 1.5 s por persona; si quien transmite te bloqueó, no se publica.
  // «Comenta y es tuyo»: si el comentario es un «lo quiero» (y la opción está encendida), separa en vez de publicarlo,
  // así nadie ve quién separó. La respuesta va solo a quien escribió.
  async sendChat(user: { id: string }, id: string, body: string): Promise<{ chat?: unknown; hold?: HoldReply; blocked?: string } | null> {
    const text = body.trim().slice(0, 200);
    if (!text) return null;
    if (blockedComment(text)) return { blocked: BLOCKED_COMMENT_MESSAGE };
    const last = this.lastChat.get(user.id) ?? 0;
    if (Date.now() - last < 1500) return null;
    this.lastChat.set(user.id, Date.now());
    const [l, canWatch] = await Promise.all([
      this.prisma.liveSession.findFirst({
        where: { id, status: LiveStatus.LIVE, host: { blocking: { none: { blockedId: user.id } } } },
        select: { id: true, hostId: true, mode: true, storeId: true, settings: true, products: { where: { pinnedAt: { not: null } }, orderBy: { pinnedAt: 'desc' }, take: 1, select: { productId: true } } },
      }),
      this.canWatch(user.id, id),
    ]);
    if (!l || !canWatch) return null;
    const s = settingsOf(l.settings);
    // Quien transmite siempre conversa: su «2» es una respuesta, no un pedido.
    const intent = l.mode === LiveMode.COMMERCE && l.storeId && s.commentToHold && l.hostId !== user.id ? parseHoldIntent(text, s.keyword) : null;
    if (intent && l.storeId) {
      const ids = intent.code ? await this.productCodes(l.storeId) : [];
      const productId = intent.code ? ids[intent.code - 1] : l.products[0]?.productId;
      if (!productId) return { hold: { status: 'NO_PRODUCT' } };
      return { hold: await this.quickHold(user.id, id, productId, intent.option) };
    }
    const m = await this.prisma.chatMessage.create({
      data: { liveSessionId: id, userId: user.id, body: text },
      select: { id: true, body: true, createdAt: true, user: { select: USER_CARD } },
    });
    this.emit(id, 'chat', m);
    return { chat: m };
  }

  /**
   * Separar al instante (comentario o talla elegida en el aviso). Lecturas en paralelo sin bloquear, portero en Redis
   * (los que no alcanzan no llegan a Postgres) y una sola consulta que separa. La sala ve el stock nuevo y, si la
   * vendedora lo tiene encendido, «Alguien separó» sin nombre.
   */
  async quickHold(userId: string, id: string, productId: string, written?: string): Promise<HoldReply> {
    // Marca antes de leer: un segundo pedido de la misma persona no puede leer «aún no tiene» mientras corre el primero.
    if (this.inflight.has(userId)) return { status: 'BUSY' };
    this.inflight.add(userId);
    try {
      return await this.quickHoldOnce(userId, id, productId, written);
    } finally {
      this.inflight.delete(userId);
    }
  }

  /** Elegir talla por el socket: como mucho un pedido cada 0,5 s por persona (el chat ya tiene su 1,5 s). */
  holdAllowed(userId: string) {
    const now = Date.now();
    if (now - (this.lastHold.get(userId) ?? 0) < 500) return false;
    this.lastHold.set(userId, now);
    return true;
  }

  private async quickHoldOnce(userId: string, id: string, productId: string, written?: string): Promise<HoldReply> {
    const [l, p, active, mine, offer] = await Promise.all([
      this.prisma.liveSession.findFirst({ where: { id, status: LiveStatus.LIVE, mode: LiveMode.COMMERCE }, select: { storeId: true, settings: true } }),
      this.prisma.product.findFirst({
        where: { id: productId, status: ProductStatus.ACTIVE, store: { status: StoreStatus.ACTIVE } },
        select: { id: true, title: true, price: true, stock: true, storeId: true, options: true, store: { select: { ownerId: true, members: { where: { userId, acceptedAt: { not: null } }, select: { id: true } } } }, variants: { select: { label: true, stock: true } } },
      }),
      this.prisma.hold.count({ where: { userId, status: HoldStatus.ACTIVE } }),
      this.prisma.hold.count({ where: { userId, productId, liveSessionId: id, status: HoldStatus.ACTIVE } }),
      this.prisma.liveOffer.findFirst({ where: { liveSessionId: id, productId, endsAt: { gt: new Date() }, unitsLeft: { gt: 0 } }, select: { id: true, percent: true } }),
    ]);
    if (!l || !p || p.storeId !== l.storeId) return { status: 'NOT_FOUND' }; // solo productos de la tienda de este LIVE al aire
    const product = { id: p.id, title: p.title };
    if (p.store.ownerId === userId || p.store.members.length) return { status: 'OWN', product }; // la dueña y su equipo
    if (mine) return { status: 'ALREADY', product }; // 1 unidad del mismo producto por persona al comentar
    if (active >= MAX_ACTIVE_HOLDS) return { status: 'LIMIT', product };
    const stockOf = (label: string) => (p.variants.length ? p.variants.find((v) => v.label === label)?.stock ?? 0 : p.stock);
    let option: string | null = null;
    if (p.options.length) {
      option = matchOption(written, p.options);
      if (!option) return { status: 'CHOOSE', product, options: p.options.map((label) => ({ label, stock: stockOf(label) })) };
    }
    const minutes = holdMinutesOf(l.settings);
    const gate = await this.gate.take(id, p.id, option, userId, async () => (option ? stockOf(option) : p.stock), minutes * 60);
    if (gate !== 'PASS') return { status: gate, product };
    let r: Awaited<ReturnType<CommerceService['holdNow']>>;
    try {
      r = await this.commerce.holdNow({ userId, liveId: id, productId: p.id, storeId: p.storeId, option, hasVariants: p.variants.length > 0, price: p.price, offer, minutes });
    } catch (e) {
      await this.gate.undo(id, p.id, option, userId);
      throw e;
    }
    if (!r) {
      await this.gate.undo(id, p.id, option, userId, true);
      return { status: 'SOLD_OUT', product };
    }
    this.emit(id, 'stock', { productId: p.id, stock: r.stock, ...(r.offerUnitsLeft != null && { offerUnitsLeft: r.offerUnitsLeft }) });
    if (settingsOf(l.settings).announce) this.emit(id, 'held', { productId: p.id, title: p.title, stock: r.stock });
    await this.yapaTick(id);
    return { status: 'HELD', product, option, hold: r.hold };
  }

  /** «Deshacer» del aviso «¡Es tuyo!»: devuelve la unidad al instante. */
  async unhold(userId: string, id: string, holdId: string) {
    const r = await this.commerce.cancelHold(userId, holdId);
    await this.gate.undo(id, r.productId, r.option, userId);
    const p = await this.prisma.product.findUnique({ where: { id: r.productId }, select: { stock: true } });
    this.emit(id, 'stock', { productId: r.productId, stock: p?.stock ?? 0 });
    await this.yapaTick(id);
    return { ok: true };
  }

  async updateSettings(hostId: string, id: string, dto: LiveSettingsDto) {
    const l = await this.hostLive(hostId, id);
    if (l.storeId && (dto.yapaGoal !== undefined || dto.yapaPrize !== undefined)) await this.access.require(hostId, l.storeId, 'YAPA', { active: false });
    const settings = { ...settingsOf(l.settings), ...dto };
    if (settings.yapaGoal > 0 && !settings.yapaPrize) throw new BadRequestException('Escribe cuál es la yapa');
    if (blockedComment(settings.yapaPrize)) throw new BadRequestException(BLOCKED_COMMENT_MESSAGE);
    await this.prisma.liveSession.update({ where: { id }, data: { settings } });
    this.emit(id, 'settings', settings);
    if (dto.yapaGoal !== undefined) await this.yapaTick(id); // al poner la meta a mitad del LIVE, la barra arranca con lo que ya va
    return settings;
  }

  // Cuenta todo lo separado en el LIVE menos lo deshecho: lo que vence sin pagar sigue sumando, así la barra no retrocede sola.
  private yapaCount(id: string) {
    return this.prisma.hold.count({ where: { liveSessionId: id, status: { not: HoldStatus.CANCELLED } } });
  }

  /** Avisa a la sala cuántos pedidos van para la yapa (solo si la tienda puso meta). */
  async yapaTick(id: string) {
    const l = await this.prisma.liveSession.findUnique({ where: { id }, select: { settings: true } });
    if (!l || settingsOf(l.settings).yapaGoal <= 0) return;
    this.emit(id, 'yapa', { count: await this.yapaCount(id) });
  }

  // Número de cada producto en la tienda («lo quiero 3»): orden de creación, así no cambia en pleno LIVE.
  // ponytail: caché de 60 s por instancia; un producto nuevo aparece con el siguiente número al minuto.
  private async productCodes(storeId: string) {
    const c = this.codes.get(storeId);
    if (c && Date.now() - c.at < 60_000) return c.ids;
    const rows = await this.prisma.product.findMany({ where: { storeId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true } });
    const ids = rows.map((r) => r.id);
    this.codes.set(storeId, { at: Date.now(), ids });
    return ids;
  }

  async removeChat(hostId: string, id: string, messageId: string) {
    await this.hostLive(hostId, id);
    await this.prisma.chatMessage.updateMany({ where: { id: messageId, liveSessionId: id }, data: { status: ChatMessageStatus.DELETED } });
    this.emit(id, 'chat_removed', { id: messageId });
    return { ok: true };
  }

  // Cada herramienta se revisa en el momento: si la dueña quita un permiso en pleno LIVE, deja de funcionar.
  private async liveCommerce(hostId: string, id: string, perm: Perm) {
    const l = await this.hostLive(hostId, id);
    if (l.status !== LiveStatus.LIVE) throw new ConflictException('El LIVE no está al aire');
    if (l.mode !== LiveMode.COMMERCE || !l.storeId) throw new BadRequestException('Disponible solo en LIVEs de venta');
    const access = await this.access.require(hostId, l.storeId, perm);
    return { ...l, storeId: l.storeId, access };
  }

  /** Qué herramientas ve quien transmite (la app oculta las demás). */
  private async hostTools(hostId: string, storeId: string) {
    const a = await this.access.access(hostId, storeId);
    if (!a) return null;
    return { showcase: can(a, 'SHOWCASE'), offers: can(a, 'OFFERS'), trivia: can(a, 'TRIVIA'), yapa: can(a, 'YAPA'), maxOfferPercent: Math.min(a.maxOfferPercent, 70), maxPrizePercent: Math.min(a.maxPrizePercent, 50) };
  }

  private async storeProduct(storeId: string, productId: string) {
    const p = await this.prisma.product.findFirst({ where: { id: productId, storeId, status: ProductStatus.ACTIVE }, select: PRODUCT_CARD });
    if (!p) throw new NotFoundException('Producto no encontrado en tu tienda');
    return p;
  }

  // Vitrina: encender un producto lo pone primero sin apagar los demás. Pasado el tope se apaga el más antiguo.
  async pin(hostId: string, id: string, productId: string) {
    const l = await this.liveCommerce(hostId, id, 'SHOWCASE');
    return this.pinProduct(id, l.storeId, productId);
  }

  private async pinProduct(id: string, storeId: string, productId: string) {
    await this.storeProduct(storeId, productId);
    await this.prisma.liveProduct.upsert({
      where: { liveSessionId_productId: { liveSessionId: id, productId } },
      create: { liveSessionId: id, productId, pinnedAt: new Date() },
      update: { pinnedAt: new Date() },
    });
    const old = await this.prisma.liveProduct.findMany({ where: { liveSessionId: id, pinnedAt: { not: null } }, orderBy: { pinnedAt: 'desc' }, skip: MAX_SHOWCASE, select: { productId: true } });
    if (old.length) await this.prisma.liveProduct.updateMany({ where: { liveSessionId: id, productId: { in: old.map((o) => o.productId) } }, data: { pinnedAt: null } });
    return this.emitShowcase(id, storeId);
  }

  async unpin(hostId: string, id: string, productId: string) {
    const l = await this.liveCommerce(hostId, id, 'SHOWCASE');
    await this.prisma.liveProduct.updateMany({ where: { liveSessionId: id, productId }, data: { pinnedAt: null } });
    return this.emitShowcase(id, l.storeId);
  }

  private async emitShowcase(id: string, storeId: string) {
    const [rows, ids] = await Promise.all([
      this.prisma.liveProduct.findMany({ where: { liveSessionId: id, pinnedAt: { not: null } }, orderBy: { pinnedAt: 'desc' }, take: MAX_SHOWCASE, select: { product: { select: PRODUCT_CARD } } }),
      this.productCodes(storeId),
    ]);
    const showcase = rows.map((r) => withCode(r.product, ids));
    this.emit(id, 'showcase', showcase);
    if (showcase[0]) this.emit(id, 'pinned', showcase[0]); // apps que aún no tienen vitrina
    return showcase;
  }

  // Oferta relámpago: una a la vez. El producto pasa a pantalla y el descuento vale para lo que se separe en ese tiempo.
  async offer(hostId: string, id: string, dto: OfferDto) {
    const l = await this.liveCommerce(hostId, id, 'OFFERS');
    if (dto.percent > l.access.maxOfferPercent) throw new ForbiddenException(`Tu descuento máximo es ${l.access.maxOfferPercent} %`);
    const product = await this.storeProduct(l.storeId, dto.productId);
    if (dto.units > product.stock) throw new BadRequestException(`Solo tienes ${product.stock} en stock`);
    const now = new Date();
    await this.prisma.liveOffer.updateMany({ where: { liveSessionId: id, endsAt: { gt: now } }, data: { endsAt: now } });
    const offer = await this.prisma.liveOffer.create({
      data: { liveSessionId: id, productId: product.id, percent: dto.percent, units: dto.units, unitsLeft: dto.units, endsAt: new Date(now.getTime() + dto.minutes * 60_000) },
      select: { id: true, percent: true, units: true, unitsLeft: true, endsAt: true, product: { select: PRODUCT_CARD } },
    });
    await this.pinProduct(id, l.storeId, product.id);
    this.emit(id, 'offer', offerView(offer));
    return offerView(offer);
  }

  async endOffer(hostId: string, id: string) {
    await this.liveCommerce(hostId, id, 'OFFERS');
    await this.prisma.liveOffer.updateMany({ where: { liveSessionId: id, endsAt: { gt: new Date() } }, data: { endsAt: new Date() } });
    this.emit(id, 'offer', null);
    return { ok: true };
  }

  // Trivia: la respuesta correcta no sale del servidor hasta que termina el tiempo.
  async startGame(hostId: string, id: string, dto: GameDto) {
    const { access } = await this.liveCommerce(hostId, id, 'TRIVIA');
    if (dto.prizePercent > access.maxPrizePercent) throw new ForbiddenException(`Tu premio máximo es ${access.maxPrizePercent} %`);
    if (dto.correctIndex >= dto.options.length) throw new BadRequestException('La respuesta correcta debe ser una de las opciones');
    if (await this.prisma.liveGame.findFirst({ where: { liveSessionId: id, resolvedAt: null }, select: { id: true } })) {
      throw new ConflictException('Ya hay una pregunta en curso');
    }
    const g = await this.prisma.liveGame.create({
      data: { liveSessionId: id, question: dto.question, options: dto.options, correctIndex: dto.correctIndex, prizePercent: dto.prizePercent, endsAt: new Date(Date.now() + GAME_SECONDS * 1000) },
      select: { id: true, question: true, options: true, prizePercent: true, endsAt: true },
    });
    setTimeout(() => this.resolveGame(g.id).catch((e) => this.log.error(e)), GAME_SECONDS * 1000 + 500).unref?.();
    this.emit(id, 'game', { ...g, myChoice: null });
    return g;
  }

  async answer(userId: string, gameId: string, choice: number) {
    const g = await this.prisma.liveGame.findUnique({ where: { id: gameId }, select: { endsAt: true, resolvedAt: true, options: true, liveSession: { select: { hostId: true } } } });
    if (!g) throw new NotFoundException('Pregunta no encontrada');
    if (g.liveSession.hostId === userId) throw new BadRequestException('Quien transmite no participa');
    if (g.resolvedAt || g.endsAt < new Date()) throw new ConflictException({ code: 'GAME_CLOSED', message: 'Se acabó el tiempo' });
    if (choice >= g.options.length) throw new BadRequestException('Opción inválida');
    const { count } = await this.prisma.liveGameAnswer.createMany({ data: [{ gameId, userId, choice }], skipDuplicates: true });
    return { accepted: count > 0 };
  }

  // Cierra la pregunta una sola vez (aunque corran el temporizador y el barrido a la vez) y entrega los cupones.
  async resolveGame(gameId: string) {
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.liveGame.updateMany({ where: { id: gameId, resolvedAt: null }, data: { resolvedAt: now } });
      if (!count) return null;
      const g = await tx.liveGame.findUniqueOrThrow({ where: { id: gameId }, select: { liveSessionId: true, correctIndex: true, prizePercent: true, liveSession: { select: { storeId: true, status: true } } } });
      const winners = await tx.liveGameAnswer.findMany({ where: { gameId, choice: g.correctIndex }, select: { userId: true } });
      if (g.liveSession.storeId && winners.length) {
        const live = g.liveSession.status === LiveStatus.LIVE;
        await tx.coupon.createMany({
          data: winners.map((w) => ({
            userId: w.userId, storeId: g.liveSession.storeId!, percent: g.prizePercent, gameId,
            // Vale mientras dure el LIVE (al terminar se recorta a 30 min); el tope de 12 h es solo un seguro.
            expiresAt: new Date(now.getTime() + (live ? 12 * 3600_000 : COUPON_GRACE_MINUTES * 60_000)),
          })),
          skipDuplicates: true,
        });
      }
      return { liveId: g.liveSessionId, gameId, correctIndex: g.correctIndex, prizePercent: g.prizePercent, winners: winners.length };
    });
    if (result) this.emit(result.liveId, 'game_result', result);
    return result;
  }

  // Separar desde el LIVE: aplica la oferta y avisa a la sala cuántas quedan (sin decir quién).
  async hold(userId: string, id: string, dto: ProductRefDto) {
    const h = await this.commerce.hold(userId, { ...dto, liveSessionId: id });
    const [p, offer] = await Promise.all([
      this.prisma.product.findUnique({ where: { id: dto.productId }, select: { stock: true } }),
      h.offerId ? this.prisma.liveOffer.findUnique({ where: { id: h.offerId }, select: { unitsLeft: true } }) : null,
    ]);
    this.emit(id, 'stock', { productId: dto.productId, stock: p?.stock ?? 0, ...(offer && { offerUnitsLeft: offer.unitsLeft }) });
    await this.yapaTick(id);
    return h;
  }

  // Quien deja de ser parte del público (sale de súper amigos, deja de seguir o es bloqueado) pierde el acceso aunque
  // ya estuviera dentro: se le saca de la sala del chat y del video. Corre en el barrido, así que tarda como máximo 15 s.
  async enforceAudience() {
    const lives = await this.prisma.liveSession.findMany({ where: { status: LiveStatus.LIVE, visibility: { in: PRIVATE_LIVE } }, select: { id: true, hostId: true, visibility: true } });
    for (const l of lives) {
      const allowed = new Set([l.hostId, ...(await this.audience(l.hostId, l.visibility))]);
      for (const s of (await this.server?.in(l.id).fetchSockets()) ?? []) {
        const uid = (s.data.user as { id: string } | null | undefined)?.id;
        if (uid && allowed.has(uid)) continue;
        s.emit('ended', { reason: 'Ya no tienes acceso a este LIVE' });
        s.leave(l.id);
      }
      const r = await this.livekit<{ participants?: { identity: string }[] }>('ListParticipants', { room: l.id });
      for (const { identity } of r?.participants ?? []) {
        if (!allowed.has(identity)) await this.livekit('RemoveParticipant', { room: l.id, identity });
      }
    }
  }

  // Si quien transmite cierra la app (o se le muere) sin pulsar «Terminar», el LIVE queda en pausa (sin video) y seguiría
  // listado para siempre. Una sala sin nadie publicando video durante ABANDON_MS se da por terminada.
  async endAbandoned(now = Date.now()) {
    const lives = await this.prisma.liveSession.findMany({ where: { status: LiveStatus.LIVE }, select: { id: true, hostId: true } });
    if (!lives.length) return this.hostGone.clear();
    type Room = { name: string; num_publishers?: number; numPublishers?: number };
    const r = await this.livekit<{ rooms?: Room[] }>('ListRooms', { names: lives.map((l) => l.id) });
    if (!r) return; // LiveKit sin configurar o caído: no se adivina
    const on = new Set((r.rooms ?? []).filter((x) => (x.num_publishers ?? x.numPublishers ?? 0) > 0).map((x) => x.name));
    for (const l of lives) {
      if (on.has(l.id)) {
        this.hostGone.delete(l.id);
        continue;
      }
      const since = this.hostGone.get(l.id) ?? now;
      this.hostGone.set(l.id, since);
      if (now - since < ABANDON_MS) continue;
      this.hostGone.delete(l.id);
      await this.end(l.hostId, l.id, 'Se cortó la transmisión');
    }
  }

  // API de administración de LiveKit (Twirp). Sin claves configuradas no hace nada.
  private async livekit<T>(method: string, body: { room?: string; identity?: string; names?: string[] }): Promise<T | null> {
    const url = this.config.get<string>('LIVEKIT_URL');
    const key = this.config.get<string>('LIVEKIT_API_KEY');
    const secret = this.config.get<string>('LIVEKIT_API_SECRET');
    if (!url || !key || !secret) return null;
    const token = new JwtService().sign({ video: { room: body.room, roomAdmin: true, roomList: true } }, { secret, issuer: key, expiresIn: '1m', algorithm: 'HS256' });
    try {
      const res = await fetch(`${url.replace(/^ws/, 'http')}/twirp/livekit.RoomService/${method}`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`LiveKit ${method}: ${res.status}`);
      return (await res.json()) as T;
    } catch (e) {
      this.log.warn(e instanceof Error ? e.message : e);
      return null;
    }
  }

  async updatePeak(id: string) {
    const n = this.viewers(id);
    await this.prisma.liveSession.updateMany({ where: { id, peakViewers: { lt: n } }, data: { peakViewers: n } });
    this.emit(id, 'viewers', { viewers: n });
  }

  // Ajuste manual de minutos por el administrador mientras no exista la compra de paquetes (precios: backoffice).
  async grantCredits(actorId: string, userId: string, seconds: number, note: string, ip: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.creditLedger.create({
        data: { userId, type: CreditEntryType.ADJUSTMENT, secondsDelta: seconds, referenceType: 'admin', referenceId: actorId, idempotencyKey: `admin:${randomBytes(12).toString('hex')}`, note, createdById: actorId },
      });
      await tx.auditLog.create({ data: { actorId, action: 'credits.adjust', entityType: 'user', entityId: userId, after: { seconds }, reason: note, ipAddress: ip } });
      return { balanceSeconds: await this.creditBalance(userId, tx) };
    });
  }
}

const offerView = (o: { id: string; percent: number; units: number; unitsLeft: number; endsAt: Date; product: { price: Prisma.Decimal } & Record<string, unknown> }) => ({
  ...o, offerPrice: discounted(o.product.price, o.percent),
});
