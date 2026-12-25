import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PaymentMethod, Prisma, StoreStatus, VerificationStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateBranchDto, PaymentsDto, UpdateBranchDto } from './dto';
import { Access, StoreAccessService, can, inScope } from './store-access';
export { inScope } from './store-access';

type Tx = Prisma.TransactionClient;
const D = Prisma.Decimal;
export const MAX_BRANCHES = 20;

// ---------- Cobro, entrega y descuentos (sin BD) ----------

export const PAY_SELECT = { yapeNumber: true, yapeName: true, plinNumber: true, plinName: true, bankName: true, bankAccount: true, bankHolder: true } as const;
export const DELIVERY = { pickupAddress: true, deliveryFee: true, deliveryArea: true, shippingFee: true } as const;
/** Lo que hace falta de una sucursal para vender: cobro, entrega y descuentos. */
export const BRANCH_SELECT = {
  id: true, name: true, ...PAY_SELECT, ...DELIVERY, whatsappNumber: true, hours: true, discountPercent: true, discountDays: true, couponCode: true, couponAmount: true, couponMin: true,
} satisfies Prisma.StoreBranchSelect;
/** Sucursales abiertas, la más antigua primero (la primera es la que responde cuando nadie eligió una). */
export const OPEN_BRANCHES = { where: { archivedAt: null }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } satisfies Pick<Prisma.Store$branchesArgs, 'where' | 'orderBy'>;

export type PayInfo = { [K in keyof typeof PAY_SELECT]: string | null };
const PAY_KEYS = Object.keys(PAY_SELECT) as (keyof PayInfo)[];
const pays = (x: PayInfo) => Object.fromEntries(PAY_KEYS.map((k) => [k, x[k] ?? null])) as PayInfo;

/** A dónde se paga: la sucursal si la empresa eligió cobro por sucursal; si no, la empresa. */
export const payTo = (store: PayInfo & { branchPayments: boolean }, branch: PayInfo | null | undefined): PayInfo => pays(branch && store.branchPayments ? branch : store);

export const payMethods = (p: PayInfo): PaymentMethod[] => [
  ...(p.yapeNumber ? [PaymentMethod.YAPE] : []),
  ...(p.plinNumber ? [PaymentMethod.PLIN] : []),
  ...(p.bankName && p.bankAccount ? [PaymentMethod.TRANSFER] : []),
];

type Dec = Prisma.Decimal | null;
export type DeliveryInfo = { pickupAddress: string | null; deliveryFee: Dec; deliveryArea: string | null; shippingFee: Dec; whatsappNumber: string | null };
/** Entregas de la sucursal. Si no configuró ninguna, valen las de la empresa. */
export function deliveryOf(store: DeliveryInfo, branch: DeliveryInfo | null | undefined): DeliveryInfo {
  const own = branch && (branch.pickupAddress != null || branch.deliveryFee != null || branch.shippingFee != null);
  const { pickupAddress, deliveryFee, deliveryArea, shippingFee } = own ? branch : store;
  return { pickupAddress, deliveryFee, deliveryArea, shippingFee, whatsappNumber: branch?.whatsappNumber ?? store.whatsappNumber };
}

/** Descuento de la sucursal hoy (día de Lima; 0 = lunes). */
export function salePercent(b: { discountPercent: number; discountDays: number[] } | null | undefined, now = new Date()) {
  if (!b?.discountPercent) return 0;
  const day = (new Date(now.getTime() - 5 * 3600_000).getUTCDay() + 6) % 7;
  return !b.discountDays.length || b.discountDays.includes(day) ? b.discountPercent : 0;
}

/**
 * Cuánto descuenta el código que escribió quien compra. Lanza el motivo si no vale.
 * ponytail: el código no tiene tope de usos por persona; la tienda lo apaga borrándolo. Agregar tope si abusan.
 */
export function branchCode(b: { couponCode: string | null; couponAmount: Dec; couponMin: Dec } | null | undefined, code: string, subtotal: Prisma.Decimal) {
  if (!b?.couponCode || !b.couponAmount || b.couponCode.toUpperCase() !== code.trim().toUpperCase()) {
    throw new BadRequestException({ code: 'COUPON_INVALID', message: 'Ese cupón no existe en esta sucursal' });
  }
  if (b.couponMin && subtotal.lt(b.couponMin)) throw new BadRequestException({ code: 'COUPON_MIN', message: `Ese cupón vale desde S/ ${Number(b.couponMin)} de compra` });
  return D.min(b.couponAmount, subtotal);
}

// ---------- Stock ----------

/** Total de cada combinación y del producto = suma de sus sucursales. */
export async function syncTotals(tx: Tx, productId: string) {
  await tx.$executeRaw`UPDATE product_variants v SET stock = COALESCE((SELECT SUM(b.stock) FROM branch_stock b WHERE b."productId" = v."productId" AND b.label = v.label), 0)::int WHERE v."productId" = ${productId}`;
  await tx.$executeRaw`UPDATE products p SET stock = COALESCE((SELECT SUM(b.stock) FROM branch_stock b WHERE b."productId" = p.id), 0)::int WHERE p.id = ${productId}`;
}

// ---------- Sucursales ----------

const clean = <T extends object>(d: T) => ({ ...d, ...('couponCode' in d && { couponCode: (d.couponCode as string | null)?.toUpperCase() ?? null }) });
const has = (dto: object, keys: readonly string[]) => keys.some((k) => (dto as Record<string, unknown>)[k] !== undefined);
const DISCOUNT_KEYS = ['discountPercent', 'discountDays', 'couponCode', 'couponAmount', 'couponMin'];

@Injectable()
export class BranchService {
  constructor(private readonly prisma: PrismaService, private readonly access: StoreAccessService) {}

  /** Quien administra la tienda (la dueña o un administrador), con la sucursal dentro de las suyas. */
  private async admin(userId: string, storeId: string | undefined) {
    const a = await this.access.access(userId, storeId);
    if (!a) throw new BadRequestException({ code: 'NO_STORE', message: 'Primero abre tu tienda' });
    if (a.role === 'PRESENTER') throw new ForbiddenException('No puedes cambiar las sucursales de esta tienda');
    return a;
  }

  private assertPerms(a: Access, dto: object) {
    if (has(dto, PAY_KEYS) && !can(a, 'PAYMENTS')) throw new ForbiddenException('No tienes permiso para configurar los cobros');
    if (has(dto, DISCOUNT_KEYS) && !can(a, 'DISCOUNTS')) throw new ForbiddenException('No tienes permiso para cambiar descuentos');
  }

  /** Lo que ve «Mi empresa»: el cobro general y las sucursales que esta persona lleva. */
  async list(userId: string, storeId?: string) {
    const a = await this.admin(userId, storeId);
    const s = await this.prisma.store.findUniqueOrThrow({ where: { id: a.storeId }, select: { branchPayments: true, ...PAY_SELECT, branches: { ...OPEN_BRANCHES, select: BRANCH_SELECT } } });
    const { branches, branchPayments, ...own } = s;
    const money = can(a, 'PAYMENTS');
    return {
      branchPayments,
      payments: money && !a.branchIds.length ? own : null, // los números de la empresa solo los ve quien los configura
      canCreate: a.role === 'OWNER',
      branches: branches.filter((b) => inScope(a, b.id)).map((b) => ({ ...b, ready: payMethods(payTo(s, b)).length > 0 })),
    };
  }

  /** Un solo cobro o uno por sucursal, y a dónde paga la gente a la empresa. Yape, Plin y transferencia. */
  async savePayments(userId: string, storeId: string | undefined, dto: PaymentsDto) {
    const a = await this.access.require(userId, storeId, 'PAYMENTS', { active: false });
    if (a.branchIds.length) throw new ForbiddenException('Solo llevas algunas sucursales: cambia el cobro de cada una');
    await this.prisma.store.update({ where: { id: a.storeId }, data: dto });
    return this.list(userId, a.storeId);
  }

  /** La primera sucursal se queda con todo el stock que ya tenía la tienda. */
  async create(userId: string, storeId: string | undefined, dto: CreateBranchDto) {
    const a = await this.admin(userId, storeId);
    if (a.role !== 'OWNER') throw new ForbiddenException('Solo la dueña abre sucursales');
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM stores WHERE id = ${a.storeId} FOR UPDATE`; // dos toques a la vez no crean dos «primeras»
      const count = await tx.storeBranch.count({ where: { storeId: a.storeId, archivedAt: null } });
      if (count >= MAX_BRANCHES) throw new BadRequestException(`Puedes tener hasta ${MAX_BRANCHES} sucursales`);
      const b = await tx.storeBranch.create({ data: { ...clean(dto), storeId: a.storeId }, select: BRANCH_SELECT });
      if (!count) {
        // ponytail: quien separe en el mismo instante en que nace la primera sucursal puede dejar su total con una unidad de
        // diferencia hasta que se vuelva a guardar el stock. Pasa una sola vez por tienda.
        await tx.$queryRaw`SELECT id FROM products WHERE "storeId" = ${a.storeId} ORDER BY id FOR UPDATE`;
        await tx.$executeRaw`
          INSERT INTO branch_stock ("branchId", "productId", label, stock)
          SELECT ${b.id}, v."productId", v.label, v.stock FROM product_variants v JOIN products p ON p.id = v."productId" WHERE p."storeId" = ${a.storeId}
          UNION ALL
          SELECT ${b.id}, p.id, '', p.stock FROM products p WHERE p."storeId" = ${a.storeId} AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v."productId" = p.id)`;
      }
      return b;
    });
  }

  private async own(userId: string, storeId: string | undefined, id: string) {
    const a = await this.admin(userId, storeId);
    const b = inScope(a, id) && (await this.prisma.storeBranch.findFirst({ where: { id, storeId: a.storeId, archivedAt: null }, select: { id: true } }));
    if (!b) throw new NotFoundException('Sucursal no encontrada');
    return a;
  }

  async update(userId: string, storeId: string | undefined, id: string, dto: UpdateBranchDto) {
    this.assertPerms(await this.own(userId, storeId, id), dto);
    return this.prisma.storeBranch.update({ where: { id }, data: clean(dto), select: BRANCH_SELECT });
  }

  /** Cerrar una sucursal: su stock pasa a la más antigua que quede. Sin ninguna, la empresa vuelve a ser una tienda simple. */
  async archive(userId: string, storeId: string | undefined, id: string) {
    const a = await this.own(userId, storeId, id);
    if (a.role !== 'OWNER') throw new ForbiddenException('Solo la dueña cierra sucursales');
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM stores WHERE id = ${a.storeId} FOR UPDATE`;
      await tx.storeBranch.update({ where: { id }, data: { archivedAt: new Date() } });
      const to = await tx.storeBranch.findFirst({ ...OPEN_BRANCHES, where: { storeId: a.storeId, archivedAt: null }, select: { id: true } });
      if (to) {
        await tx.$executeRaw`
          WITH gone AS (DELETE FROM branch_stock WHERE "branchId" = ${id} RETURNING "productId", label, stock)
          INSERT INTO branch_stock ("branchId", "productId", label, stock) SELECT ${to.id}, "productId", label, stock FROM gone
          ON CONFLICT ("productId", "branchId", label) DO UPDATE SET stock = branch_stock.stock + EXCLUDED.stock`;
      } else {
        await tx.branchStock.deleteMany({ where: { branchId: id } });
        await tx.store.update({ where: { id: a.storeId }, data: { branchPayments: false } });
      }
      await tx.liveSeller.updateMany({ where: { branchId: id, removedAt: null }, data: { removedAt: new Date() } });
    });
    return this.list(userId, a.storeId);
  }

  /** «¿Quién vende en este LIVE?»: las tiendas y sucursales con las que esta persona puede transmitir, y qué le falta a cada una. */
  async sellers(userId: string) {
    const ids = await this.access.sellableStoreIds(userId);
    const stores = await this.prisma.store.findMany({
      where: { id: { in: ids } }, orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, logoUrl: true, ownerId: true, status: true, verificationStatus: true, branchPayments: true, ...PAY_SELECT, branches: { ...OPEN_BRANCHES, select: BRANCH_SELECT } },
    });
    const out = await Promise.all(
      stores.map(async (s) => {
        const a = await this.access.access(userId, s.id);
        if (!a) return [];
        const base = { storeId: s.id, storeName: s.name, logoUrl: s.logoUrl, own: s.ownerId === userId, yapa: can(a, 'YAPA') };
        const approved = s.status === StoreStatus.ACTIVE && s.verificationStatus === VerificationStatus.APPROVED;
        const why = (ok: boolean) => (!approved ? 'Aún no está aprobada para vender en vivo' : ok ? null : 'Falta configurar su cobro');
        if (!s.branches.length) return [{ ...base, branchId: null, branchName: null, missing: why(true) }];
        return s.branches.filter((b) => inScope(a, b.id)).map((b) => ({ ...base, branchId: b.id as string | null, branchName: b.name as string | null, missing: why(payMethods(payTo(s, b)).length > 0) }));
      }),
    );
    return out.flat();
  }
}
