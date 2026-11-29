import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  HoldStatus, LiveStatus, NotificationType, OrderStatus, PaymentAttemptStatus, PaymentMethod, Prisma, ProductStatus, StoreStatus, UserRole, VerificationStatus,
} from '@prisma/client';
import { randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { CloudinaryService } from '../media/cloudinary.service';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { CheckoutDto, HoldDto, ProductDto, ReceiptDto, StoreDto, UpdateProductDto } from './dto';
import { HOLD_MINUTES, MAX_ACTIVE_HOLDS, PAY_MINUTES, discounted, orderTotals } from './pricing';

type Tx = Prisma.TransactionClient;


const PRODUCT_SELECT = {
  id: true, storeId: true, title: true, description: true, price: true, currency: true, stock: true, status: true, images: true, options: true,
} satisfies Prisma.ProductSelect;
const STORE_PUBLIC = {
  id: true, name: true, slug: true, description: true, logoUrl: true, verificationStatus: true, whatsappNumber: true,
  owner: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
} satisfies Prisma.StoreSelect;
const ORDER_SELECT = {
  id: true, status: true, paymentMethod: true, currency: true, subtotal: true, discount: true, total: true, buyerNote: true,
  reservationExpiresAt: true, createdAt: true, liveSessionId: true,
  items: { select: { id: true, productId: true, titleSnapshot: true, option: true, unitPrice: true, quantity: true, lineTotal: true, product: { select: { images: true } } } },
  store: { select: { id: true, name: true, slug: true, whatsappNumber: true, yapeNumber: true, plinNumber: true, ownerId: true } },
  buyer: { select: { id: true, username: true, displayName: true } },
  paymentAttempts: { select: { id: true, status: true, evidenceUrl: true, externalReference: true, createdAt: true }, orderBy: { createdAt: 'desc' } },
} satisfies Prisma.OrderSelect;

@Injectable()
export class CommerceService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(CommerceService.name);
  private timer?: NodeJS.Timeout;
  constructor(private readonly prisma: PrismaService, private readonly cloudinary: CloudinaryService) {}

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
  }

  // ---------- Tienda ----------

  myStore(userId: string) {
    return this.prisma.store.findUnique({ where: { ownerId: userId }, select: { ...STORE_PUBLIC, yapeNumber: true, plinNumber: true, status: true } });
  }

  // Abrir tienda convierte la cuenta en vendedora. La verificación (para vender en LIVE) la aprueba el equipo.
  async saveStore(user: AuthUser, dto: StoreDto) {
    if (!user.emailVerifiedAt) throw new ForbiddenException({ code: 'EMAIL_NOT_VERIFIED', message: 'Verifica tu correo para abrir tu tienda' });
    return this.prisma.$transaction(async (tx) => {
      const store = await tx.store.upsert({
        where: { ownerId: user.id },
        create: { ...dto, ownerId: user.id, slug: `${slugify(dto.name)}-${randomBytes(3).toString('hex')}` },
        update: dto,
        select: { ...STORE_PUBLIC, yapeNumber: true, plinNumber: true, status: true },
      });
      if (!user.roles.includes(UserRole.SELLER)) await tx.user.update({ where: { id: user.id }, data: { roles: { push: UserRole.SELLER } } });
      return store;
    });
  }

  async store(slugOrId: string) {
    const store = await this.prisma.store.findFirst({ where: { OR: [{ slug: slugOrId }, { id: slugOrId }], status: StoreStatus.ACTIVE }, select: STORE_PUBLIC });
    if (!store) throw new NotFoundException('Tienda no disponible');
    const products = await this.prisma.product.findMany({ where: { storeId: store.id, status: ProductStatus.ACTIVE }, orderBy: { createdAt: 'desc' }, select: PRODUCT_SELECT });
    return { ...store, products };
  }

  async setVerification(actorId: string, storeId: string, status: VerificationStatus, reason: string, ip: string) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.store.findUniqueOrThrow({ where: { id: storeId }, select: { verificationStatus: true } });
      const s = await tx.store.update({ where: { id: storeId }, data: { verificationStatus: status }, select: { id: true, verificationStatus: true, ownerId: true } });
      await tx.auditLog.create({ data: { actorId, action: 'store.verification', entityType: 'store', entityId: storeId, before, after: { verificationStatus: status }, reason, ipAddress: ip } });
      return s;
    });
  }

  // ---------- Productos ----------

  private async ownStoreId(userId: string) {
    const s = await this.prisma.store.findUnique({ where: { ownerId: userId }, select: { id: true, status: true } });
    if (!s) throw new BadRequestException({ code: 'NO_STORE', message: 'Primero abre tu tienda' });
    if (s.status !== StoreStatus.ACTIVE) throw new ForbiddenException('Tu tienda está suspendida');
    return s.id;
  }

  private async images(userId: string, ids?: string[]) {
    if (!ids) return undefined;
    const files = await Promise.all(ids.map((id) => this.cloudinary.verifyUpload(userId, 'product', id)));
    return files.map((f) => this.cloudinary.imageUrl(f, 'c_fill,w_900,h_1200'));
  }

  async createProduct(userId: string, dto: ProductDto) {
    const storeId = await this.ownStoreId(userId);
    const { imagePublicIds, ...data } = dto;
    return this.prisma.product.create({
      data: { ...data, options: cleanOptions(dto.options), storeId, images: (await this.images(userId, imagePublicIds)) ?? [], status: dto.status ?? ProductStatus.ACTIVE },
      select: PRODUCT_SELECT,
    });
  }

  async updateProduct(userId: string, id: string, dto: UpdateProductDto) {
    const storeId = await this.ownStoreId(userId);
    const { imagePublicIds, ...data } = dto;
    const images = await this.images(userId, imagePublicIds);
    const { count } = await this.prisma.product.updateMany({
      where: { id, storeId },
      data: { ...data, ...(dto.options && { options: cleanOptions(dto.options) }), ...(images && { images }) },
    });
    if (!count) throw new NotFoundException('Producto no encontrado');
    return this.prisma.product.findUniqueOrThrow({ where: { id }, select: PRODUCT_SELECT });
  }

  async myProducts(userId: string) {
    const storeId = await this.ownStoreId(userId);
    return this.prisma.product.findMany({ where: { storeId, status: { not: ProductStatus.ARCHIVED } }, orderBy: { createdAt: 'desc' }, select: PRODUCT_SELECT });
  }

  async product(id: string) {
    const p = await this.prisma.product.findFirst({
      where: { id, status: ProductStatus.ACTIVE, store: { status: StoreStatus.ACTIVE } },
      select: { ...PRODUCT_SELECT, store: { select: STORE_PUBLIC } },
    });
    if (!p) throw new NotFoundException('Producto no disponible');
    return p;
  }

  // ---------- Separados ----------

  // Aparta una unidad: el stock baja en la misma transacción (nunca se vende de más).
  // Si el LIVE tiene una oferta activa de ese producto, el precio con descuento queda fijado en el separado.
  async hold(userId: string, dto: HoldDto) {
    return this.prisma.$transaction(async (tx) => {
      const p = await tx.product.findFirst({
        where: { id: dto.productId, status: ProductStatus.ACTIVE, store: { status: StoreStatus.ACTIVE } },
        select: { id: true, price: true, storeId: true, options: true, store: { select: { ownerId: true } } },
      });
      if (!p) throw new NotFoundException('Producto no disponible');
      if (p.store.ownerId === userId) throw new BadRequestException('No puedes separar productos de tu propia tienda');
      if (p.options.length && !p.options.includes(dto.option ?? '')) throw new BadRequestException({ code: 'OPTION_REQUIRED', message: 'Elige una talla' });
      const active = await tx.hold.count({ where: { userId, status: HoldStatus.ACTIVE } });
      if (active >= MAX_ACTIVE_HOLDS) throw new ConflictException({ code: 'HOLD_LIMIT', message: `Puedes tener hasta ${MAX_ACTIVE_HOLDS} separados a la vez. Paga o quita alguno` });

      const { count } = await tx.product.updateMany({ where: { id: p.id, stock: { gt: 0 } }, data: { stock: { decrement: 1 } } });
      if (!count) throw new ConflictException({ code: 'SOLD_OUT', message: 'Se agotó' });

      let unitPrice = new Prisma.Decimal(p.price);
      let offerId: string | null = null;
      let liveSessionId: string | null = null;
      if (dto.liveSessionId) {
        const live = await tx.liveSession.findFirst({ where: { id: dto.liveSessionId, status: LiveStatus.LIVE, storeId: p.storeId }, select: { id: true } });
        liveSessionId = live?.id ?? null;
        const offer = live && await tx.liveOffer.findFirst({ where: { liveSessionId: live.id, productId: p.id, endsAt: { gt: new Date() }, unitsLeft: { gt: 0 } }, select: { id: true, percent: true } });
        // La unidad de la oferta se descuenta de forma atómica: si otra persona ganó la última, se separa a precio normal.
        if (offer && (await tx.liveOffer.updateMany({ where: { id: offer.id, unitsLeft: { gt: 0 } }, data: { unitsLeft: { decrement: 1 } } })).count) {
          unitPrice = discounted(p.price, offer.percent);
          offerId = offer.id;
        }
      }
      return tx.hold.create({
        data: { userId, productId: p.id, storeId: p.storeId, option: dto.option || null, unitPrice, offerId, liveSessionId, expiresAt: new Date(Date.now() + HOLD_MINUTES * 60_000) },
        select: { id: true, unitPrice: true, expiresAt: true, offerId: true },
      });
    });
  }

  // Separados agrupados por tienda, con el cupón que se aplicaría y el total. Lo que ve la pantalla "Separados".
  async myHolds(userId: string) {
    const now = new Date();
    const holds = await this.prisma.hold.findMany({
      where: { userId, status: HoldStatus.ACTIVE, expiresAt: { gt: now } },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true, option: true, unitPrice: true, offerId: true, expiresAt: true,
        product: { select: { id: true, title: true, images: true, currency: true, price: true } },
        store: { select: { id: true, name: true, slug: true, yapeNumber: true, plinNumber: true, whatsappNumber: true } },
      },
    });
    const coupons = await this.prisma.coupon.findMany({ where: { userId, usedAt: null, expiresAt: { gt: now } }, orderBy: { percent: 'desc' }, select: { id: true, storeId: true, percent: true, expiresAt: true } });
    const byStore = new Map<string, { store: (typeof holds)[number]['store']; holds: typeof holds }>();
    for (const h of holds) {
      if (!byStore.has(h.store.id)) byStore.set(h.store.id, { store: h.store, holds: [] });
      byStore.get(h.store.id)!.holds.push(h);
    }
    return [...byStore.values()].map(({ store, holds }) => {
      const coupon = coupons.find((c) => c.storeId === store.id) ?? null;
      return { store, holds, coupon, currency: holds[0].product.currency, ...orderTotals(holds, coupon?.percent) };
    });
  }

  async cancelHold(userId: string, id: string) {
    const h = await this.prisma.hold.findFirst({ where: { id, userId, status: HoldStatus.ACTIVE }, select: { id: true } });
    if (!h) throw new NotFoundException('Separado no encontrado');
    await this.prisma.$transaction((tx) => this.releaseHold(tx, id, HoldStatus.CANCELLED));
    return { ok: true };
  }

  // Devuelve la unidad al stock (y a la oferta si quedaba vigente). Condicionado al estado: nunca se devuelve dos veces.
  private async releaseHold(tx: Tx, id: string, to: HoldStatus) {
    const { count } = await tx.hold.updateMany({ where: { id, status: HoldStatus.ACTIVE }, data: { status: to } });
    if (!count) return;
    const h = await tx.hold.findUniqueOrThrow({ where: { id }, select: { productId: true, offerId: true } });
    await tx.product.update({ where: { id: h.productId }, data: { stock: { increment: 1 } } });
    if (h.offerId) await tx.liveOffer.updateMany({ where: { id: h.offerId, endsAt: { gt: new Date() } }, data: { unitsLeft: { increment: 1 } } });
  }

  // ---------- Pedidos ----------

  // Convierte los separados de una tienda en un pedido. El pago se hace fuera de LIVEZA (Yape/Plin de la tienda)
  // y la tienda lo confirma al ver el comprobante. La misma clave de idempotencia devuelve el mismo pedido.
  async checkout(userId: string, dto: CheckoutDto) {
    const existing = await this.prisma.order.findUnique({ where: { buyerId_idempotencyKey: { buyerId: userId, idempotencyKey: dto.idempotencyKey } }, select: ORDER_SELECT });
    if (existing) return existing;
    const store = await this.prisma.store.findFirst({ where: { id: dto.storeId, status: StoreStatus.ACTIVE }, select: { id: true, yapeNumber: true, plinNumber: true, ownerId: true } });
    if (!store) throw new NotFoundException('Tienda no disponible');
    if ((dto.method === PaymentMethod.YAPE && !store.yapeNumber) || (dto.method === PaymentMethod.PLIN && !store.plinNumber)) {
      throw new BadRequestException({ code: 'METHOD_UNAVAILABLE', message: 'Esta tienda no recibe pagos por ese medio' });
    }
    const now = new Date();
    const order = await this.prisma.$transaction(async (tx) => {
      const holds = await tx.hold.findMany({
        where: { userId, storeId: store.id, status: HoldStatus.ACTIVE, expiresAt: { gt: now } },
        select: { id: true, productId: true, option: true, unitPrice: true, offerId: true, liveSessionId: true, product: { select: { title: true, currency: true } } },
      });
      if (!holds.length) throw new BadRequestException({ code: 'NO_HOLDS', message: 'Tus separados de esta tienda vencieron' });
      const claimed = await tx.hold.updateMany({ where: { id: { in: holds.map((h) => h.id) }, status: HoldStatus.ACTIVE }, data: { status: HoldStatus.ORDERED } });
      if (claimed.count !== holds.length) throw new ConflictException({ code: 'HOLDS_CHANGED', message: 'Tus separados cambiaron. Intenta de nuevo' });
      const coupon = await tx.coupon.findFirst({ where: { userId, storeId: store.id, usedAt: null, expiresAt: { gt: now } }, orderBy: { percent: 'desc' }, select: { id: true, percent: true } });
      const t = orderTotals(holds, coupon?.percent);
      const o = await tx.order.create({
        data: {
          buyerId: userId, storeId: store.id, paymentMethod: dto.method, currency: holds[0].product.currency,
          subtotal: t.subtotal, discount: t.discount, total: t.total, buyerNote: dto.note, idempotencyKey: dto.idempotencyKey,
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
    }).then((o) => this.prisma.order.findUniqueOrThrow({ where: { id: o.id }, select: ORDER_SELECT }));
    await this.notify(store.ownerId, { orderId: order.id, status: order.status });
    return order;
  }

  // Comprobante del Yape/Plin. "En revisión" no es "pagado": lo confirma la tienda.
  async submitReceipt(userId: string, orderId: string, dto: ReceiptDto) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, buyerId: userId }, select: { id: true, status: true, total: true, currency: true, paymentMethod: true, store: { select: { ownerId: true } } } });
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
    await this.notify(order.store.ownerId, { orderId, status: OrderStatus.PAYMENT_UNDER_REVIEW });
    return this.order(userId, orderId);
  }

  myOrders(userId: string) {
    return this.prisma.order.findMany({ where: { buyerId: userId }, orderBy: { createdAt: 'desc' }, take: 50, select: ORDER_SELECT });
  }

  async storeOrders(userId: string, status?: OrderStatus) {
    const storeId = await this.ownStoreId(userId);
    return this.prisma.order.findMany({ where: { storeId, ...(status && { status }) }, orderBy: { createdAt: 'desc' }, take: 100, select: ORDER_SELECT });
  }

  async order(userId: string, id: string) {
    const o = await this.prisma.order.findFirst({ where: { id, OR: [{ buyerId: userId }, { store: { ownerId: userId } }] }, select: ORDER_SELECT });
    if (!o) throw new NotFoundException('Pedido no encontrado');
    return o;
  }

  // La tienda revisa el comprobante: confirma (pagado) o rechaza (el comprador puede subir otro).
  async reviewPayment(userId: string, orderId: string, approve: boolean, reason?: string) {
    const o = await this.prisma.order.findFirst({ where: { id: orderId, store: { ownerId: userId } }, select: { id: true, buyerId: true, status: true } });
    if (!o) throw new NotFoundException('Pedido no encontrado');
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.order.updateMany({
        where: { id: orderId, status: OrderStatus.PAYMENT_UNDER_REVIEW },
        data: approve ? { status: OrderStatus.PAID } : { status: OrderStatus.PENDING_PAYMENT, reservationExpiresAt: new Date(Date.now() + PAY_MINUTES * 60_000) },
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

  // Entregado o enviado (se coordina por WhatsApp con la tienda).
  async fulfill(userId: string, orderId: string) {
    const { count } = await this.prisma.order.updateMany({ where: { id: orderId, store: { ownerId: userId }, status: OrderStatus.PAID }, data: { status: OrderStatus.FULFILLED } });
    if (!count) throw new ConflictException('Solo se entregan pedidos pagados');
    const o = await this.order(userId, orderId);
    await this.notify(o.buyer.id, { orderId, status: OrderStatus.FULFILLED });
    return o;
  }

  // Cancela antes del pago (comprador o tienda): el stock vuelve y el cupón queda libre si sigue vigente.
  async cancel(userId: string, orderId: string) {
    const o = await this.prisma.order.findFirst({ where: { id: orderId, OR: [{ buyerId: userId }, { store: { ownerId: userId } }] }, select: { id: true } });
    if (!o) throw new NotFoundException('Pedido no encontrado');
    const done = await this.prisma.$transaction((tx) => this.cancelOrderTx(tx, orderId, OrderStatus.PENDING_PAYMENT));
    if (!done) throw new ConflictException('Solo se cancelan pedidos que aún no se pagaron');
    return this.order(userId, orderId);
  }

  private async cancelOrderTx(tx: Tx, id: string, from: OrderStatus) {
    const { count } = await tx.order.updateMany({ where: { id, status: from }, data: { status: OrderStatus.CANCELLED } });
    if (!count) return false;
    const items = await tx.orderItem.findMany({ where: { orderId: id }, select: { productId: true, quantity: true } });
    for (const i of items) await tx.product.update({ where: { id: i.productId }, data: { stock: { increment: i.quantity } } });
    await tx.coupon.updateMany({ where: { orderId: id }, data: { usedAt: null, orderId: null } });
    return true;
  }

  private notify(userId: string, payload: Prisma.InputJsonObject) {
    return this.prisma.notification.create({ data: { userId, type: NotificationType.ORDER_UPDATED, payload } }).catch((e) => this.log.warn(e));
  }
}

export const slugify = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'tienda';

const cleanOptions = (o?: string[]) => [...new Set((o ?? []).map((x) => x.trim()).filter(Boolean))];
