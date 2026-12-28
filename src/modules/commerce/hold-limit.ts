import { HoldStatus, OrderStatus, Prisma } from '@prisma/client';
import { MAX_ACTIVE_HOLDS } from './pricing';

export const MAX_ORDERS_UNDER_REVIEW = 5; // comprobantes que las tiendas aún no confirman

/**
 * Stock que una persona puede tener apartado sin pagar: separados + unidades en pedidos que esperan pago.
 * Sin contar los pedidos, separar y pasar a pedido permitía acaparar sin límite.
 */
export async function holdLimitReached(db: Prisma.TransactionClient, userId: string) {
  const [holds, unpaid, reviewing] = await Promise.all([
    db.hold.count({ where: { userId, status: HoldStatus.ACTIVE } }),
    db.orderItem.count({ where: { order: { buyerId: userId, status: OrderStatus.PENDING_PAYMENT } } }),
    db.order.count({ where: { buyerId: userId, status: OrderStatus.PAYMENT_UNDER_REVIEW } }),
  ]);
  return holds + unpaid >= MAX_ACTIVE_HOLDS || reviewing >= MAX_ORDERS_UNDER_REVIEW;
}
