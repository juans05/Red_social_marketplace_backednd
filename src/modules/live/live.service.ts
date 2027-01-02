import { holdLimitReached } from '../commerce/hold-limit';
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
import { BRANCH_SELECT, OPEN_BRANCHES, PAY_SELECT, payMethods, payTo, salePercent } from '../commerce/branches';
import { CommerceService, liveSpot } from '../commerce/commerce.service';
import { HOLD_CHOICES, discounted, holdMinutesOf } from '../commerce/pricing';
import { Perm, StoreAccessService, can, inScope } from '../commerce/store-access';
import { CreateLiveDto, GameDto, LiveSettingsDto, OfferDto, ProductRefDto, SellerDto } from './dto';
import { CHALLENGE_SELECT, OPEN } from './challenges';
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
  storeId: true, branchStock: { select: { branchId: true, label: true, stock: true } },
  store: { select: { name: true, branches: { ...OPEN_BRANCHES, select: { id: true, name: true, discountPercent: true, discountDays: true } } } },
} satisfies Prisma.ProductSelect;
const SELLERS = {
  where: { removedAt: null }, orderBy: [{ joinedAt: 'asc' }, { key: 'asc' }],
  select: { storeId: true, branchId: true, store: { select: { name: true } }, branch: { select: { name: true } } },
} satisfies Prisma.LiveSession$sellersArgs;
type Shops = { storeId: string | null; sellers?: { storeId: string; branchId: string | null }[] };

/**
 * El producto como se vende en este LIVE: stock solo de las sucursales que participan, quién lo vende («Moda Ana ·
 * Miraflores») y el descuento de esa sucursal hoy.
 */
function liveCard<T extends Prisma.ProductGetPayload<{ select: typeof PRODUCT_CARD }>>(p: T, live: Shops) {
  const { store, branchStock, storeId, ...rest } = p;
  const seller = { storeId, storeName: store.name, branchId: null as string | null, branchName: null as string | null };
  if (!store.branches.length) return { ...rest, seller };
  const here = liveSpot(live, storeId, store.branches)?.branches ?? [];
  const sum = (bs: { id: string }[], label?: string) =>
    branchStock.filter((s) => bs.some((b) => b.id === s.branchId) && (label === undefined || s.label === label)).reduce((n, s) => n + s.stock, 0);
  const b = here.find((x) => sum([x]) > 0) ?? here[0];
  const sale = salePercent(b);
  return {
    ...rest, stock: sum(here), variants: rest.variants.map((v) => ({ ...v, stock: sum(here, v.label) })),
    seller: { ...seller, branchId: b?.id ?? null, branchName: b?.name ?? null },
    ...(sale && { salePercent: sale, salePrice: discounted(p.price, sale) }),
  };
}
const CHAT_SELECT = {
  id: true, body: true, createdAt: true, user: { select: USER_CARD },
  replyTo: { select: { id: true, body: true, status: true, user: { select: { username: true } } } },
} as const;
/** La cita desaparece si el mensaje citado se moderó. */
function chatView<T extends { replyTo?: { id: string; body: string; status: ChatMessageStatus; user: { username: string } } | null }>({ replyTo, ...m }: T) {
  return { ...m, ...(replyTo?.status === ChatMessageStatus.VISIBLE && { replyTo: { id: replyTo.id, body: replyTo.body, username: replyTo.user.username } }) };
}

const sellerView = (s: { storeId: string; branchId: string | null; store: { name: string }; branch: { name: string } | null }) => ({ storeId: s.storeId, storeName: s.store.name, branchId: s.branchId, branchName: s.branch?.name ?? null });
const ACTIVE = [LiveStatus.CREATED, LiveStatus.LIVE];
const dateEs = (d: Date) => d.toLocaleDateString('es-PE', { day: 'numeric', month: 'long', year: 'numeric' });

// Opciones del LIVE (botón ⋯ de quien transmite). Lo nuevo viene encendido; lo que más tapa el video, apagado.
// Yapa: meta de pedidos del LIVE (0 = sin yapa) y lo que la tienda regala al llegar. holdMinutes: cuánto se guarda lo separado.
/** Productos encendidos a la vez en la vitrina de un LIVE. */
export const MAX_SHOWCASE = 6;

export type LiveSettings = { commentToHold: boolean; keyword: string; announce: boolean; showChat: boolean; showHolds: boolean; yapaGoal: number; yapaPrize: string; holdMinutes: number; acceptsChallenges: boolean };
export const DEFAULT_SETTINGS: LiveSettings = { commentToHold: true, keyword: '', announce: true, showChat: true, showHolds: false, yapaGoal: 0, yapaPrize: '', holdMinutes: 30, acceptsChallenges: false };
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

type IngressInfo = { url?: string; stream_key?: string; streamKey?: string; ingress_id?: string; ingressId?: string };

/** ¿Puede ver este LIVE? Los privados son solo para su público. También lo usan las marcas (me gusta). */
export async function canWatchLive(prisma: PrismaService, viewerId: string | null, id: string) {
  const l = await prisma.liveSession.findUnique({ where: { id }, select: { hostId: true, visibility: true } });
  if (!l) return false;
  if (!PRIVATE_LIVE.includes(l.visibility)) return true;
  if (!viewerId) return false;
  if (viewerId === l.hostId) return true;
  if (l.visibility === Visibility.FRIENDS) {
    return (await prisma.follow.count({ where: { OR: [{ followerId: viewerId, followedId: l.hostId }, { followerId: l.hostId, followedId: viewerId }] } })) === 2;
  }
  return !!(await prisma.closeFriend.findUnique({ where: { ownerId_friendId: { ownerId: l.hostId, friendId: viewerId } }, select: { ownerId: true } }));
}

export const AUDIENCE_EVERY_MS = 2000;

@Injectable()
export class LiveService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(LiveService.name);
  private timer?: NodeJS.Timeout;
  private audienceTimers = new Map<string, NodeJS.Timeout>();
  private hostGone = new Map<string, number>(); // LIVE → desde cuándo su sala no tiene video
  private codes = new Map<string, { at: number; ids: string[] }>(); // LIVE → sus productos en orden («lo quiero 3»)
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
    this.audienceTimers.forEach(clearTimeout);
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
    await this.endSanctionedLives();
    await this.scheduleTick(now);
    const reservations = await this.prisma.creditReservation.findMany({
      where: { status: CreditReservationStatus.ACTIVE, liveSession: { status: LiveStatus.LIVE } },
      select: { reservedSeconds: true, liveSession: { select: { id: true, hostId: true, startedAt: true } } },
    });
    for (const r of reservations) {
      const elapsed = (now.getTime() - (r.liveSession.startedAt?.getTime() ?? now.getTime())) / 1000;
      if (elapsed >= r.reservedSeconds) await this.end(r.liveSession.hostId, r.liveSession.id, 'Se acabó el saldo de minutos');
    }
  }

  // Recordatorio 10 minutos antes; el que nadie abrió en 2 horas se cancela.
  async scheduleTick(now = new Date()) {
    const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
    await this.prisma.liveSession.updateMany({ where: { status: LiveStatus.DRAFT, scheduledAt: { lt: at(-120) } }, data: { status: LiveStatus.CANCELLED } });
    const due = { status: LiveStatus.DRAFT, remindedAt: null, scheduledAt: { gt: now, lte: at(10) }, host: { status: { notIn: HIDDEN_OWNER } } };
    for (const l of await this.prisma.liveSession.findMany({ where: due, select: { id: true, hostId: true, title: true, visibility: true, scheduledAt: true }, take: 50 })) {
      // Se marca antes de avisar: con varias réplicas sale una sola vez.
      const { count } = await this.prisma.liveSession.updateMany({ where: { ...due, id: l.id }, data: { remindedAt: now } });
      if (count) await this.notifySchedule('LIVE_REMINDER', l);
    }
  }

  // Si a quien transmite lo sacan del equipo, le quitan el LIVE, suspenden la tienda o la titular recibe una falta, su LIVE
  // se corta. Si vende con varias tiendas, sale solo la que ya no puede; se corta cuando no queda ninguna o falla la que pone los minutos.
  private async endRevokedTeamLives() {
    const lives = await this.prisma.liveSession.findMany({
      where: { status: { in: ACTIVE }, mode: LiveMode.COMMERCE, storeId: { not: null } },
      select: { id: true, hostId: true, storeId: true, sellers: { where: { removedAt: null }, select: { storeId: true, branchId: true } } },
    });
    for (const l of lives) {
      const why = async (storeId: string | null) => {
        const a = await this.access.access(l.hostId, storeId);
        if (!a || !can(a, 'LIVE') || a.status !== StoreStatus.ACTIVE) return 'Ya no tienes permiso para vender en vivo con esta tienda';
        return (await this.liveBanUntil(a.ownerId)) ? 'Esta tienda recibió una sanción y no puede hacer LIVE de venta' : null;
      };
      const main = await why(l.storeId);
      if (main) {
        await this.end(l.hostId, l.id, main);
        continue;
      }
      const others = [...new Set((l.sellers ?? []).map((s) => s.storeId))].filter((s) => s !== l.storeId);
      const out: string[] = [];
      for (const s of others) if (await why(s)) out.push(s);
      if (!out.length) continue;
      const left = l.sellers.filter((s) => !out.includes(s.storeId));
      if (left.length) await this.applySellers(l.id, left);
      else await this.end(l.hostId, l.id, 'Ya no tienes permiso para vender en vivo con esta tienda');
    }
  }

  // La sanción puede llegar con el LIVE abierto: cuenta suspendida (cualquier modo) o falta en un LIVE social.
  // Los de venta con tienda los cubre endRevokedTeamLives.
  private async endSanctionedLives() {
    const lives = await this.prisma.liveSession.findMany({
      where: { status: { in: ACTIVE }, OR: [{ host: { status: { in: HIDDEN_OWNER } } }, { storeId: null }] },
      select: { id: true, hostId: true, host: { select: { status: true } } },
    });
    for (const l of lives) {
      if (HIDDEN_OWNER.includes(l.host.status as never) || (await this.liveBanUntil(l.hostId))) await this.end(l.hostId, l.id, 'Tu cuenta recibió una sanción');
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

  async create(user: AuthUser, dto: CreateLiveDto, thumbnailUrl?: string) {
    if (!user.emailVerifiedAt) throw new ForbiddenException({ code: 'EMAIL_NOT_VERIFIED', message: 'Verifica tu correo para transmitir' });
    await this.assertCanBroadcast(user);
    const at = dto.scheduledAt ? new Date(dto.scheduledAt) : undefined;
    if (at) {
      const wait = at.getTime() - Date.now();
      if (!(wait >= 15 * 60_000 && wait <= 30 * 86_400_000)) throw new BadRequestException('Prográmalo entre 15 minutos y 30 días desde ahora');
      // Cada programado avisa a los seguidores: los de las últimas 24 h cuentan aunque se hayan cancelado.
      const recent = { scheduledAt: { not: null }, createdAt: { gte: new Date(Date.now() - 86_400_000) } };
      if ((await this.prisma.liveSession.count({ where: { hostId: user.id, OR: [{ status: LiveStatus.DRAFT }, recent] } })) >= 3) {
        throw new ConflictException('Puedes tener hasta 3 LIVE programados, y programar 3 por día');
      }
    } else await this.assertNoneOpen(user.id);
    let storeId: string | undefined;
    let sellers: { storeId: string; branchId: string | null }[] = [];
    if (dto.mode === LiveMode.COMMERCE) {
      const refs = dto.sellers ?? [{ storeId: dto.storeId }];
      sellers = await this.checkSellers(user.id, refs);
      storeId = sellers[0].storeId; // la primera elegida: su dueña pone los minutos
      const { ownerId } = (await this.access.access(user.id, storeId))!;
      if ((await this.creditBalance(ownerId)) < MIN_CREDIT_SECONDS) {
        throw new ForbiddenException({ code: 'NO_CREDITS', message: ownerId === user.id ? 'No tienes minutos para un LIVE de venta' : 'La tienda no tiene minutos para un LIVE de venta. Avísale a la dueña' });
      }
    }
    const visibility = dto.visibility ?? Visibility.PUBLIC;
    if (visibility !== Visibility.PUBLIC && dto.mode === LiveMode.COMMERCE) {
      throw new BadRequestException({ code: 'COMMERCE_IS_PUBLIC', message: 'Los LIVE de venta son para toda la comunidad. Para amigos usa un LIVE social' });
    }
    const created = await this.prisma.liveSession.create({
      data: {
        ...(at && { scheduledAt: at }),
        hostId: user.id, mode: dto.mode, title: dto.title, description: dto.description, thumbnailUrl, storeId, visibility, status: at ? LiveStatus.DRAFT : LiveStatus.CREATED, provider: 'livekit',
        ...(dto.rulesAccepted && { rulesAcceptedAt: new Date() }),
        ...(sellers.length && { sellers: { create: sellers.map((s, i) => ({ ...s, key: s.branchId ?? s.storeId, joinedAt: new Date(Date.now() + i) })) } }),
      },
      select: { id: true, mode: true, status: true, title: true, visibility: true },
    });
    if (at) void this.notifySchedule('LIVE_SCHEDULED', { ...created, hostId: user.id, scheduledAt: at }).catch((e) => console.error('No se avisó del LIVE programado', created.id, e));
    return created;
  }

  private async assertNoneOpen(hostId: string) {
    if (await this.prisma.liveSession.findFirst({ where: { hostId, status: { in: ACTIVE } }, select: { id: true } })) {
      throw new ConflictException({ code: 'LIVE_ALREADY_ACTIVE', message: 'Ya tienes un LIVE abierto. Termínalo antes de crear otro' });
    }
  }

  // ---------- Programados ----------

  /** Llegó la hora (o antes): el programado queda listo para transmitir, igual que uno recién creado. */
  async open(user: AuthUser, id: string) {
    const l = await this.prisma.liveSession.findFirst({ where: { id, hostId: user.id, status: LiveStatus.DRAFT }, select: { id: true, mode: true, storeId: true } });
    if (!l) throw new NotFoundException('Ese LIVE programado ya no está');
    await this.assertCanBroadcast(user);
    await this.assertNoneOpen(user.id);
    if (l.storeId) await this.access.require(user.id, l.storeId, 'LIVE');
    const { count } = await this.prisma.liveSession.updateMany({ where: { id, status: LiveStatus.DRAFT }, data: { status: LiveStatus.CREATED } });
    if (!count) throw new ConflictException('Ese LIVE ya se abrió');
    return { id, mode: l.mode, status: LiveStatus.CREATED };
  }

  async cancelScheduled(hostId: string, id: string) {
    const { count } = await this.prisma.liveSession.updateMany({ where: { id, hostId, status: LiveStatus.DRAFT }, data: { status: LiveStatus.CANCELLED } });
    if (!count) throw new NotFoundException('Ese LIVE programado ya no está');
    return { id, status: LiveStatus.CANCELLED };
  }

  /** Avisa a quienes pueden verlo. En el recordatorio, también a quien transmite. */
  private async notifySchedule(kind: 'LIVE_SCHEDULED' | 'LIVE_REMINDER', l: { id: string; hostId: string; title: string; visibility: Visibility; scheduledAt: Date | null }) {
    const to = await this.followersToTell(l.hostId, l.visibility);
    if (kind === 'LIVE_REMINDER') to.push(l.hostId);
    if (!to.length) return;
    const { username: host } = await this.prisma.user.findUniqueOrThrow({ where: { id: l.hostId }, select: { username: true } });
    const at = l.scheduledAt?.toISOString() ?? '';
    await this.prisma.notification.createMany({
      data: to.map((userId) => ({ userId, type: NotificationType.SYSTEM, payload: { kind, liveId: l.id, host, title: l.title, at, ...(userId === l.hostId && { mine: true }) } })),
    });
  }

  // ponytail: los primeros 1000 de una vez. Pasar a la outbox cuando haya creadores con más.
  private async followersToTell(hostId: string, visibility: Visibility) {
    // LIVE privado: solo su público.
    if (PRIVATE_LIVE.includes(visibility)) return this.audience(hostId, visibility, 1000);
    return (await this.prisma.follow.findMany({ where: { followedId: hostId }, select: { followerId: true }, take: 1000 })).map((f) => f.followerId);
  }

  /**
   * Las tiendas (o sucursales) con las que esta persona puede vender en vivo: con permiso, aprobadas, sin faltas y, si
   * la empresa cobra por sucursal, con el cobro configurado. Sin tienda elegida, la primera propia.
   */
  private async checkSellers(userId: string, refs: { storeId?: string; branchId?: string | null }[]) {
    const out = new Map<string, { storeId: string; branchId: string | null }>();
    for (const ref of refs) {
      const a = await this.access.access(userId, ref.storeId);
      if (!a) throw new BadRequestException({ code: 'NO_STORE', message: ref.storeId ? 'No puedes vender con esa tienda' : 'Abre tu tienda para vender en vivo' });
      await this.access.require(userId, a.storeId, 'LIVE', { active: false });
      // Las faltas de los LIVE de la tienda caen en la cuenta de la dueña: con una falta, nadie del equipo vende en vivo por ella.
      const ownerBan = a.ownerId !== userId ? await this.liveBanUntil(a.ownerId) : null;
      if (ownerBan) throw new ForbiddenException({ code: 'STORE_LIVE_STRIKE', message: `Esta tienda tiene una sanción. Podrá hacer LIVE desde el ${dateEs(ownerBan)}` });
      const store = await this.prisma.store.findUniqueOrThrow({
        where: { id: a.storeId },
        select: { id: true, name: true, status: true, verificationStatus: true, branchPayments: true, ...PAY_SELECT, branches: { ...OPEN_BRANCHES, select: BRANCH_SELECT } },
      });
      if (store.status !== StoreStatus.ACTIVE || store.verificationStatus !== VerificationStatus.APPROVED) {
        throw new ForbiddenException({ code: 'STORE_NOT_APPROVED', message: 'Esta tienda aún no está aprobada para vender en vivo' });
      }
      const open = store.branches ?? [];
      if (!open.length) {
        if (ref.branchId) throw new NotFoundException('Sucursal no encontrada');
        out.set(store.id, { storeId: store.id, branchId: null });
        continue;
      }
      const mine = open.filter((b) => (!ref.branchId || b.id === ref.branchId) && inScope(a, b.id));
      if (!mine.length) throw new ForbiddenException('No puedes vender con esa sucursal');
      const ready = mine.filter((b) => payMethods(payTo(store, b)).length);
      if (!ready.length) throw new BadRequestException({ code: 'BRANCH_NO_PAYMENT', message: `Falta configurar el cobro de ${store.name}${ref.branchId ? ` · ${mine[0].name}` : ''}` });
      if (!ref.branchId && !a.branchIds?.length) out.set(store.id, { storeId: store.id, branchId: null }); // toda la empresa
      else for (const b of ready) out.set(b.id, { storeId: store.id, branchId: b.id });
    }
    return [...out.values()];
  }

  /** Cambiar quién vende a mitad del LIVE. Lo que ya se separó se respeta. */
  async setSellers(hostId: string, id: string, refs: SellerDto[]) {
    const l = await this.hostLive(hostId, id);
    if (l.mode !== LiveMode.COMMERCE || !ACTIVE.includes(l.status as (typeof ACTIVE)[number])) throw new ConflictException('Solo en un LIVE de venta abierto');
    if (!refs.length) throw new BadRequestException('Deja al menos una tienda vendiendo');
    return this.applySellers(id, await this.checkSellers(hostId, refs));
  }

  private async applySellers(id: string, sellers: { storeId: string; branchId: string | null }[]) {
    const now = new Date();
    const rows = sellers.map(({ storeId, branchId }, i) => ({ storeId, branchId, key: branchId ?? storeId, joinedAt: new Date(now.getTime() + i) })); // +i: conserva el orden elegido
    await this.prisma.$transaction([
      this.prisma.liveSeller.updateMany({ where: { liveSessionId: id, removedAt: null, key: { notIn: rows.map((r) => r.key) } }, data: { removedAt: now } }),
      // La que vuelve conserva su fila: sus productos no cambian de número.
      ...rows.map((r) => this.prisma.liveSeller.upsert({ where: { liveSessionId_key: { liveSessionId: id, key: r.key } }, create: { liveSessionId: id, ...r }, update: { removedAt: null } })),
    ]);
    this.codes.delete(id);
    const stores = [...new Set(rows.map((r) => r.storeId))];
    await this.prisma.liveProduct.updateMany({ where: { liveSessionId: id, product: { storeId: { notIn: stores } } }, data: { pinnedAt: null } });
    const { count } = await this.prisma.liveOffer.updateMany({ where: { liveSessionId: id, endsAt: { gt: now }, product: { storeId: { notIn: stores } } }, data: { endsAt: now } });
    if (count) this.emit(id, 'offer', null);
    const view = (await this.shops(id)).sellers.map(sellerView);
    this.emit(id, 'sellers', view);
    await this.emitShowcase(id);
    return view;
  }

  /** Quién vende en este LIVE. Los LIVE de antes (sin lista) son de su tienda. */
  private shops(id: string) {
    return this.prisma.liveSession.findUniqueOrThrow({ where: { id }, select: { storeId: true, sellers: SELLERS } });
  }

  // Público del LIVE: comunidad (todos), amigos (se siguen mutuamente) o súper amigos (lista elegida).
  // Un LIVE privado solo lo ven quien transmite y su público; para los demás "no existe".
  canWatch(viewerId: string | null, id: string) {
    return canWatchLive(this.prisma, viewerId, id);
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
    if (!(l.mode === LiveMode.COMMERCE && l.storeId)) {
      const ban = await this.liveBanUntil(hostId);
      if (ban) throw new ForbiddenException({ code: 'LIVE_STRIKE', message: `Tienes una sanción. Podrás hacer LIVE desde el ${dateEs(ban)}` });
    } else {
      const a = await this.access.require(hostId, l.storeId, 'LIVE');
      const ban = await this.liveBanUntil(a.ownerId); // la falta pudo llegar después de crear el LIVE
      if (ban) throw new ForbiddenException({ code: 'STORE_LIVE_STRIKE', message: `Esta tienda tiene una sanción. Podrá hacer LIVE desde el ${dateEs(ban)}` });
    }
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
    // La app y la web solo necesitan saber que empezó: ni el detalle ni los avisos se hacen esperar.
    void this.notifyStart(hostId, l).catch((e) => console.error('No se avisó del LIVE', id, e));
    return { id, status: LiveStatus.LIVE };
  }

  private async notifyStart(hostId: string, l: { id: string; title: string; visibility: Visibility }) {
    const { id } = l;
    const to = await this.followersToTell(hostId, l.visibility);
    if (to.length) {
      const { username: host } = await this.prisma.user.findUniqueOrThrow({ where: { id: hostId }, select: { username: true } });
      await this.prisma.notification.createMany({
        data: to.map((userId) => ({ userId, type: NotificationType.LIVE_STARTED, payload: { liveId: id, host, title: l.title, audience: l.visibility, closeFriends: l.visibility === Visibility.CLOSE_FRIENDS } })),
      });
    }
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
    void this.removeIngress(id).catch((e) => this.log.warn(e));
    void this.livekit('DeleteRoom', { room: id }); // saca a quienes sigan conectados a la transmisión
    return { id, status: LiveStatus.ENDED };
  }

  // Token de LiveKit firmado aquí (HS256 con la clave del proyecto). Solo quien transmite puede publicar video.
  async token(viewer: AuthUser | null, id: string) {
    const url = this.config.get<string>('LIVEKIT_URL');
    const key = this.config.get<string>('LIVEKIT_API_KEY');
    const secret = this.config.get<string>('LIVEKIT_API_SECRET');
    if (!url || !key || !secret) throw new ServiceUnavailableException({ code: 'LIVE_NOT_CONFIGURED', message: 'La transmisión en vivo aún no está activada' });
    const [, l] = await Promise.all([
      this.assertWatch(viewer?.id ?? null, id),
      this.prisma.liveSession.findUnique({ where: { id }, select: { hostId: true, status: true, visibility: true, host: { select: { status: true } } } }),
    ]);
    const isHost = !!viewer && l?.hostId === viewer.id;
    if (!l || HIDDEN_OWNER.includes(l.host?.status as never) || !(l.status === LiveStatus.LIVE || (isHost && l.status === LiveStatus.CREATED))) throw new NotFoundException('Este LIVE no está al aire');
    const identity = viewer?.id ?? `anon-${randomBytes(6).toString('hex')}`;
    const token = new JwtService().sign(
      { name: viewer?.username ?? 'invitado', video: { room: id, roomJoin: true, canPublish: isHost, canSubscribe: true, canPublishData: false } },
      // El token solo sirve para entrar (LiveKit lo renueva mientras siga conectado), así que dura poco: a quien sacan de
      // la lista, o tras terminar el LIVE, no le sirve para volver. Sin sesión y en mejores amigos, 5 min.
      { secret, issuer: key, subject: identity, jwtid: identity, expiresIn: !viewer || (!isHost && PRIVATE_LIVE.includes(l.visibility)) ? '5m' : '10m', algorithm: 'HS256' },
    );
    return { url, token, canPublish: isHost };
  }

  // ---------- Lectura ----------

  /** Qué LIVE le salen en listas a esta persona: los públicos y los privados que le tocan. */
  private listedFor(viewerId: string | null): Prisma.LiveSessionWhereInput {
    return {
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
    };
  }

  async scheduled(viewerId: string | null) {
    const rows = await this.prisma.liveSession.findMany({
      where: { status: LiveStatus.DRAFT, scheduledAt: { gt: new Date(Date.now() - 2 * 3_600_000) }, ...this.listedFor(viewerId) },
      orderBy: { scheduledAt: 'asc' },
      take: 50,
      select: { id: true, title: true, mode: true, scheduledAt: true, thumbnailUrl: true, host: { select: USER_CARD }, store: { select: { id: true, name: true, slug: true } } },
    });
    return rows.map((l) => ({ ...l, mine: l.host.id === viewerId }));
  }

  async list(viewerId: string | null, mode?: LiveMode) {
    const lives = await this.prisma.liveSession.findMany({
      where: {
        status: LiveStatus.LIVE, ...(mode && { mode }),
        ...this.listedFor(viewerId),
      },
      orderBy: { startedAt: 'desc' },
      take: 50,
      select: {
        id: true, title: true, mode: true, visibility: true, startedAt: true, thumbnailUrl: true, host: { select: USER_CARD },
        storeId: true, sellers: SELLERS,
        store: { select: { id: true, name: true, slug: true } },
        products: { where: { pinnedAt: { not: null } }, orderBy: { pinnedAt: 'desc' }, take: MAX_SHOWCASE, select: { product: { select: PRODUCT_CARD } } },
      },
    });
    return lives.map(({ products, sellers, storeId, ...l }) => ({ ...l, pinned: products[0] ? liveCard(products[0].product, { storeId, sellers }) : null, viewers: this.viewers(l.id) }));
  }

  async detail(viewerId: string | null, id: string) {
    const now = new Date();
    const [, l] = await Promise.all([this.assertWatch(viewerId, id), this.prisma.liveSession.findFirst({
      where: { id, host: { status: { notIn: HIDDEN_OWNER } } },
      select: {
        id: true, title: true, description: true, mode: true, visibility: true, status: true, startedAt: true, endedAt: true, hostId: true, host: { select: USER_CARD }, settings: true,
        storeId: true, sellers: SELLERS,
        store: { select: { id: true, name: true, slug: true, whatsappNumber: true } },
        products: { where: { pinnedAt: { not: null } }, orderBy: { pinnedAt: 'desc' }, take: MAX_SHOWCASE, select: { product: { select: PRODUCT_CARD } } },
        offers: { where: { endsAt: { gt: now } }, take: 1, orderBy: { createdAt: 'desc' }, select: { id: true, percent: true, units: true, unitsLeft: true, endsAt: true, product: { select: PRODUCT_CARD } } },
        games: { where: { resolvedAt: null, endsAt: { gt: now } }, take: 1, select: { id: true, question: true, options: true, prizePercent: true, endsAt: true, storeId: true } },
        challenges: { where: { status: { in: OPEN } }, take: 1, select: CHALLENGE_SELECT },
      },
    })]);
    if (!l) throw new NotFoundException('LIVE no encontrado');
    const { products, offers, games, hostId, settings, storeId, sellers, challenges, ...rest } = l;
    const ids = storeId ? await this.productCodes(id) : [];
    const shops = { storeId, sellers };
    const showcase = products.map((p) => withCode(liveCard(p.product, shops), ids));
    const game = games[0] ?? null;
    const yapaCount = settingsOf(settings).yapaGoal > 0 ? await this.yapaCount(id) : 0;
    const gameStore = game?.storeId ? await this.prisma.store.findUnique({ where: { id: game.storeId }, select: { name: true } }) : null;
    const myChoice = game && viewerId ? (await this.prisma.liveGameAnswer.findUnique({ where: { gameId_userId: { gameId: game.id, userId: viewerId } } }))?.choice ?? null : null;
    return {
      ...rest,
      isHost: viewerId === hostId,
      ...(viewerId === hostId && storeId && { tools: await this.hostTools(hostId, shops) }),
      sellers: sellers.length ? sellers.map(sellerView) : l.store ? [{ storeId: l.store.id, storeName: l.store.name, branchId: null, branchName: null }] : [],
      viewers: this.viewers(id),
      settings: settingsOf(settings),
      // Vitrina: lo encendido, lo último primero. pinned = el primero (apps viejas y «lo quiero» sin número).
      showcase,
      pinned: showcase[0] ?? null,
      offer: offers[0] ? offerView(offers[0], shops) : null,
      game: game && { ...game, myChoice, storeName: gameStore?.name ?? null },
      challenge: challenges[0] ?? null,
      yapaCount,
    };
  }

  async chat(viewerId: string | null, id: string) {
    await this.assertWatch(viewerId, id);
    const rows = await this.prisma.chatMessage.findMany({
      where: { liveSessionId: id, status: ChatMessageStatus.VISIBLE }, orderBy: { createdAt: 'desc' }, take: 50,
      select: CHAT_SELECT,
    });
    return rows.reverse().map(chatView);
  }

  // Catálogo del LIVE: en pantalla, ya mostrado, próximo u oferta. Nunca dice quién separó.
  async catalog(id: string) {
    const l = await this.prisma.liveSession.findUnique({ where: { id }, select: { storeId: true, sellers: SELLERS } });
    if (!l?.storeId) return [];
    const stores = l.sellers.length ? [...new Set(l.sellers.map((s) => s.storeId))] : [l.storeId];
    const now = new Date();
    const [products, shown, offer, ids] = await Promise.all([
      this.prisma.product.findMany({ where: { storeId: { in: stores }, status: ProductStatus.ACTIVE }, orderBy: { createdAt: 'desc' }, select: PRODUCT_CARD }),
      this.prisma.liveProduct.findMany({ where: { liveSessionId: id }, select: { productId: true, pinnedAt: true } }),
      this.prisma.liveOffer.findFirst({ where: { liveSessionId: id, endsAt: { gt: now } }, select: { productId: true, percent: true, unitsLeft: true, endsAt: true } }),
      this.productCodes(id),
    ]);
    const state = (pid: string) =>
      offer?.productId === pid ? 'OFFER' : shown.find((s) => s.productId === pid)?.pinnedAt ? 'ON_SCREEN' : shown.some((s) => s.productId === pid) ? 'SHOWN' : 'UPCOMING';
    const rank: Record<string, number> = { OFFER: 0, ON_SCREEN: 1, UPCOMING: 2, SHOWN: 3 };
    return products
      .map((p) => ({ ...withCode(liveCard(p, l), ids), state: state(p.id), ...(offer?.productId === p.id && { offerPrice: discounted(p.price, offer.percent), offerPercent: offer.percent, offerEndsAt: offer.endsAt }) }))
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
  async sendChat(user: { id: string }, id: string, body: string, replyToId?: string): Promise<{ chat?: unknown; hold?: HoldReply; blocked?: string } | null> {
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
    // Una respuesta es conversación, no un pedido.
    const intent = !replyToId && l.mode === LiveMode.COMMERCE && l.storeId && s.commentToHold && l.hostId !== user.id ? parseHoldIntent(text, s.keyword) : null;
    if (intent && l.storeId) {
      const ids = intent.code ? await this.productCodes(id) : [];
      const productId = intent.code ? ids[intent.code - 1] : l.products[0]?.productId;
      if (!productId) return { hold: { status: 'NO_PRODUCT' } };
      return { hold: await this.quickHold(user.id, id, productId, intent.option) };
    }
    const quoted = replyToId ? await this.prisma.chatMessage.findFirst({ where: { id: replyToId, liveSessionId: id, status: ChatMessageStatus.VISIBLE }, select: { id: true } }) : null;
    const m = chatView(await this.prisma.chatMessage.create({
      data: { liveSessionId: id, userId: user.id, body: text, replyToId: quoted?.id },
      select: CHAT_SELECT,
    }));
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
    const [l, p, full, mine, offer] = await Promise.all([
      this.prisma.liveSession.findFirst({ where: { id, status: LiveStatus.LIVE, mode: LiveMode.COMMERCE }, select: { storeId: true, settings: true, sellers: { where: { removedAt: null }, select: { storeId: true, branchId: true } } } }),
      this.prisma.product.findFirst({
        where: { id: productId, status: ProductStatus.ACTIVE, store: { status: StoreStatus.ACTIVE } },
        select: { id: true, title: true, price: true, stock: true, storeId: true, options: true, variants: { select: { label: true, stock: true } }, branchStock: { select: { branchId: true, label: true, stock: true } },
          store: { select: { ownerId: true, members: { where: { userId, acceptedAt: { not: null } }, select: { id: true } }, branchPayments: true, ...PAY_SELECT, branches: { ...OPEN_BRANCHES, select: BRANCH_SELECT } } },
        },
      }),
      holdLimitReached(this.prisma, userId),
      this.prisma.hold.count({ where: { userId, productId, liveSessionId: id, status: HoldStatus.ACTIVE } }),
      this.prisma.liveOffer.findFirst({ where: { liveSessionId: id, productId, endsAt: { gt: new Date() }, unitsLeft: { gt: 0 } }, select: { id: true, percent: true } }),
    ]);
    const spot = l && p && liveSpot(l, p.storeId, p.store.branches);
    if (!l || !p || !spot) return { status: 'NOT_FOUND' }; // solo productos de las tiendas de este LIVE al aire
    const product = { id: p.id, title: p.title };
    if (p.store.ownerId === userId || p.store.members.length) return { status: 'OWN', product }; // la dueña y su equipo
    if (mine) return { status: 'ALREADY', product }; // 1 unidad del mismo producto por persona al comentar
    if (full) return { status: 'LIMIT', product };
    // Con sucursales, solo cuenta el stock de las que venden aquí (y que ya pueden cobrar).
    const branches = spot.branches.filter((b) => payMethods(payTo(p.store, b)).length);
    const at = (b: { id: string }, label: string) => p.branchStock.find((s) => s.branchId === b.id && s.label === (p.variants.length ? label : ''))?.stock ?? 0;
    const stockOf = (label: string) =>
      p.store.branches.length ? branches.reduce((n, b) => n + at(b, label), 0) : p.variants.length ? p.variants.find((v) => v.label === label)?.stock ?? 0 : p.stock;
    let option: string | null = null;
    if (p.options.length) {
      option = matchOption(written, p.options);
      if (!option) return { status: 'CHOOSE', product, options: p.options.map((label) => ({ label, stock: stockOf(label) })) };
    }
    const minutes = holdMinutesOf(l.settings);
    const gate = await this.gate.take(id, p.id, option, userId, async () => stockOf(option ?? ''), minutes * 60);
    if (gate !== 'PASS') return { status: gate, product };
    let r: Awaited<ReturnType<CommerceService['holdNow']>> = null;
    try {
      const base = { userId, liveId: id, productId: p.id, storeId: p.storeId, option, hasVariants: p.variants.length > 0, price: p.price, offer, minutes };
      if (!p.store.branches.length) r = await this.commerce.holdNow(base);
      // La primera con stock; si justo se agotó, la siguiente.
      else for (const b of [...branches].sort((x, y) => Number(at(y, option ?? '') > 0) - Number(at(x, option ?? '') > 0))) if ((r = await this.commerce.holdNow({ ...base, branchId: b.id, sale: salePercent(b) }))) break;
    } catch (e) {
      await this.gate.undo(id, p.id, option, userId);
      throw e;
    }
    if (!r) {
      await this.gate.undo(id, p.id, option, userId, true);
      return { status: 'SOLD_OUT', product };
    }
    const stock = p.store.branches.length ? await this.liveStock(id, p.id) : r.stock;
    this.emit(id, 'stock', { productId: p.id, stock, ...(r.offerUnitsLeft != null && { offerUnitsLeft: r.offerUnitsLeft }) });
    if (settingsOf(l.settings).announce) this.emit(id, 'held', { productId: p.id, title: p.title, stock });
    await this.yapaTick(id);
    return { status: 'HELD', product, option, hold: r.hold };
  }

  /** Cuántas quedan de un producto entre quienes venden en este LIVE. */
  private async liveStock(id: string, productId: string) {
    const [l, p] = await Promise.all([this.shops(id), this.prisma.product.findUnique({ where: { id: productId }, select: PRODUCT_CARD })]);
    return p ? liveCard(p, l).stock : 0;
  }

  /** «Deshacer» del aviso «¡Es tuyo!»: devuelve la unidad al instante. */
  async unhold(userId: string, id: string, holdId: string) {
    const r = await this.commerce.cancelHold(userId, holdId);
    await this.gate.undo(id, r.productId, r.option, userId);
    this.emit(id, 'stock', { productId: r.productId, stock: await this.liveStock(id, r.productId) });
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

  // Número de cada producto en el LIVE («lo quiero 3»): primero los que su tienda ya tenía al entrar, en orden de creación;
  // lo que se crea o entra después va al final. Así ningún número cambia en pleno LIVE, aunque una tienda salga.
  // ponytail: caché de 60 s por instancia; un producto nuevo aparece con el siguiente número al minuto.
  private async productCodes(id: string) {
    const c = this.codes.get(id);
    if (c && Date.now() - c.at < 60_000) return c.ids;
    const l = await this.prisma.liveSession.findUnique({ where: { id }, select: { storeId: true, sellers: { orderBy: [{ joinedAt: 'asc' }, { key: 'asc' }], select: { storeId: true, joinedAt: true } } } });
    const since = new Map<string, { at: number; n: number }>();
    for (const s of l?.sellers ?? []) if (!since.has(s.storeId)) since.set(s.storeId, { at: s.joinedAt.getTime(), n: since.size });
    if (!since.size && l?.storeId) since.set(l.storeId, { at: 0, n: 0 });
    const rows = await this.prisma.product.findMany({ where: { storeId: { in: [...since.keys()] } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, storeId: true, createdAt: true } });
    const rank = (r: (typeof rows)[number]) => Math.max(since.get(r.storeId)!.at, r.createdAt.getTime());
    const ids = rows.sort((a, b) => rank(a) - rank(b) || since.get(a.storeId)!.n - since.get(b.storeId)!.n).map((r) => r.id);
    if (this.codes.size > 500) this.codes.clear(); // LIVE ya terminados
    this.codes.set(id, { at: Date.now(), ids });
    return ids;
  }

  async removeChat(hostId: string, id: string, messageId: string) {
    await this.hostLive(hostId, id);
    await this.prisma.chatMessage.updateMany({ where: { id: messageId, liveSessionId: id }, data: { status: ChatMessageStatus.DELETED } });
    this.emit(id, 'chat_removed', { id: messageId });
    return { ok: true };
  }

  // Cada herramienta se revisa en el momento y en la tienda del producto: si la dueña quita un permiso en pleno LIVE, deja
  // de funcionar, y lo que te deja hacer una tienda no vale para los productos de otra.
  private async liveCommerce(hostId: string, id: string, perm: Perm, of: { productId?: string; storeId?: string } = {}) {
    const l = await this.hostLive(hostId, id);
    if (l.status !== LiveStatus.LIVE) throw new ConflictException('El LIVE no está al aire');
    if (l.mode !== LiveMode.COMMERCE || !l.storeId) throw new BadRequestException('Disponible solo en LIVEs de venta');
    const { sellers } = await this.shops(id);
    const product = of.productId ? await this.prisma.product.findFirst({ where: { id: of.productId, status: ProductStatus.ACTIVE }, select: PRODUCT_CARD }) : null;
    const storeId = of.productId ? product?.storeId : of.storeId ?? sellers[0]?.storeId ?? l.storeId;
    if (!storeId || !liveSpot({ storeId: l.storeId, sellers }, storeId, [])) throw new NotFoundException('Esa tienda o producto no está en este LIVE');
    const access = await this.access.require(hostId, storeId, perm);
    return { storeId, access, product: product && liveCard(product, { storeId: l.storeId, sellers }) };
  }

  /** Qué herramientas ve quien transmite: las que le deja usar al menos una de las tiendas (cada acción se revisa en la suya). */
  private async hostTools(hostId: string, shops: Shops) {
    const stores = [...new Set(shops.sellers?.length ? shops.sellers.map((s) => s.storeId) : [shops.storeId!])];
    const all = (await Promise.all(stores.map((s) => this.access.access(hostId, s)))).filter((a) => !!a);
    if (!all.length) return null;
    const any = (p: Perm) => all.some((a) => can(a, p));
    const top = (k: 'maxOfferPercent' | 'maxPrizePercent', cap: number) => Math.min(Math.max(...all.map((a) => a[k])), cap);
    return { showcase: any('SHOWCASE'), offers: any('OFFERS'), trivia: any('TRIVIA'), yapa: any('YAPA'), maxOfferPercent: top('maxOfferPercent', 70), maxPrizePercent: top('maxPrizePercent', 50) };
  }

  // Vitrina: encender un producto lo pone primero sin apagar los demás. Pasado el tope se apaga el más antiguo.
  async pin(hostId: string, id: string, productId: string) {
    await this.liveCommerce(hostId, id, 'SHOWCASE', { productId });
    return this.pinProduct(id, productId);
  }

  private async pinProduct(id: string, productId: string) {
    await this.prisma.liveProduct.upsert({
      where: { liveSessionId_productId: { liveSessionId: id, productId } },
      create: { liveSessionId: id, productId, pinnedAt: new Date() },
      update: { pinnedAt: new Date() },
    });
    const old = await this.prisma.liveProduct.findMany({ where: { liveSessionId: id, pinnedAt: { not: null } }, orderBy: { pinnedAt: 'desc' }, skip: MAX_SHOWCASE, select: { productId: true } });
    if (old.length) await this.prisma.liveProduct.updateMany({ where: { liveSessionId: id, productId: { in: old.map((o) => o.productId) } }, data: { pinnedAt: null } });
    return this.emitShowcase(id);
  }

  async unpin(hostId: string, id: string, productId: string) {
    await this.liveCommerce(hostId, id, 'SHOWCASE', { productId });
    await this.prisma.liveProduct.updateMany({ where: { liveSessionId: id, productId }, data: { pinnedAt: null } });
    return this.emitShowcase(id);
  }

  private async emitShowcase(id: string) {
    const [rows, ids, l] = await Promise.all([
      this.prisma.liveProduct.findMany({ where: { liveSessionId: id, pinnedAt: { not: null } }, orderBy: { pinnedAt: 'desc' }, take: MAX_SHOWCASE, select: { product: { select: PRODUCT_CARD } } }),
      this.productCodes(id),
      this.shops(id),
    ]);
    const showcase = rows.map((r) => withCode(liveCard(r.product, l), ids));
    this.emit(id, 'showcase', showcase);
    if (showcase[0]) this.emit(id, 'pinned', showcase[0]); // apps que aún no tienen vitrina
    return showcase;
  }

  // Oferta relámpago: una a la vez. El producto pasa a pantalla y el descuento vale para lo que se separe en ese tiempo.
  async offer(hostId: string, id: string, dto: OfferDto) {
    const l = await this.liveCommerce(hostId, id, 'OFFERS', { productId: dto.productId });
    if (dto.percent > l.access.maxOfferPercent) throw new ForbiddenException(`Tu descuento máximo es ${l.access.maxOfferPercent} %`);
    const product = l.product!;
    if (dto.units > product.stock) throw new BadRequestException(`Solo tienes ${product.stock} en stock`);
    const now = new Date();
    await this.prisma.liveOffer.updateMany({ where: { liveSessionId: id, endsAt: { gt: now } }, data: { endsAt: now } });
    const offer = await this.prisma.liveOffer.create({
      data: { liveSessionId: id, productId: product.id, percent: dto.percent, units: dto.units, unitsLeft: dto.units, endsAt: new Date(now.getTime() + dto.minutes * 60_000) },
      select: { id: true, percent: true, units: true, unitsLeft: true, endsAt: true, product: { select: PRODUCT_CARD } },
    });
    await this.pinProduct(id, product.id);
    const view = offerView(offer, await this.shops(id));
    this.emit(id, 'offer', view);
    return view;
  }

  async endOffer(hostId: string, id: string) {
    const open = await this.prisma.liveOffer.findFirst({ where: { liveSessionId: id, endsAt: { gt: new Date() } }, select: { productId: true } });
    await this.liveCommerce(hostId, id, 'OFFERS', { productId: open?.productId });
    await this.prisma.liveOffer.updateMany({ where: { liveSessionId: id, endsAt: { gt: new Date() } }, data: { endsAt: new Date() } });
    this.emit(id, 'offer', null);
    return { ok: true };
  }

  // Trivia: la respuesta correcta no sale del servidor hasta que termina el tiempo.
  async startGame(hostId: string, id: string, dto: GameDto) {
    const { access, storeId } = await this.liveCommerce(hostId, id, 'TRIVIA', { storeId: dto.storeId });
    if (dto.prizePercent > access.maxPrizePercent) throw new ForbiddenException(`Tu premio máximo es ${access.maxPrizePercent} %`);
    if (dto.correctIndex >= dto.options.length) throw new BadRequestException('La respuesta correcta debe ser una de las opciones');
    if (await this.prisma.liveGame.findFirst({ where: { liveSessionId: id, resolvedAt: null }, select: { id: true } })) {
      throw new ConflictException('Ya hay una pregunta en curso');
    }
    const g = await this.prisma.liveGame.create({
      data: { liveSessionId: id, storeId, question: dto.question, options: dto.options, correctIndex: dto.correctIndex, prizePercent: dto.prizePercent, endsAt: new Date(Date.now() + GAME_SECONDS * 1000) },
      select: { id: true, question: true, options: true, prizePercent: true, endsAt: true },
    });
    setTimeout(() => this.resolveGame(g.id).catch((e) => this.log.error(e)), GAME_SECONDS * 1000 + 500).unref?.();
    const store = await this.prisma.store.findUnique({ where: { id: storeId }, select: { name: true } });
    this.emit(id, 'game', { ...g, myChoice: null, storeName: store?.name ?? null });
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
      const g = await tx.liveGame.findUniqueOrThrow({ where: { id: gameId }, select: { liveSessionId: true, correctIndex: true, prizePercent: true, storeId: true, liveSession: { select: { storeId: true, status: true } } } });
      const storeId = g.storeId ?? g.liveSession.storeId;
      const winners = await tx.liveGameAnswer.findMany({ where: { gameId, choice: g.correctIndex }, select: { userId: true } });
      if (storeId && winners.length) {
        const live = g.liveSession.status === LiveStatus.LIVE;
        await tx.coupon.createMany({
          data: winners.map((w) => ({
            userId: w.userId, storeId, percent: g.prizePercent, gameId,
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
    const [stock, offer] = await Promise.all([
      this.liveStock(id, dto.productId),
      h.offerId ? this.prisma.liveOffer.findUnique({ where: { id: h.offerId }, select: { unitsLeft: true } }) : null,
    ]);
    this.emit(id, 'stock', { productId: dto.productId, stock, ...(offer && { offerUnitsLeft: offer.unitsLeft }) });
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
        if (identity !== `obs-${l.id}` && !allowed.has(identity)) await this.livekit('RemoveParticipant', { room: l.id, identity });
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

  // Transmitir con OBS: LiveKit Ingress recibe RTMP y lo mete en la sala como otro participante («obs-<liveId>»).
  async obs(hostId: string, id: string) {
    const l = await this.hostLive(hostId, id);
    if (!ACTIVE.includes(l.status as (typeof ACTIVE)[number])) throw new ConflictException('Este LIVE ya terminó');
    const found = await this.ingresses(id);
    const info = found?.[0] ?? (found && await this.livekit<IngressInfo>('CreateIngress', {
      input_type: 'RTMP_INPUT', name: id, room_name: id, participant_identity: `obs-${id}`, participant_name: 'OBS',
    }, 'Ingress'));
    const key = info?.stream_key ?? info?.streamKey;
    if (!info?.url || !key) throw new ServiceUnavailableException({ code: 'OBS_UNAVAILABLE', message: 'No se pudo preparar la conexión con OBS. Inténtalo de nuevo' });
    return { server: info.url, key };
  }

  private async ingresses(id: string) {
    const r = await this.livekit<{ items?: IngressInfo[] }>('ListIngress', { room_name: id }, 'Ingress');
    return r && (r.items ?? []);
  }

  // Al terminar el LIVE la clave deja de servir: OBS no sigue enviando ni se acumulan conexiones en LiveKit.
  private async removeIngress(id: string) {
    for (const i of (await this.ingresses(id)) ?? []) await this.livekit('DeleteIngress', { ingress_id: i.ingress_id ?? i.ingressId }, 'Ingress');
  }

  // API de administración de LiveKit (Twirp). Sin claves configuradas no hace nada.
  private async livekit<T>(method: string, body: Record<string, unknown> & { room?: string }, service: 'RoomService' | 'Ingress' = 'RoomService'): Promise<T | null> {
    const url = this.config.get<string>('LIVEKIT_URL');
    const key = this.config.get<string>('LIVEKIT_API_KEY');
    const secret = this.config.get<string>('LIVEKIT_API_SECRET');
    if (!url || !key || !secret) return null;
    const video = service === 'Ingress' ? { ingressAdmin: true } : { room: body.room, roomAdmin: true, roomList: true, ...(method === 'DeleteRoom' && { roomCreate: true }) };
    const token = new JwtService().sign({ video }, { secret, issuer: key, expiresIn: '1m', algorithm: 'HS256' });
    try {
      const res = await fetch(`${url.replace(/^ws/, 'http')}/twirp/livekit.${service}/${method}`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`LiveKit ${method}: ${res.status}`);
      return (await res.json()) as T;
    } catch (e) {
      this.log.warn(e instanceof Error ? e.message : e);
      return null;
    }
  }

  // Juntos: avisar a toda la sala por cada entrada son millones de mensajes cuando entran miles a la vez.
  updatePeak(id: string) {
    if (this.audienceTimers.has(id)) return;
    this.audienceTimers.set(id, setTimeout(() => {
      this.audienceTimers.delete(id);
      const n = this.viewers(id);
      this.emit(id, 'viewers', { viewers: n });
      this.prisma.liveSession.updateMany({ where: { id, peakViewers: { lt: n } }, data: { peakViewers: n } }).catch((e) => this.log.warn(e));
    }, AUDIENCE_EVERY_MS));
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

const offerView = (o: { id: string; percent: number; units: number; unitsLeft: number; endsAt: Date; product: Prisma.ProductGetPayload<{ select: typeof PRODUCT_CARD }> }, shops: Shops) => ({
  ...o, product: liveCard(o.product, shops), offerPrice: discounted(o.product.price, o.percent),
});
