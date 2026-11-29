import { Prisma } from '@prisma/client';

const D = Prisma.Decimal;

export const HOLD_MINUTES = 30; // "Separar" aparta la prenda 30 min
export const PAY_MINUTES = 60; // tiempo para subir el comprobante una vez creado el pedido
export const MAX_ACTIVE_HOLDS = 10; // evita que una sola persona acapare el stock de un LIVE

// Precio con descuento redondeado al céntimo. Siempre se calcula en el servidor.
export const discounted = (price: Prisma.Decimal.Value, percent: number) =>
  new D(price).mul(100 - percent).div(100).toDecimalPlaces(2, D.ROUND_HALF_UP);

// Total de un pedido. El cupón no se suma a una oferta relámpago: aplica solo a lo que se separó a precio normal.
export function orderTotals(lines: { unitPrice: Prisma.Decimal.Value; offerId?: string | null }[], couponPercent = 0) {
  const subtotal = lines.reduce((s, l) => s.add(l.unitPrice), new D(0));
  const couponBase = lines.filter((l) => !l.offerId).reduce((s, l) => s.add(l.unitPrice), new D(0));
  const discount = couponPercent ? couponBase.mul(couponPercent).div(100).toDecimalPlaces(2, D.ROUND_HALF_UP) : new D(0);
  return { subtotal, discount, total: subtotal.sub(discount) };
}

