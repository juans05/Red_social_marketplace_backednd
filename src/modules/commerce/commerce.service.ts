import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  HoldStatus, LiveMode, LiveStatus, NotificationType, OrderStatus, PaymentAttemptStatus, PaymentMethod, Prisma, ProductStatus, StoreStatus, UserRole, VerificationStatus,
} from '@prisma/client';
import { AdOfferStatus } from '@prisma/client';
import { randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { CloudinaryService } from '../media/cloudinary.service';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { AppearanceDto, CheckoutDto, HoldDto, OrderStatusDto, ProductDto, ReceiptDto, ReviewDto, StoreDocumentsDto, StoreDto, StoreProfileDto, UpdateProductDto } from './dto';
import { BRANCH_SELECT, DELIVERY, OPEN_BRANCHES, PAY_SELECT, branchCode, deliveryOf, payMethods, payTo, salePercent, syncTotals } from './branches';
import { Access, MAX_OWN_STORES, StoreAccessService, inScope } from './store-access';
import { median, orderCollections, profileError, profileOf, readableColor, storeFaqs } from './store-page';
import { HOLD_MINUTES, MAX_ACTIVE_HOLDS, PAY_MINUTES, buildVariants, canAdvance, deliveryCharge, discounted, holdMinutesOf, orderTotals } from './pricing';
import { shippingAddress } from './places';

type Tx = Prisma.TransactionClient;


const PRODUCT_SELECT = {
  id: true, storeId: true, title: true, description: true, price: true, currency: true, stock: true, status: true, images: true, options: true,
  variantGroups: true, variants: { select: { label: true, stock: true } }, collection: true, categoryId: true, branchStock: { select: { branchId: true, label: true, stock: true } },
} satisfies Prisma.ProductSelect;
const STORE_PUBLIC = {
  id: true, name: true, slug: true, description: true, logoUrl: true, coverUrl: true, themeColor: true, verificationStatus: true, whatsappNumber: true, district: true,
  deliveryFee: true, deliveryArea: true, shippingFee: true,
  owner: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
} satisfies Prisma.StoreSelect;
/** Lo que quien compra necesita para elegir sucursal. Las de cobro propio sin configurar no salen: no pueden vender. */
const BRANCH_PUBLIC = { branchPayments: true, ...PAY_SELECT, branches: { ...OPEN_BRANCHES, select: BRANCH_SELECT } } satisfies Prisma.StoreSelect;
type BranchStore = Prisma.StoreGetPayload<{ select: typeof BRANCH_PUBLIC }>;
const publicBranches = (s: BranchStore) =>
  (s.branches ?? []).filter((b) => payMethods(payTo(s, b)).length).map((b) => ({ id: b.id, name: b.name, address: b.pickupAddress, hours: b.hours, salePercent: salePercent(b) }));
const PAGE = { featuredProductIds: true, profile: true } satisfies Prisma.StoreSelect;
const PAID = [OrderStatus.PAID, OrderStatus.PROCESSING, OrderStatus.SHIPPED, OrderStatus.FULFILLED];
const LIMA_MS = -5 * 3600_000; // Perú no cambia de hora
const limaDay = (d: Date) => new Date(new Date(d.getTime() + LIMA_MS).toISOString().slice(0, 10));
// public_id de una imagen nuestra a partir de su URL (…/upload/<transformación>/v<versión>/<public_id>).
const publicIdOf = (url: string | null) => url?.match(/\/v\d+\/(liveza\/[\w/]+)$/)?.[1] ?? null;
const CATALOG_PAGE = 20;
const ORDER_SELECT = {
  id: true, status: true, paymentMethod: true, currency: true, subtotal: true, discount: true, total: true, buyerNote: true,
  reservationExpiresAt: true, createdAt: true, liveSessionId: true, deliveryMethod: true, shippingFee: true, shippingAddress: true, trackingCode: true,
  items: {
    select: {
      id: true, productId: true, titleSnapshot: true, option: true, unitPrice: true, quantity: true, lineTotal: true,
      product: { select: { images: true } }, review: { select: { rating: true, comment: true } },
    },
  },
  store: { select: { id: true, name: true, slug: true, whatsappNumber: true, ownerId: true, branchPayments: true, ...PAY_SELECT, ...DELIVERY } },
  branch: { select: BRANCH_SELECT },
  buyer: { select: { id: true, username: true, displayName: true } },
  paymentAttempts: { select: { id: true, status: true, evidenceUrl: true, externalReference: true, createdAt: true, reviewedAt: true }, orderBy: { createdAt: 'desc' } },
} satisfies Prisma.OrderSelect;

/** El pedido dice a dónde pagar y dónde recoger según su sucursal. store.* también: las apps anteriores leen de ahí. */
function orderView({ store, branch, ...o }: Prisma.OrderGetPayload<{ select: typeof ORDER_SELECT }>) {
  const pay = payTo(store, branch);
  const { whatsappNumber, pickupAddress } = deliveryOf(store, branch);
  return {
    ...o, payTo: pay, branch: branch && { id: branch.id, name: branch.name },
    store: { id: store.id, name: store.name, slug: store.slug, ownerId: store.ownerId, whatsappNumber, pickupAddress, yapeNumber: pay.yapeNumber, plinNumber: pay.plinNumber },
  };
}

@Injectable()
export class CommerceService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(CommerceService.name);
  private timer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService, private readonly cloudinary: CloudinaryService, private readonly access: StoreAccessService) {}

  // ponytail: barrido en memoria cada minuto en cada instancia. Es seguro con varias réplicas porque cada
  // devolución de stock va condicionada al estado (updateMany ... where status). Pasar a una cola si el volumen crece.
  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => this.sweep().catch((e) => this.log.error(e)), 60_000);
  }
  onModuleDestroy() { clearInterval(this.timer); }

  async sweep(now = new Date()) {
    const holds = await this.prisma.hold.findMany({ where: { status: HoldStatus.ACTIVE, expiresAt: { lt: now } }, select: { id: true }, take: 500 });
    for (const h of holds) await this.prisma.$transaction((tx) => this.releaseHold(tx, h.id, HoldStatus.EXPIRED));
    const orders = await this.prisma.order.findMany({
      where: { status: OrderStatus.PENDING_PAYMENT, reservationExpiresAt: { lt: now } }, select: { id: true }, take: 200,
    });
    for (const o of orders) await this.prisma.$transaction((tx) => this.cancelOrderTx(tx, o.id, OrderStatus.PENDING_PAYMENT));
    await this.warnExpiring(now);
  }

  // Un aviso antes de perder lo separado (5 min) o el pedido sin pagar (10 min). warnedAt se marca antes de avisar:
  // con varias réplicas sale una sola vez, y varios separados de una persona van en un solo aviso.
  async warnExpiring(now = new Date()) {
    const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
    const warn = (userId: string, payload: Prisma.InputJsonObject) =>
      this.prisma.notification.create({ data: { userId, type: NotificationType.SYSTEM, payload } }).catch((e) => this.log.warn(e));
    const soon = { status: HoldStatus.ACTIVE, warnedAt: null, expiresAt: { gt: now, lte: at(5) } };
    for (const { userId } of await this.prisma.hold.findMany({ where: soon, select: { userId: true }, distinct: ['userId'], take: 500 })) {
      const { count } = await this.prisma.hold.updateMany({ where: { ...soon, userId }, data: { warnedAt: now } });
      if (count) await warn(userId, { kind: 'HOLD_EXPIRING' });
    }
    const unpaid = { status: OrderStatus.PENDING_PAYMENT, warnedAt: null, reservationExpiresAt: { gt: now, lte: at(10) } };
    for (const o of await this.prisma.order.findMany({ where: unpaid, select: { id: true, buyerId: true }, take: 200 })) {
      const { count } = await this.prisma.order.updateMany({ where: { ...unpaid, id: o.id }, data: { warnedAt: now } });
      if (count) await warn(o.buyerId, { kind: 'PAY_EXPIRING', orderId: o.id });
    }
  }

  // ---------- Tienda ----------

  // La tienda elegida en la app (storeId) o la primera propia. Trae qué puede hacer esta persona en ella.
  async myStore(userId: string, storeId?: string) {
    const a = await this.access.access(userId, storeId);
    if (!a) return null;
    const s = await this.prisma.store.findUnique({
      where: { id: a.storeId },
      select: { ...STORE_PUBLIC, ...DELIVERY, ...PAGE, yapeNumber: true, plinNumber: true, status: true, ruc: true, selfieDocId: true, businessPhotoIds: true, verificationNote: true, branches: { ...OPEN_BRANCHES, select: { id: true, name: true } } },
    });
    if (!s) return null;
    // Los documentos son privados: a la tienda solo se le dice qué envió, no se le devuelven los archivos.
    const { selfieDocId, businessPhotoIds, branches, ...rest } = s;
    return {
      ...rest, profile: profileOf(s.profile), documents: { selfie: !!selfieDocId, businessPhotos: businessPhotoIds.length }, taps7d: await this.taps7d(s.id),
      access: { role: a.role, permissions: a.perms, maxOfferPercent: a.maxOfferPercent, maxPrizePercent: a.maxPrizePercent, branchIds: a.branchIds ?? [] },
      branches: (branches ?? []).filter((b) => inScope(a, b.id)),
    };
  }

  // La tienda envía (o corrige) sus documentos y vuelve a la cola de verificación.
  async submitDocuments(user: AuthUser, storeId: string | undefined, dto: StoreDocumentsDto) {
    const a = await this.access.access(user.id, storeId);
    if (!a) throw new NotFoundException('Primero abre tu tienda');
    if (a.role !== 'OWNER') throw new ForbiddenException('Solo la dueña envía los documentos de verificación');
    const store = await this.prisma.store.findUniqueOrThrow({ where: { id: a.storeId }, select: { id: true, verificationStatus: true } });
    const ids = [...new Set([dto.selfiePublicId, ...dto.businessPhotoIds])];
    await Promise.all(ids.map((id) => this.cloudinary.verifyUpload(user.id, 'kyc', id)));
    const before = await this.prisma.store.findUniqueOrThrow({ where: { id: store.id }, select: { selfieDocId: true, businessPhotoIds: true } });
    await this.prisma.store.update({
      where: { id: store.id },
      data: {
        ruc: dto.ruc || null,
        selfieDocId: dto.selfiePublicId,
        businessPhotoIds: [...new Set(dto.businessPhotoIds)],
        // Una tienda ya aprobada sigue aprobada al actualizar documentos; una rechazada vuelve a revisión.
        ...(store.verificationStatus !== VerificationStatus.APPROVED && { verificationStatus: VerificationStatus.PENDING, verificationNote: null }),
      },
    });
    // Los documentos reemplazados no se guardan: menos copias de un DNI, menos riesgo.
    for (const old of [before.selfieDocId, ...before.businessPhotoIds]) if (old && !ids.includes(old)) void this.cloudinary.destroy('image', old, 'authenticated');
    return this.myStore(user.id, store.id);
  }

  // Abrir tienda convierte la cuenta en vendedora. La verificación (para vender en LIVE) la aprueba el equipo.
  // Editar la tienda elegida: la dueña o un administrador; Yape y Plin, solo con permiso de cobros.
  // Sin ninguna tienda, abre la primera (así funcionan las versiones de la app que no eligen tienda).
  async saveStore(user: AuthUser, storeId: string | undefined, dto: StoreDto) {
    const a = await this.access.access(user.id, storeId);
    if (!a) return this.createStore(user, dto);
    if (a.role === 'PRESENTER' || a.branchIds?.length) throw new ForbiddenException('No puedes editar esta tienda');
    const current = await this.prisma.store.findUniqueOrThrow({ where: { id: a.storeId }, select: { yapeNumber: true, plinNumber: true } });
    const paysChange = (dto.yapeNumber ?? null) !== current.yapeNumber || (dto.plinNumber ?? null) !== current.plinNumber;
    if (paysChange) await this.access.require(user.id, a.storeId, 'PAYMENTS', { active: false });
    return this.prisma.store.update({ where: { id: a.storeId }, data: dto, select: { ...STORE_PUBLIC, ...DELIVERY, yapeNumber: true, plinNumber: true, status: true } });
  }

  // Abrir otra empresa: hasta MAX_OWN_STORES por persona. La cuenta pasa a vendedora.
  async createStore(user: AuthUser, dto: StoreDto) {
    if (!user.emailVerifiedAt) throw new ForbiddenException({ code: 'EMAIL_NOT_VERIFIED', message: 'Verifica tu correo para abrir tu tienda' });
    if ((await this.prisma.store.count({ where: { ownerId: user.id, status: { not: StoreStatus.CLOSED } } })) >= MAX_OWN_STORES) {
      throw new BadRequestException({ code: 'STORE_LIMIT', message: `Puedes tener hasta ${MAX_OWN_STORES} tiendas` });
    }
    return this.prisma.$transaction(async (tx) => {
      const store = await tx.store.create({
        data: { ...dto, ownerId: user.id, slug: `${slugify(dto.name)}-${randomBytes(3).toString('hex')}` },
        select: { ...STORE_PUBLIC, ...DELIVERY, yapeNumber: true, plinNumber: true, status: true },
      });
      if (!user.roles.includes(UserRole.SELLER)) await tx.user.update({ where: { id: user.id }, data: { roles: { push: UserRole.SELLER } } });
      return store;
    });
  }

  // Página pública de la tienda. Lo que la vendedora apagó no se manda; del dueño va solo el id (para «Seguir»)
  // salvo que ella active «Atendida por».
  async store(slugOrId: string, viewerId?: string): Promise<Record<string, any>> {
    const store = await this.prisma.store.findFirst({
      where: { OR: [{ slug: slugOrId }, { id: slugOrId }], status: StoreStatus.ACTIVE },
      select: { ...STORE_PUBLIC, ...PAGE, ...BRANCH_PUBLIC, pickupAddress: true, createdAt: true },
    });
    if (!store) throw new NotFoundException('Tienda no disponible');
    const { featuredProductIds, profile: raw, pickupAddress, createdAt, owner, ...more } = store;
    const pub = withoutPay(more);
    // Con cobro por sucursal, los medios de pago son los de cualquiera de ellas. Los números solo se ven en el pedido.
    const payInfos = store.branches?.length ? store.branches.map((b) => payTo(store, b)) : [payTo(store, null)];
    const pays = [...new Set(payInfos.flatMap(payMethods))];
    const yapeNumber = payInfos.find((x) => x.yapeNumber)?.yapeNumber ?? null;
    const plinNumber = payInfos.find((x) => x.plinNumber)?.plinNumber ?? null;
    const p = profileOf(raw);
    const [products, rating, sales, reviewed, followers, following, live] = await Promise.all([
      this.prisma.product.findMany({ where: { storeId: store.id, status: ProductStatus.ACTIVE }, orderBy: { createdAt: 'desc' }, select: PRODUCT_SELECT }),
      this.prisma.review.aggregate({ where: { storeId: store.id }, _avg: { rating: true }, _count: true }),
      p.show.badges ? this.prisma.order.count({ where: { storeId: store.id, status: { in: PAID } } }) : 0,
      p.show.badges
        ? this.prisma.paymentAttempt.findMany({ where: { order: { storeId: store.id }, reviewedAt: { not: null } }, orderBy: { reviewedAt: 'desc' }, take: 20, select: { createdAt: true, reviewedAt: true } })
        : [],
      p.show.followers ? this.prisma.follow.count({ where: { followedId: owner.id } }) : null,
      viewerId ? this.prisma.follow.findUnique({ where: { followerId_followedId: { followerId: viewerId, followedId: owner.id } } }) : null,
      p.show.live ? this.prisma.liveSession.findFirst({ where: { hostId: owner.id, mode: LiveMode.COMMERCE, status: LiveStatus.LIVE }, select: { id: true } }) : null,
    ]);
    const ratings = await this.productRatings(products.map((x) => x.id));
    const items = products.map((x) => ({ ...x, rating: ratings.get(x.id) ?? null }));
    const byId = new Map(items.map((x) => [x.id, x]));
    const counts = new Map<string, number>();
    for (const x of items) if (x.collection) counts.set(x.collection, (counts.get(x.collection) ?? 0) + 1);
    const minutes = reviewed.map((r) => (r.reviewedAt!.getTime() - r.createdAt.getTime()) / 60_000);
    const pay = median(minutes);
    return {
      ...pub,
      owner: p.show.owner ? owner : { id: owner.id },
      pickup: !!pickupAddress,
      pays,
      branches: publicBranches(store),
      rating: { average: rating._avg.rating, count: rating._count },
      products: items,
      featured: p.show.featured ? featuredProductIds.map((id) => byId.get(id)).filter(Boolean) : [],
      collections: orderCollections([...counts].map(([name, count]) => ({ name, count })), p.tabs),
      profile: { show: p.show, ...(p.show.hours && p.hours && { hours: p.hours }), returns: p.returns, waTemplate: p.waTemplate },
      ...(p.show.faq && { faq: storeFaqs({ ...store, pickupAddress, yapeNumber, plinNumber }, p) }),
      ...(p.show.badges && {
        badges: {
          verified: store.verificationStatus === VerificationStatus.APPROVED,
          ...(sales >= 5 && { sales }),
          fastPay: minutes.length >= 5 && pay !== null && pay <= 30,
          since: new Date(createdAt.getTime() + LIMA_MS).toISOString().slice(0, 7),
        },
      }),
      ...(followers !== null && { followers }),
      ...(viewerId && { following: !!following }),
      ...(live && { live: live.id }),
    };
  }

  async saveAppearance(userId: string, storeId: string | undefined, dto: AppearanceDto) {
    const a = await this.access.require(userId, storeId, 'PRODUCTS', { active: false });
    const store = await this.prisma.store.findUniqueOrThrow({ where: { id: a.storeId }, select: { id: true, logoUrl: true, coverUrl: true } });
    if (dto.featuredProductIds?.length) {
      const own = await this.prisma.product.findMany({ where: { id: { in: dto.featuredProductIds }, storeId: store.id }, select: { id: true } });
      if (own.length !== dto.featuredProductIds.length) throw new BadRequestException('Ese producto no es de tu tienda');
    }
    const image = async (purpose: 'avatar' | 'cover', id: string | null | undefined, t: string) =>
      id === undefined ? undefined : id === null ? null : this.cloudinary.imageUrl(await this.cloudinary.verifyUpload(userId, purpose, id), t);
    const [logoUrl, coverUrl] = await Promise.all([image('avatar', dto.logoPublicId, 'c_fill,w_400,h_400'), image('cover', dto.coverPublicId, 'c_fill,w_1200,h_675')]);
    await this.prisma.store.update({
      where: { id: store.id },
      data: {
        ...(logoUrl !== undefined && { logoUrl }),
        ...(coverUrl !== undefined && { coverUrl }),
        ...(dto.themeColor !== undefined && { themeColor: dto.themeColor && readableColor(dto.themeColor) }),
        ...(dto.featuredProductIds && { featuredProductIds: dto.featuredProductIds }),
      },
    });
    // La imagen reemplazada o quitada se borra: no queda una portada vieja ocupando espacio.
    for (const [now, before] of [[logoUrl, store.logoUrl], [coverUrl, store.coverUrl]] as const) {
      const old = now !== undefined && now !== before ? publicIdOf(before) : null;
      if (old) void this.cloudinary.destroy('image', old);
    }
    return this.myStore(userId, store.id);
  }

  async saveProfile(userId: string, storeId: string | undefined, dto: StoreProfileDto) {
    const { storeId: id } = await this.access.require(userId, storeId, 'PRODUCTS', { active: false });
    const store = { id };
    const p = profileOf(dto);
    const error = profileError(p);
    if (error) throw new BadRequestException(error);
    await this.prisma.store.update({ where: { id: store.id }, data: { profile: p } });
    return this.myStore(userId, store.id);
  }

  // Un toque en una pregunta rápida o en WhatsApp, sumado al día de Lima. Una tienda que no existe se ignora.
  async tap(slugOrId: string, kind: string, now = new Date()) {
    const store = await this.prisma.store.findFirst({ where: { OR: [{ slug: slugOrId }, { id: slugOrId }], status: StoreStatus.ACTIVE }, select: { id: true } });
    if (!store) return;
    const day = limaDay(now);
    await this.prisma.storeTap.upsert({
      where: { storeId_kind_day: { storeId: store.id, kind, day } },
      create: { storeId: store.id, kind, day, count: 1 },
      update: { count: { increment: 1 } },
    });
  }

  async taps7d(storeId: string, now = new Date()) {
    const rows = await this.prisma.storeTap.groupBy({ by: ['kind'], where: { storeId, day: { gte: new Date(limaDay(now).getTime() - 6 * 86_400_000) } }, _sum: { count: true } });
    const byKind = Object.fromEntries(rows.map((r) => [r.kind, r._sum.count ?? 0]));
    const sum = (f: (k: string) => boolean) => rows.filter((r) => f(r.kind)).reduce((n, r) => n + (r._sum.count ?? 0), 0);
    return { whatsapp: sum((k) => k === 'whatsapp'), faq: sum((k) => k.startsWith('faq:')), byKind };
  }

  // Catálogo de todas las tiendas: lo nuevo primero, solo con stock.
  // ponytail: el precio se compara con el de lista, sin las ofertas de la sucursal; el distrito es el de la empresa.
  async catalog(q?: string, cursor?: string, f: { categoryId?: string; district?: string; minPrice?: number; maxPrice?: number } = {}) {
    const rows = await this.prisma.product.findMany({
      where: {
        status: ProductStatus.ACTIVE, stock: { gt: 0 }, store: { status: StoreStatus.ACTIVE, ...(f.district && { district: f.district }) },
        ...(f.categoryId && { categoryId: f.categoryId }), price: { gte: f.minPrice, lte: f.maxPrice },
        ...(q && { OR: [{ title: { contains: q, mode: 'insensitive' } }, { description: { contains: q, mode: 'insensitive' } }] }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: CATALOG_PAGE + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      select: { ...PRODUCT_SELECT, store: { select: { id: true, name: true, slug: true, district: true, ...BRANCH_PUBLIC } } },
    });
    const items = rows.slice(0, CATALOG_PAGE).map(({ store: s, ...p }) => ({ ...p, store: { id: s.id, name: s.name, slug: s.slug, district: s.district, branches: publicBranches(s) } }));
    const ratings = await this.productRatings(items.map((p) => p.id));
    return { items: items.map((p) => ({ ...p, rating: ratings.get(p.id) ?? null })), nextCursor: rows.length > CATALOG_PAGE ? items.at(-1)!.id : null };
  }

  private async productRatings(ids: string[]) {
    if (!ids.length) return new Map<string, { average: number; count: number }>();
    const rows = await this.prisma.review.groupBy({ by: ['productId'], where: { productId: { in: ids } }, _avg: { rating: true }, _count: true });
    return new Map(rows.map((r) => [r.productId, { average: r._avg.rating ?? 0, count: r._count }]));
  }

  async storeReviews(slugOrId: string) {
    return this.prisma.review.findMany({
      where: { store: { OR: [{ slug: slugOrId }, { id: slugOrId }], status: StoreStatus.ACTIVE } }, // misma regla que la tienda
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: {
        id: true, rating: true, comment: true, createdAt: true,
        product: { select: { id: true, title: true } }, buyer: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      },
    });
  }

  // Solo quien compró y recibió el producto puede reseñarlo, una vez.
  async review(userId: string, dto: ReviewDto) {
    const item = await this.prisma.orderItem.findFirst({
      where: { id: dto.orderItemId, order: { buyerId: userId, status: OrderStatus.FULFILLED } },
      select: { id: true, productId: true, order: { select: { storeId: true } } },
    });
    if (!item) throw new NotFoundException('Solo puedes reseñar productos de pedidos entregados');
    try {
      return await this.prisma.review.create({
        data: { orderItemId: item.id, productId: item.productId, storeId: item.order.storeId, buyerId: userId, rating: dto.rating, comment: dto.comment?.trim() || null },
        select: { id: true, rating: true, comment: true, createdAt: true },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Ya reseñaste este producto');
      throw e;
    }
  }

  async setVerification(actorId: string, storeId: string, status: VerificationStatus, reason: string, ip: string) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.store.findUniqueOrThrow({ where: { id: storeId }, select: { verificationStatus: true, selfieDocId: true, businessPhotoIds: true } });
      if (status === VerificationStatus.APPROVED && (!before.selfieDocId || !before.businessPhotoIds.length)) {
        throw new BadRequestException({ code: 'STORE_DOCUMENTS_MISSING', message: 'La tienda todavía no envió su selfie con DNI y fotos del negocio' });
      }
      const s = await tx.store.update({
        where: { id: storeId },
        data: { verificationStatus: status, verificationNote: status === VerificationStatus.REJECTED ? reason : null },
        select: { id: true, verificationStatus: true, ownerId: true },
      });
      await tx.auditLog.create({ data: { actorId, action: 'store.verification', entityType: 'store', entityId: storeId, before, after: { verificationStatus: status }, reason, ipAddress: ip } });
      await tx.notification.create({ data: { userId: s.ownerId, type: NotificationType.SYSTEM, payload: { kind: 'STORE_VERIFICATION', status, reason } } });
      return s;
    });
  }

  // Panel de moderación: tiendas por estado de verificación, con el saldo de minutos de LIVE de su dueña.
  // ponytail: tope de 100 por estado; paginar si hay más tiendas en cola.
  async adminStores(status?: VerificationStatus) {
    const stores = await this.prisma.store.findMany({
      // En «por aprobar» solo las que ya enviaron documentos.
      where: status ? { verificationStatus: status, ...(status === VerificationStatus.PENDING && { selfieDocId: { not: null } }) } : {},
      orderBy: { createdAt: status === VerificationStatus.PENDING ? 'asc' : 'desc' },
      take: 100,
      select: {
        id: true, name: true, slug: true, verificationStatus: true, yapeNumber: true, plinNumber: true, createdAt: true,
        pickupAddress: true, deliveryFee: true, shippingFee: true, ruc: true, selfieDocId: true, businessPhotoIds: true, verificationNote: true,
        owner: { select: { id: true, username: true, displayName: true, birthDate: true, createdAt: true } }, _count: { select: { products: true } },
      },
    });
    const sums = await this.prisma.creditLedger.groupBy({ by: ['userId'], where: { userId: { in: stores.map((s) => s.owner.id) } }, _sum: { secondsDelta: true } });
    const balance = new Map(sums.map((r) => [r.userId, r._sum.secondsDelta ?? 0]));
    // Solo cuántos documentos hay: las imágenes se piden una a una a GET admin/stores/:id/documents/:n.
    return stores.map(({ selfieDocId, businessPhotoIds, ...s }) => ({
      ...s,
      balanceSeconds: balance.get(s.owner.id) ?? 0,
      documents: { selfie: !!selfieDocId, businessPhotos: businessPhotoIds.length },
    }));
  }

  // n = 0: selfie con DNI; 1..3: fotos del negocio. Se baja de Cloudinary con el enlace firmado y se entrega desde aquí.
  async storeDocument(actorId: string, storeId: string, n: number, ip: string) {
    const s = await this.prisma.store.findUnique({ where: { id: storeId }, select: { selfieDocId: true, businessPhotoIds: true } });
    const publicId = n === 0 ? s?.selfieDocId : s?.businessPhotoIds[n - 1];
    if (!publicId) throw new NotFoundException('Documento no encontrado');
    const res = await fetch(this.cloudinary.privateImageUrl(publicId));
    if (!res.ok) throw new NotFoundException('No se pudo cargar el documento');
    await this.prisma.auditLog.create({ data: { actorId, action: 'store.document.view', entityType: 'store', entityId: storeId, after: { n }, ipAddress: ip } });
    return Buffer.from(await res.arrayBuffer());
  }

  // ---------- Productos ----------


  // Fotos en orden: una URL se conserva solo si ya es de este producto; un public_id se verifica en Cloudinary.
  private async photos(userId: string, photos?: string[], current: string[] = []) {
    if (!photos) return undefined;
    return Promise.all(photos.map(async (x) => {
      if (!/^https?:\/\//.test(x)) return this.cloudinary.imageUrl(await this.cloudinary.verifyUpload(userId, 'product', x), 'c_fill,w_900,h_1200');
      if (!current.includes(x)) throw new BadRequestException('Esa foto no es de este producto');
      return x;
    }));
  }

  async createProduct(userId: string, store: string | undefined, dto: ProductDto) {
    const a = await this.access.require(userId, store, 'PRODUCTS');
    if (a.branchIds?.length) throw new ForbiddenException(SCOPED_PRODUCTS);
    const { storeId } = a;
    const { imagePublicIds, photos, variantGroups, variants, branchStock, ...data } = dto;
    const v = buildVariants(variantGroups, variants);
    const images = (await this.photos(userId, photos ?? imagePublicIds)) ?? [];
    return this.prisma.$transaction(async (tx) => {
      const p = await tx.product.create({
        data: {
          ...data, storeId, status: dto.status ?? ProductStatus.ACTIVE, images,
          options: v ? v.variants.map((x) => x.label) : cleanOptions(dto.options),
          ...(v && { stock: v.stock, variantGroups: v.groups, variants: { create: v.variants } }),
        },
        select: { id: true },
      });
      // Con sucursales: lo que se repartió o, si la app no lo dijo, todo a la primera.
      const first = await tx.storeBranch.findFirst({ ...OPEN_BRANCHES, where: { storeId, archivedAt: null }, select: { id: true } });
      if (first) await this.setBranchStock(tx, a, p.id, branchStock ?? (v ? v.variants.map((x) => ({ branchId: first.id, ...x })) : [{ branchId: first.id, stock: dto.stock }]));
      return tx.product.findUniqueOrThrow({ where: { id: p.id }, select: PRODUCT_SELECT });
    });
  }

  /** Cambia el stock de las sucursales que se envían y recalcula los totales del producto. */
  private async setBranchStock(tx: Tx, a: Pick<Access, 'storeId' | 'branchIds'>, productId: string, rows: { branchId: string; label?: string; stock: number }[]) {
    const open = new Set((await tx.storeBranch.findMany({ where: { storeId: a.storeId, archivedAt: null }, select: { id: true } })).map((b) => b.id));
    if (rows.some((r) => !open.has(r.branchId))) throw new BadRequestException('Esa sucursal no es de esta tienda');
    if (rows.some((r) => !inScope(a, r.branchId))) throw new ForbiddenException('Solo puedes cambiar el stock de tus sucursales');
    const labels = (await tx.productVariant.findMany({ where: { productId }, select: { label: true } })).map((v) => v.label);
    const valid = labels.length ? labels : [''];
    await tx.branchStock.deleteMany({ where: { productId, label: { notIn: valid } } }); // combinaciones que ya no existen
    for (const r of rows) {
      const label = r.label ?? '';
      if (!valid.includes(label)) throw new BadRequestException(`Esa combinación no existe: ${label || 'elige talla o color'}`);
      await tx.branchStock.upsert({
        where: { productId_branchId_label: { productId, branchId: r.branchId, label } },
        create: { productId, branchId: r.branchId, label, stock: r.stock }, update: { stock: r.stock },
      });
    }
    await syncTotals(tx, productId);
  }

  // variantGroups reemplaza todas las combinaciones (el stock que se envía es el disponible ahora); [] las quita.
  async updateProduct(userId: string, store: string | undefined, id: string, dto: UpdateProductDto) {
    const a = await this.access.require(userId, store, 'PRODUCTS');
    const { storeId } = a;
    const { imagePublicIds, photos, variantGroups, variants, branchStock, ...data } = dto;
    // Un encargado de sucursal no toca el catálogo de la empresa: solo el stock de lo suyo.
    if (a.branchIds?.length && Object.entries(dto).some(([k, x]) => k !== 'branchStock' && x !== undefined)) throw new ForbiddenException(SCOPED_PRODUCTS);
    const current = await this.prisma.product.findFirst({ where: { id, storeId }, select: { images: true } });
    if (!current) throw new NotFoundException('Producto no encontrado');
    const images = await this.photos(userId, photos ?? imagePublicIds, current.images);
    const v = variantGroups && buildVariants(variantGroups, variants);
    return this.prisma.$transaction(async (tx) => {
      if (variantGroups) await tx.productVariant.deleteMany({ where: { productId: id } });
      const p = await tx.product.update({
        where: { id },
        data: {
          ...data, ...(dto.options && { options: cleanOptions(dto.options) }), ...(images && { images }),
          ...(variantGroups && (v
            ? { stock: v.stock, options: v.variants.map((x) => x.label), variantGroups: v.groups, variants: { create: v.variants } }
            : { variantGroups: Prisma.DbNull })),
        },
        select: PRODUCT_SELECT,
      });
      // Con sucursales manda el stock de cada una: un total enviado suelto (apps anteriores) no lo pisa.
      if (!(await tx.storeBranch.count({ where: { storeId, archivedAt: null } }))) return p;
      await this.setBranchStock(tx, a, id, branchStock ?? []);
      return tx.product.findUniqueOrThrow({ where: { id }, select: PRODUCT_SELECT });
    });
  }

  // Lo ve todo el equipo (quien hace el LIVE elige de aquí qué mostrar).
  async myProducts(userId: string, store?: string) {
    const a = await this.access.access(userId, store);
    if (!a) throw new BadRequestException({ code: 'NO_STORE', message: 'Primero abre tu tienda' });
    const { storeId } = a;
    return this.prisma.product.findMany({ where: { storeId, status: { not: ProductStatus.ARCHIVED } }, orderBy: { createdAt: 'desc' }, select: PRODUCT_SELECT });
  }

  async product(id: string) {
    const p = await this.prisma.product.findFirst({
      where: { id, status: ProductStatus.ACTIVE, store: { status: StoreStatus.ACTIVE } },
      select: { ...PRODUCT_SELECT, store: { select: { ...STORE_PUBLIC, ...BRANCH_PUBLIC } } },
    });
    if (!p) throw new NotFoundException('Producto no disponible');
    const rating = (await this.productRatings([id])).get(id) ?? null;
    return { ...p, rating, store: { ...withoutPay(p.store), branches: publicBranches(p.store) } };
  }

  // ---------- Separados ----------

  // Aparta una unidad: el stock baja en la misma transacción (nunca se vende de más).
  // Si el LIVE tiene una oferta activa de ese producto, el precio con descuento queda fijado en el separado.
  async hold(userId: string, dto: HoldDto) {
    return this.prisma.$transaction(async (tx) => {
      const p = await tx.product.findFirst({
        where: { id: dto.productId, status: ProductStatus.ACTIVE, store: { status: StoreStatus.ACTIVE } },
        select: { id: true, price: true, storeId: true, options: true, store: { select: BRANCH_PUBLIC }, _count: { select: { variants: true } } },
      });
      if (!p) throw new NotFoundException('Producto no disponible');
      if (await this.access.isTeam(userId, p.storeId)) throw new BadRequestException({ code: 'OWN_PRODUCT', message: 'Este producto es de tu tienda, por eso no puedes separarlo. Para probar la compra, entra con otra cuenta' });
      if (p.options.length && !p.options.includes(dto.option ?? '')) throw new BadRequestException({ code: 'OPTION_REQUIRED', message: 'Elige una opción' });
      const active = await tx.hold.count({ where: { userId, status: HoldStatus.ACTIVE } });
      if (active >= MAX_ACTIVE_HOLDS) throw new ConflictException({ code: 'HOLD_LIMIT', message: `Puedes tener hasta ${MAX_ACTIVE_HOLDS} separados a la vez. Paga o quita alguno` });

      const live = dto.liveSessionId
        ? await tx.liveSession.findFirst({ where: { id: dto.liveSessionId, status: LiveStatus.LIVE }, select: { id: true, hostId: true, settings: true, storeId: true, sellers: { where: { removedAt: null }, select: { storeId: true, branchId: true } } } })
        : null;
      const spot = live && liveSpot(live, p.storeId, p.store?.branches ?? []);
      const branch = await this.takeBranch(tx, p, dto, spot?.branches);

      // Con variantes baja primero la combinación elegida, y luego el total del producto (siempre se mueven juntos).
      if (p._count.variants) {
        const v = await tx.productVariant.updateMany({ where: { productId: p.id, label: dto.option, stock: { gt: 0 } }, data: { stock: { decrement: 1 } } });
        if (!v.count) throw new ConflictException({ code: 'SOLD_OUT', message: `Se agotó ${dto.option}` });
      }
      const { count } = await tx.product.updateMany({ where: { id: p.id, stock: { gt: 0 } }, data: { stock: { decrement: 1 } } });
      if (!count) throw new ConflictException({ code: 'SOLD_OUT', message: 'Se agotó' });

      let unitPrice = new Prisma.Decimal(p.price);
      let offerId: string | null = null;
      let liveSessionId: string | null = null;
      let minutes = HOLD_MINUTES;
      const sale = salePercent(branch);
      if (sale) unitPrice = discounted(p.price, sale);
      // Producto que se anuncia en ese LIVE (la tienda no vende ahí): el separado queda ligado al LIVE para contarlo.
      if (live && !spot && (await tx.adOffer.count({ where: { creatorId: live.hostId, status: AdOfferStatus.ACCEPTED, campaign: { storeId: p.storeId, productId: p.id } } }))) liveSessionId = live.id;
      if (live && spot) {
        liveSessionId = live.id;
        minutes = holdMinutesOf(live.settings);
        const offer = await tx.liveOffer.findFirst({ where: { liveSessionId: live.id, productId: p.id, endsAt: { gt: new Date() }, unitsLeft: { gt: 0 } }, select: { id: true, percent: true } });
        // La unidad de la oferta se descuenta de forma atómica: si otra persona ganó la última, se separa a precio normal.
        // Si el descuento de la sucursal ya es igual o mejor, la oferta no se gasta.
        if (offer && offer.percent > sale && (await tx.liveOffer.updateMany({ where: { id: offer.id, unitsLeft: { gt: 0 } }, data: { unitsLeft: { decrement: 1 } } })).count) {
          unitPrice = discounted(p.price, offer.percent);
          offerId = offer.id;
        }
      }
      return tx.hold.create({
        data: { userId, productId: p.id, storeId: p.storeId, branchId: branch?.id ?? null, option: dto.option || null, unitPrice, offerId, liveSessionId, expiresAt: new Date(Date.now() + minutes * 60_000) },
        select: { id: true, unitPrice: true, expiresAt: true, offerId: true },
      });
    });
  }

  /**
   * De qué sucursal sale la unidad: la elegida o la primera que tenga. null = empresa sin sucursales.
   * El descuento de stock va condicionado (stock > 0): dos personas no se llevan la misma unidad.
   */
  private async takeBranch(
    tx: Tx, p: { id: string; store?: BranchStore | null; _count: { variants: number } }, dto: { branchId?: string; option?: string }, only?: BranchStore['branches'],
  ) {
    const open = p.store?.branches ?? [];
    if (!open.length) return null;
    const asked = (only ?? open).filter((b) => !dto.branchId || b.id === dto.branchId);
    if (!asked.length) throw new NotFoundException('Esa sucursal no está disponible');
    const ready = asked.filter((b) => payMethods(payTo(p.store!, b)).length);
    if (!ready.length) throw new BadRequestException({ code: 'BRANCH_NO_PAYMENT', message: 'Esta sucursal aún no configuró cómo cobrar' });
    const label = p._count.variants ? dto.option ?? '' : '';
    for (const b of ready) {
      const { count } = await tx.branchStock.updateMany({ where: { productId: p.id, branchId: b.id, label, stock: { gt: 0 } }, data: { stock: { decrement: 1 } } });
      if (count) return b;
    }
    throw new ConflictException({ code: 'SOLD_OUT', message: label ? `Se agotó ${label}` : 'Se agotó' });
  }

  // Separados agrupados por quien cobra (tienda o sucursal), con el cupón que se aplicaría y el total. Lo que ve la pantalla "Separados".
  async myHolds(userId: string) {
    const now = new Date();
    const holds = await this.prisma.hold.findMany({
      where: { userId, status: HoldStatus.ACTIVE, expiresAt: { gt: now } },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true, option: true, unitPrice: true, offerId: true, expiresAt: true,
        product: { select: { id: true, title: true, images: true, currency: true, price: true } },
        store: { select: { id: true, name: true, slug: true, whatsappNumber: true, ownerId: true, branchPayments: true, ...PAY_SELECT, ...DELIVERY } },
        branch: { select: BRANCH_SELECT },
      },
    });
    const coupons = await this.prisma.coupon.findMany({ where: { userId, usedAt: null, expiresAt: { gt: now } }, orderBy: { percent: 'desc' }, select: { id: true, storeId: true, percent: true, expiresAt: true } });
    const groups = new Map<string, typeof holds>();
    for (const h of holds) {
      const k = h.branch?.id ?? h.store.id;
      groups.set(k, [...(groups.get(k) ?? []), h]);
    }
    return [...groups.values()].map((hs) => {
      const { store: s, branch } = hs[0];
      const pay = payTo(s, branch);
      const coupon = coupons.find((c) => c.storeId === s.id) ?? null;
      const lines = hs.map(({ store: _s, branch: _b, ...h }) => ({ ...h, store: { id: s.id, name: s.name } }));
      return {
        // store.* ya trae el cobro y las entregas de la sucursal: las apps anteriores leen de ahí.
        store: { id: s.id, name: s.name, slug: s.slug, ownerId: s.ownerId, yapeNumber: pay.yapeNumber, plinNumber: pay.plinNumber, ...deliveryOf(s, branch) },
        branch: branch && { id: branch.id, name: branch.name },
        methods: payMethods(pay),
        hasCode: !!(branch?.couponCode && branch.couponAmount),
        holds: lines, coupon, currency: hs[0].product.currency, ...orderTotals(hs, coupon?.percent),
      };
    });
  }

  async cancelHold(userId: string, id: string) {
    const h = await this.prisma.hold.findFirst({ where: { id, userId, status: HoldStatus.ACTIVE }, select: { id: true, productId: true, option: true } });
    if (!h) throw new NotFoundException('Separado no encontrado');
    await this.prisma.$transaction((tx) => this.releaseHold(tx, id, HoldStatus.CANCELLED));
    return { ok: true, productId: h.productId, option: h.option };
  }

  // «Comenta y es tuyo»: separa con UNA sola consulta (descuenta talla, producto y oferta, y crea el separado).
  // Así el producto queda bloqueado milisegundos y no ~1 s, y 20 «lo quiero» a la vez no hacen fila.
  // Las validaciones (dueña, tope, talla) las hace quien llama antes, con lecturas que no bloquean.
  // null = no quedaba. ponytail: si una talla tuviera stock y el producto no (no deberían separarse), esa talla
  // perdería una unidad; Product.stock es la suma de sus tallas, así que no pasa mientras se muevan juntos.
  async holdNow(a: {
    userId: string; liveId: string; productId: string; storeId: string; option: string | null; hasVariants: boolean;
    price: Prisma.Decimal; offer: { id: string; percent: number } | null; minutes: number; branchId?: string | null; sale?: number;
  }) {
    const id = `h${randomBytes(12).toString('hex')}`;
    const branchId = a.branchId ?? null;
    const basePrice = a.sale ? discounted(a.price, a.sale) : a.price;
    const offer = a.offer && a.offer.percent > (a.sale ?? 0) ? a.offer : null; // no se gasta una oferta que no mejora el precio
    const offerPrice = offer ? discounted(a.price, offer.percent) : basePrice;
    const rows = await this.prisma.$queryRaw<
      { id: string; unitPrice: Prisma.Decimal; expiresAt: Date; offerId: string | null; stock: number; offerUnitsLeft: number | null }[]
    >`
      WITH b AS (
        UPDATE branch_stock SET stock = stock - 1
        WHERE "productId" = ${a.productId} AND "branchId" = ${branchId} AND label = ${a.hasVariants ? a.option : ''} AND stock > 0
        RETURNING 1
      ), v AS (
        UPDATE product_variants SET stock = stock - 1
        WHERE ${a.hasVariants} AND "productId" = ${a.productId} AND label = ${a.option} AND stock > 0 AND (${branchId}::text IS NULL OR EXISTS (SELECT 1 FROM b))
        RETURNING 1
      ), p AS (
        UPDATE products SET stock = stock - 1
        WHERE id = ${a.productId} AND stock > 0 AND (NOT ${a.hasVariants} OR EXISTS (SELECT 1 FROM v)) AND (${branchId}::text IS NULL OR EXISTS (SELECT 1 FROM b))
        RETURNING stock
      ), o AS (
        UPDATE live_offers SET "unitsLeft" = "unitsLeft" - 1
        WHERE id = ${offer?.id ?? null} AND "unitsLeft" > 0 AND "endsAt" > (now() AT TIME ZONE 'UTC') AND EXISTS (SELECT 1 FROM p)
        RETURNING id, "unitsLeft"
      ), ins AS (
        INSERT INTO holds (id, "userId", "productId", "storeId", "branchId", option, "unitPrice", "liveSessionId", "offerId", "expiresAt", "createdAt")
        SELECT ${id}, ${a.userId}, ${a.productId}, ${a.storeId}, ${branchId}, ${a.option},
          CASE WHEN EXISTS (SELECT 1 FROM o) THEN ${offerPrice.toString()}::numeric ELSE ${basePrice.toString()}::numeric END,
          ${a.liveId}, (SELECT id FROM o), (now() AT TIME ZONE 'UTC') + make_interval(mins => ${a.minutes}::int), now() AT TIME ZONE 'UTC'
        FROM p
        RETURNING id, "unitPrice", "expiresAt", "offerId"
      )
      SELECT ins.*, (SELECT stock FROM p) AS stock, (SELECT "unitsLeft" FROM o) AS "offerUnitsLeft" FROM ins`;
    const r = rows[0];
    if (!r) return null;
    return { hold: { id: r.id, unitPrice: r.unitPrice, expiresAt: r.expiresAt, offerId: r.offerId }, stock: r.stock, offerUnitsLeft: r.offerUnitsLeft };
  }

  // Devuelve la unidad al stock (y a la oferta si quedaba vigente). Condicionado al estado: nunca se devuelve dos veces.
  private async releaseHold(tx: Tx, id: string, to: HoldStatus) {
    const { count } = await tx.hold.updateMany({ where: { id, status: HoldStatus.ACTIVE }, data: { status: to } });
    if (!count) return;
    const h = await tx.hold.findUniqueOrThrow({ where: { id }, select: { productId: true, offerId: true, option: true, branchId: true, store: { select: { branches: { ...OPEN_BRANCHES, select: { id: true } } } } } });
    await this.restock(tx, h.productId, h.option, 1, h.store?.branches ?? [], h.branchId);
    if (h.offerId) await tx.liveOffer.updateMany({ where: { id: h.offerId, endsAt: { gt: new Date() } }, data: { unitsLeft: { increment: 1 } } });
  }

  // ---------- Pedidos ----------

  // Convierte los separados de una tienda en un pedido. El pago se hace fuera de Ventigo (Yape/Plin de la tienda)
  // y la tienda lo confirma al ver el comprobante. La misma clave de idempotencia devuelve el mismo pedido.
  async checkout(userId: string, dto: CheckoutDto) {
    const existing = await this.prisma.order.findUnique({ where: { buyerId_idempotencyKey: { buyerId: userId, idempotencyKey: dto.idempotencyKey } }, select: ORDER_SELECT });
    if (existing) return orderView(existing);
    const store = await this.prisma.store.findFirst({
      where: { id: dto.storeId, status: StoreStatus.ACTIVE },
      select: { id: true, branchPayments: true, whatsappNumber: true, ...PAY_SELECT, ...DELIVERY },
    });
    if (!store) throw new NotFoundException('Tienda no disponible');
    const now = new Date();
    const mine = { userId, storeId: store.id, status: HoldStatus.ACTIVE, expiresAt: { gt: now } };
    const oldest = dto.branchId ? null : await this.prisma.hold.findFirst({ where: mine, orderBy: { createdAt: 'asc' }, select: { branchId: true } });
    const branchId = dto.branchId ?? oldest?.branchId ?? null;
    const branch = branchId ? await this.prisma.storeBranch.findFirst({ where: { id: branchId, storeId: store.id }, select: BRANCH_SELECT }) : null;
    if (branchId && !branch) throw new NotFoundException('Sucursal no disponible');
    const fee = deliveryCharge(deliveryOf(store, branch), dto.delivery?.method);
    if (!payMethods(payTo(store, branch)).includes(dto.method)) {
      throw new BadRequestException({ code: 'METHOD_UNAVAILABLE', message: 'Esta tienda no recibe pagos por ese medio' });
    }
    const address = dto.delivery?.address && dto.delivery.method !== 'PICKUP' ? await shippingAddress(dto.delivery.method, dto.delivery.address) : undefined;
    const order = await this.prisma.$transaction(async (tx) => {
      const holds = await tx.hold.findMany({
        where: { ...mine, branchId },
        select: { id: true, productId: true, option: true, unitPrice: true, offerId: true, liveSessionId: true, product: { select: { title: true, currency: true } } },
      });
      if (!holds.length) throw new BadRequestException({ code: 'NO_HOLDS', message: 'Tus separados de esta tienda vencieron' });
      const claimed = await tx.hold.updateMany({ where: { id: { in: holds.map((h) => h.id) }, status: HoldStatus.ACTIVE }, data: { status: HoldStatus.ORDERED } });
      if (claimed.count !== holds.length) throw new ConflictException({ code: 'HOLDS_CHANGED', message: 'Tus separados cambiaron. Intenta de nuevo' });
      // El código que escribió reemplaza al cupón de la trivia (no se suman): así el de la trivia le queda para otra compra.
      const code = dto.couponCode?.trim();
      const coupon = code ? null : await tx.coupon.findFirst({ where: { userId, storeId: store.id, usedAt: null, expiresAt: { gt: now } }, orderBy: { percent: 'desc' }, select: { id: true, percent: true } });
      const t = orderTotals(holds, coupon?.percent);
      if (code) {
        t.discount = branchCode(branch, code, t.subtotal);
        t.total = t.subtotal.sub(t.discount);
      }
      const o = await tx.order.create({
        data: {
          buyerId: userId, storeId: store.id, branchId, paymentMethod: dto.method, currency: holds[0].product.currency,
          subtotal: t.subtotal, discount: t.discount, total: t.total.add(fee), buyerNote: dto.note, idempotencyKey: dto.idempotencyKey,
          deliveryMethod: dto.delivery?.method, shippingFee: fee,
          shippingAddress: address,
          liveSessionId: holds.find((h) => h.liveSessionId)?.liveSessionId, reservationExpiresAt: new Date(now.getTime() + PAY_MINUTES * 60_000),
          items: { create: holds.map((h) => ({ productId: h.productId, titleSnapshot: h.product.title, option: h.option, unitPrice: h.unitPrice, quantity: 1, lineTotal: h.unitPrice })) },
        },
        select: { id: true },
      });
      await tx.hold.updateMany({ where: { id: { in: holds.map((h) => h.id) } }, data: { orderId: o.id } });
      if (coupon) await tx.coupon.update({ where: { id: coupon.id }, data: { usedAt: now, orderId: o.id } });
      return o;
    }).catch(async (e) => {
      // Doble toque simultáneo: el otro pedido ya se llevó los separados (o la clave). Se devuelve ese mismo pedido.
      const dup = (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') || (e instanceof ConflictException) || (e instanceof BadRequestException);
      const same = dup && (await this.prisma.order.findUnique({ where: { buyerId_idempotencyKey: { buyerId: userId, idempotencyKey: dto.idempotencyKey } }, select: { id: true } }));
      if (same) return same;
      throw e;
    }).then((o) => this.prisma.order.findUniqueOrThrow({ where: { id: o.id }, select: ORDER_SELECT })).then(orderView);
    await this.notifyStore(store.id, branchId, { orderId: order.id, status: order.status });
    return order;
  }

  // Comprobante del Yape/Plin. "En revisión" no es "pagado": lo confirma la tienda.
  async submitReceipt(userId: string, orderId: string, dto: ReceiptDto) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, buyerId: userId }, select: { id: true, status: true, total: true, currency: true, paymentMethod: true, storeId: true, branchId: true } });
    if (!order) throw new NotFoundException('Pedido no encontrado');
    if (order.status !== OrderStatus.PENDING_PAYMENT) throw new ConflictException({ code: 'ORDER_NOT_PAYABLE', message: 'Este pedido ya no espera pago' });
    const file = await this.cloudinary.verifyUpload(userId, 'receipt', dto.receiptPublicId);
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.order.updateMany({ where: { id: orderId, status: OrderStatus.PENDING_PAYMENT }, data: { status: OrderStatus.PAYMENT_UNDER_REVIEW } });
      if (!count) throw new ConflictException({ code: 'ORDER_NOT_PAYABLE', message: 'Este pedido ya no espera pago' });
      await tx.paymentAttempt.create({
        data: {
          orderId, method: order.paymentMethod, amount: order.total, currency: order.currency, status: PaymentAttemptStatus.UNDER_REVIEW,
          evidenceUrl: this.cloudinary.imageUrl(file, 'c_limit,w_1200'), externalReference: dto.operationCode ? `${orderId}:${dto.operationCode}` : null,
          idempotencyKey: `receipt:${file.public_id}`,
        },
      });
    });
    await this.notifyStore(order.storeId, order.branchId, { orderId, status: OrderStatus.PAYMENT_UNDER_REVIEW });
    return this.order(userId, orderId);
  }

  async myOrders(userId: string) {
    return (await this.prisma.order.findMany({ where: { buyerId: userId }, orderBy: { createdAt: 'desc' }, take: 50, select: ORDER_SELECT })).map(orderView);
  }

  async storeOrders(userId: string, store: string | undefined, status?: OrderStatus) {
    const { storeId, branchIds } = await this.access.require(userId, store, 'ORDERS', { active: false });
    const where = { storeId, ...(branchIds?.length && { branchId: { in: branchIds } }), ...(status && { status }) };
    return (await this.prisma.order.findMany({ where, orderBy: { createdAt: 'desc' }, take: 100, select: ORDER_SELECT })).map(orderView);
  }

  async order(userId: string, id: string) {
    const o = await this.prisma.order.findUnique({ where: { id }, select: ORDER_SELECT });
    if (!o || (o.buyer.id !== userId && !(await this.canOrders(userId, o.store.id, o.branch?.id ?? null)))) throw new NotFoundException('Pedido no encontrado');
    return orderView(o);
  }

  // La dueña o un administrador con permiso de pedidos (en esa sucursal).
  private async canOrders(userId: string, storeId: string, branchId: string | null) {
    return this.access.require(userId, storeId, 'ORDERS', { active: false }).then((a) => inScope(a, branchId), () => false);
  }

  /** Pedido de una tienda que esta persona atiende; si no puede, «no encontrado» (no se revela que existe). */
  private async storeOrder(userId: string, orderId: string) {
    const o = await this.prisma.order.findUnique({ where: { id: orderId }, select: { id: true, buyerId: true, status: true, storeId: true, branchId: true } });
    if (!o || !(await this.canOrders(userId, o.storeId, o.branchId))) throw new NotFoundException('Pedido no encontrado');
    return o;
  }

  // La tienda revisa el comprobante: confirma (pagado) o rechaza (el comprador puede subir otro).
  async reviewPayment(userId: string, orderId: string, approve: boolean, reason?: string) {
    const o = await this.storeOrder(userId, orderId);
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.order.updateMany({
        where: { id: orderId, status: OrderStatus.PAYMENT_UNDER_REVIEW },
        data: approve ? { status: OrderStatus.PAID } : { status: OrderStatus.PENDING_PAYMENT, reservationExpiresAt: new Date(Date.now() + PAY_MINUTES * 60_000), warnedAt: null },
      });
      if (!count) throw new ConflictException('Este pedido no tiene un comprobante por revisar');
      await tx.paymentAttempt.updateMany({
        where: { orderId, status: PaymentAttemptStatus.UNDER_REVIEW },
        data: { status: approve ? PaymentAttemptStatus.CONFIRMED : PaymentAttemptStatus.REJECTED, reviewedById: userId, reviewedAt: new Date() },
      });
      await tx.auditLog.create({ data: { actorId: userId, action: approve ? 'order.payment.confirm' : 'order.payment.reject', entityType: 'order', entityId: orderId, reason } });
    });
    await this.notify(o.buyerId, { orderId, status: approve ? OrderStatus.PAID : OrderStatus.PENDING_PAYMENT, ...(reason && { reason }) });
    return this.order(userId, orderId);
  }

  // La tienda avanza el pedido pagado: preparando → enviado / listo para recoger → entregado.
  async setStatus(userId: string, orderId: string, dto: OrderStatusDto) {
    const o = await this.storeOrder(userId, orderId);
    if (!canAdvance(o.status, dto.status)) throw new ConflictException('El pedido debe estar pagado y solo avanza hacia adelante');
    const { count } = await this.prisma.order.updateMany({
      where: { id: orderId, status: o.status },
      data: { status: dto.status, ...(dto.trackingCode?.trim() && { trackingCode: dto.trackingCode.trim() }) },
    });
    if (!count) throw new ConflictException('El pedido cambió, vuelve a cargarlo');
    await this.notify(o.buyerId, { orderId, status: dto.status });
    return this.order(userId, orderId);
  }

  fulfill(userId: string, orderId: string) {
    return this.setStatus(userId, orderId, { status: OrderStatus.FULFILLED });
  }

  // Cancela antes del pago (comprador o tienda): el stock vuelve y el cupón queda libre si sigue vigente.
  async cancel(userId: string, orderId: string) {
    const o = await this.prisma.order.findUnique({ where: { id: orderId }, select: { buyerId: true, storeId: true, branchId: true } });
    if (!o || (o.buyerId !== userId && !(await this.canOrders(userId, o.storeId, o.branchId)))) throw new NotFoundException('Pedido no encontrado');
    const done = await this.prisma.$transaction((tx) => this.cancelOrderTx(tx, orderId, OrderStatus.PENDING_PAYMENT));
    if (!done) throw new ConflictException('Solo se cancelan pedidos que aún no se pagaron');
    return this.order(userId, orderId);
  }

  private async cancelOrderTx(tx: Tx, id: string, from: OrderStatus) {
    const { count } = await tx.order.updateMany({ where: { id, status: from }, data: { status: OrderStatus.CANCELLED } });
    if (!count) return false;
    const o = await tx.order.findUniqueOrThrow({
      where: { id },
      select: { branchId: true, store: { select: { branches: { ...OPEN_BRANCHES, select: { id: true } } } }, items: { select: { productId: true, quantity: true, option: true } } },
    });
    for (const i of o.items) await this.restock(tx, i.productId, i.option, i.quantity, o.store.branches, o.branchId);
    await tx.coupon.updateMany({ where: { orderId: id }, data: { usedAt: null, orderId: null } });
    return true;
  }

  // Devuelve unidades a su variante y al total. Si esa combinación ya no existe (la tienda rehízo sus variantes), no se repone.
  // Con sucursales vuelve a la suya; si ya cerró (o el separado es de antes), a la más antigua.
  private async restock(tx: Tx, productId: string, option: string | null, qty: number, open: { id: string }[], branchId: string | null) {
    const label = option && (await tx.productVariant.count({ where: { productId } })) ? option : '';
    if (label && !(await tx.productVariant.count({ where: { productId, label } }))) return;
    const to = (open.find((b) => b.id === branchId) ?? open[0])?.id;
    if (to) {
      await tx.branchStock.upsert({
        where: { productId_branchId_label: { productId, branchId: to, label } },
        create: { productId, branchId: to, label, stock: qty }, update: { stock: { increment: qty } },
      });
    }
    if (label) await tx.productVariant.updateMany({ where: { productId, label }, data: { stock: { increment: qty } } });
    await tx.product.update({ where: { id: productId }, data: { stock: { increment: qty } } });
  }

  private async notifyStore(storeId: string, branchId: string | null, payload: Prisma.InputJsonObject) {
    for (const id of await this.access.orderPeople(storeId, branchId)) await this.notify(id, payload);
  }

  private notify(userId: string, payload: Prisma.InputJsonObject) {
    return this.prisma.notification.create({ data: { userId, type: NotificationType.ORDER_UPDATED, payload } }).catch((e) => this.log.warn(e));
  }
}

const SCOPED_PRODUCTS = 'Llevas solo algunas sucursales: puedes cambiar su stock, no el catálogo de la empresa';

/** Quita de una tienda pública los números de cobro y las sucursales completas (van aparte, con publicBranches). */
function withoutPay<T extends BranchStore>(s: T) {
  const { branches: _b, branchPayments: _bp, yapeNumber: _1, yapeName: _2, plinNumber: _3, plinName: _4, bankName: _5, bankAccount: _6, bankHolder: _7, ...rest } = s;
  return rest;
}

type LiveShops = { storeId: string | null; sellers?: { storeId: string; branchId: string | null }[] };
/**
 * ¿Esta tienda vende en este LIVE, y con qué sucursales? null = no vende. Un LIVE sin lista de vendedores es de su
 * tienda; un vendedor sin sucursal vende con todas las de su empresa.
 */
export function liveSpot<B extends { id: string }>(live: LiveShops, storeId: string, branches: B[]): { branches: B[] } | null {
  const rows = live.sellers?.length ? live.sellers : live.storeId ? [{ storeId: live.storeId, branchId: null }] : [];
  const here = rows.filter((r) => r.storeId === storeId);
  if (!here.length) return null;
  return { branches: here.some((r) => !r.branchId) ? branches : branches.filter((b) => here.some((r) => r.branchId === b.id)) };
}

export const slugify = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'tienda';

const cleanOptions = (o?: string[]) => [...new Set((o ?? []).map((x) => x.trim()).filter(Boolean))];
