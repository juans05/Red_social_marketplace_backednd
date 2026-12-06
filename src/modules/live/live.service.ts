import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  BlockKind, ChatMessageStatus, CreditEntryType, CreditReservationStatus, HoldStatus, LiveMode, LiveStatus, NotificationType, Prisma,
  ProductStatus, StoreStatus, VerificationStatus, Visibility,
} from '@prisma/client';
import { randomBytes } from 'crypto';
import { Namespace } from 'socket.io';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { CommerceService } from '../commerce/commerce.service';
import { discounted } from '../commerce/pricing';
import { CreateLiveDto, GameDto, OfferDto, ProductRefDto } from './dto';
import { HIDDEN_OWNER } from '../videos/feed.service';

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
const PRIVATE_LIVE: Visibility[] = [Visibility.FRIENDS, Visibility.CLOSE_FRIENDS];

@Injectable()
export class LiveService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(LiveService.name);
  private timer?: NodeJS.Timeout;
  private hostGone = new Map<string, number>(); // LIVE → desde cuándo su sala no tiene video
  server?: Namespace; // lo asigna el gateway al iniciar
  private lastChat = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly commerce: CommerceService,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => this.sweep().catch((e) => this.log.error(e)), 15_000);
  }
  onModuleDestroy() { clearInterval(this.timer); }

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
    const reservations = await this.prisma.creditReservation.findMany({
      where: { status: CreditReservationStatus.ACTIVE, liveSession: { status: LiveStatus.LIVE } },
      select: { reservedSeconds: true, liveSession: { select: { id: true, hostId: true, startedAt: true } } },
    });
    for (const r of reservations) {
      const elapsed = (now.getTime() - (r.liveSession.startedAt?.getTime() ?? now.getTime())) / 1000;
      if (elapsed >= r.reservedSeconds) await this.end(r.liveSession.hostId, r.liveSession.id, 'Se acabó el saldo de minutos');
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

  // LIVE social: cualquiera con correo verificado. LIVE comercial: tienda aprobada y saldo de minutos.
  async create(user: AuthUser, dto: CreateLiveDto) {
    if (!user.emailVerifiedAt) throw new ForbiddenException({ code: 'EMAIL_NOT_VERIFIED', message: 'Verifica tu correo para transmitir' });
    if (await this.prisma.liveSession.findFirst({ where: { hostId: user.id, status: { in: ACTIVE } }, select: { id: true } })) {
      throw new ConflictException({ code: 'LIVE_ALREADY_ACTIVE', message: 'Ya tienes un LIVE abierto. Termínalo antes de crear otro' });
    }
    let storeId: string | undefined;
    if (dto.mode === LiveMode.COMMERCE) {
      const store = await this.prisma.store.findUnique({ where: { ownerId: user.id }, select: { id: true, status: true, verificationStatus: true } });
      if (!store) throw new BadRequestException({ code: 'NO_STORE', message: 'Abre tu tienda para vender en vivo' });
      if (store.status !== StoreStatus.ACTIVE || store.verificationStatus !== VerificationStatus.APPROVED) {
        throw new ForbiddenException({ code: 'STORE_NOT_APPROVED', message: 'Tu tienda aún no está aprobada para vender en vivo' });
      }
      if ((await this.creditBalance(user.id)) < MIN_CREDIT_SECONDS) {
        throw new ForbiddenException({ code: 'NO_CREDITS', message: 'No tienes minutos para un LIVE de venta' });
      }
      storeId = store.id;
    }
    const visibility = dto.visibility ?? Visibility.PUBLIC;
    if (visibility !== Visibility.PUBLIC && dto.mode === LiveMode.COMMERCE) {
      throw new BadRequestException({ code: 'COMMERCE_IS_PUBLIC', message: 'Los LIVE de venta son para toda la comunidad. Para amigos usa un LIVE social' });
    }
    return this.prisma.liveSession.create({
      data: { hostId: user.id, mode: dto.mode, title: dto.title, description: dto.description, storeId, visibility, status: LiveStatus.CREATED, provider: 'livekit' },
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
    const l = await this.prisma.liveSession.findFirst({ where: { id, hostId }, select: { id: true, status: true, mode: true, storeId: true, startedAt: true, title: true, visibility: true } });
    if (!l) throw new NotFoundException('LIVE no encontrado');
    return l;
  }

  async start(hostId: string, id: string) {
    const l = await this.hostLive(hostId, id);
    if (l.status !== LiveStatus.CREATED) throw new ConflictException('Este LIVE ya empezó o terminó');
    await this.prisma.$transaction(async (tx) => {
      if (l.mode === LiveMode.COMMERCE) {
        const balance = await this.creditBalance(hostId, tx);
        if (balance < MIN_CREDIT_SECONDS) throw new ForbiddenException({ code: 'NO_CREDITS', message: 'No tienes minutos para un LIVE de venta' });
        const reserved = Math.min(balance, MAX_RESERVE_SECONDS);
        await tx.creditReservation.create({ data: { liveSessionId: id, userId: hostId, reservedSeconds: reserved } });
        await tx.creditLedger.create({ data: { userId: hostId, type: CreditEntryType.RESERVE, secondsDelta: -reserved, referenceType: 'live_session', referenceId: id, idempotencyKey: `live:${id}:reserve` } });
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
      await this.prisma.notification.createMany({
        data: to.map((userId) => ({ userId, type: NotificationType.LIVE_STARTED, payload: { liveId: id, title: l.title, audience: l.visibility, closeFriends: l.visibility === Visibility.CLOSE_FRIENDS } })),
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
            { userId: hostId, type: CreditEntryType.RELEASE, secondsDelta: r.reservedSeconds, referenceType: 'live_session', referenceId: id, idempotencyKey: `live:${id}:release` },
            { userId: hostId, type: CreditEntryType.CONSUME, secondsDelta: -used, referenceType: 'live_session', referenceId: id, idempotencyKey: `live:${id}:consume` },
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
        products: { where: { pinnedAt: { not: null } }, select: { product: { select: PRODUCT_CARD } } },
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
        id: true, title: true, description: true, mode: true, visibility: true, status: true, startedAt: true, endedAt: true, hostId: true, host: { select: USER_CARD },
        store: { select: { id: true, name: true, slug: true, whatsappNumber: true } },
        products: { where: { pinnedAt: { not: null } }, select: { product: { select: PRODUCT_CARD } } },
        offers: { where: { endsAt: { gt: now } }, take: 1, orderBy: { createdAt: 'desc' }, select: { id: true, percent: true, units: true, unitsLeft: true, endsAt: true, product: { select: PRODUCT_CARD } } },
        games: { where: { resolvedAt: null, endsAt: { gt: now } }, take: 1, select: { id: true, question: true, options: true, prizePercent: true, endsAt: true } },
      },
    });
    if (!l) throw new NotFoundException('LIVE no encontrado');
    const { products, offers, games, hostId, ...rest } = l;
    const game = games[0] ?? null;
    const myChoice = game && viewerId ? (await this.prisma.liveGameAnswer.findUnique({ where: { gameId_userId: { gameId: game.id, userId: viewerId } } }))?.choice ?? null : null;
    return {
      ...rest,
      isHost: viewerId === hostId,
      viewers: this.viewers(id),
      pinned: products[0]?.product ?? null,
      offer: offers[0] ? offerView(offers[0]) : null,
      game: game && { ...game, myChoice },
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
    const [products, shown, offer] = await Promise.all([
      this.prisma.product.findMany({ where: { storeId: l.storeId, status: ProductStatus.ACTIVE }, orderBy: { createdAt: 'desc' }, select: PRODUCT_CARD }),
      this.prisma.liveProduct.findMany({ where: { liveSessionId: id }, select: { productId: true, pinnedAt: true } }),
      this.prisma.liveOffer.findFirst({ where: { liveSessionId: id, endsAt: { gt: now } }, select: { productId: true, percent: true, unitsLeft: true, endsAt: true } }),
    ]);
    const state = (pid: string) =>
      offer?.productId === pid ? 'OFFER' : shown.find((s) => s.productId === pid)?.pinnedAt ? 'ON_SCREEN' : shown.some((s) => s.productId === pid) ? 'SHOWN' : 'UPCOMING';
    const rank: Record<string, number> = { OFFER: 0, ON_SCREEN: 1, UPCOMING: 2, SHOWN: 3 };
    return products
      .map((p) => ({ ...p, state: state(p.id), ...(offer?.productId === p.id && { offerPrice: discounted(p.price, offer.percent), offerPercent: offer.percent, offerEndsAt: offer.endsAt }) }))
      .sort((a, b) => rank[a.state] - rank[b.state]);
  }

  // Para quien transmite: cifras agregadas, sin nombres.
  async stats(hostId: string, id: string) {
    const l = await this.hostLive(hostId, id);
    const [held, orders, reservation] = await Promise.all([
      this.prisma.hold.groupBy({ by: ['productId'], where: { liveSessionId: id, status: { in: [HoldStatus.ACTIVE, HoldStatus.ORDERED] } }, _count: { _all: true } }),
      this.prisma.order.count({ where: { liveSessionId: id } }),
      this.prisma.creditReservation.findUnique({ where: { liveSessionId: id }, select: { reservedSeconds: true } }),
    ]);
    const elapsed = l.startedAt ? Math.floor((Date.now() - l.startedAt.getTime()) / 1000) : 0;
    return {
      viewers: this.viewers(id),
      held: held.reduce((s, h) => s + h._count._all, 0),
      heldByProduct: Object.fromEntries(held.map((h) => [h.productId, h._count._all])),
      orders,
      secondsLeft: reservation ? Math.max(0, reservation.reservedSeconds - elapsed) : null,
    };
  }

  // ---------- Interacción ----------

  // Chat en vivo. Mensajes cortos, uno cada 1.5 s por persona; si quien transmite te bloqueó, no se publica.
  async sendChat(user: { id: string }, id: string, body: string) {
    const text = body.trim().slice(0, 200);
    if (!text) return null;
    const last = this.lastChat.get(user.id) ?? 0;
    if (Date.now() - last < 1500) return null;
    this.lastChat.set(user.id, Date.now());
    const l = await this.prisma.liveSession.findFirst({
      where: { id, status: LiveStatus.LIVE, host: { blocking: { none: { blockedId: user.id } } } }, select: { id: true },
    });
    if (!l || !(await this.canWatch(user.id, id))) return null;
    const m = await this.prisma.chatMessage.create({
      data: { liveSessionId: id, userId: user.id, body: text },
      select: { id: true, body: true, createdAt: true, user: { select: USER_CARD } },
    });
    this.emit(id, 'chat', m);
    return m;
  }

  async removeChat(hostId: string, id: string, messageId: string) {
    await this.hostLive(hostId, id);
    await this.prisma.chatMessage.updateMany({ where: { id: messageId, liveSessionId: id }, data: { status: ChatMessageStatus.DELETED } });
    this.emit(id, 'chat_removed', { id: messageId });
    return { ok: true };
  }

  private async liveCommerce(hostId: string, id: string) {
    const l = await this.hostLive(hostId, id);
    if (l.status !== LiveStatus.LIVE) throw new ConflictException('El LIVE no está al aire');
    if (l.mode !== LiveMode.COMMERCE || !l.storeId) throw new BadRequestException('Disponible solo en LIVEs de venta');
    return { ...l, storeId: l.storeId };
  }

  private async storeProduct(storeId: string, productId: string) {
    const p = await this.prisma.product.findFirst({ where: { id: productId, storeId, status: ProductStatus.ACTIVE }, select: PRODUCT_CARD });
    if (!p) throw new NotFoundException('Producto no encontrado en tu tienda');
    return p;
  }

  async pin(hostId: string, id: string, productId: string) {
    const l = await this.liveCommerce(hostId, id);
    const product = await this.storeProduct(l.storeId, productId);
    await this.prisma.$transaction([
      this.prisma.liveProduct.updateMany({ where: { liveSessionId: id, pinnedAt: { not: null } }, data: { pinnedAt: null } }),
      this.prisma.liveProduct.upsert({
        where: { liveSessionId_productId: { liveSessionId: id, productId } },
        create: { liveSessionId: id, productId, pinnedAt: new Date() },
        update: { pinnedAt: new Date() },
      }),
    ]);
    this.emit(id, 'pinned', product);
    return product;
  }

  // Oferta relámpago: una a la vez. El producto pasa a pantalla y el descuento vale para lo que se separe en ese tiempo.
  async offer(hostId: string, id: string, dto: OfferDto) {
    const l = await this.liveCommerce(hostId, id);
    const product = await this.storeProduct(l.storeId, dto.productId);
    if (dto.units > product.stock) throw new BadRequestException(`Solo tienes ${product.stock} en stock`);
    const now = new Date();
    await this.prisma.liveOffer.updateMany({ where: { liveSessionId: id, endsAt: { gt: now } }, data: { endsAt: now } });
    const offer = await this.prisma.liveOffer.create({
      data: { liveSessionId: id, productId: product.id, percent: dto.percent, units: dto.units, unitsLeft: dto.units, endsAt: new Date(now.getTime() + dto.minutes * 60_000) },
      select: { id: true, percent: true, units: true, unitsLeft: true, endsAt: true, product: { select: PRODUCT_CARD } },
    });
    await this.pin(hostId, id, product.id);
    this.emit(id, 'offer', offerView(offer));
    return offerView(offer);
  }

  async endOffer(hostId: string, id: string) {
    await this.hostLive(hostId, id);
    await this.prisma.liveOffer.updateMany({ where: { liveSessionId: id, endsAt: { gt: new Date() } }, data: { endsAt: new Date() } });
    this.emit(id, 'offer', null);
    return { ok: true };
  }

  // Trivia: la respuesta correcta no sale del servidor hasta que termina el tiempo.
  async startGame(hostId: string, id: string, dto: GameDto) {
    await this.liveCommerce(hostId, id);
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
