import { BadRequestException } from '@nestjs/common';
import { DeliveryMethod, Prisma } from '@prisma/client';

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


type DeliveryOptions = { pickupAddress: string | null; deliveryFee: Prisma.Decimal.Value | null; shippingFee: Prisma.Decimal.Value | null };

// Costo de entrega que se suma al pedido. Si la tienda no configuró entregas, se coordina por WhatsApp (costo 0).
export function deliveryCharge(store: DeliveryOptions, method?: DeliveryMethod) {
  const offers = store.pickupAddress != null || store.deliveryFee != null || store.shippingFee != null;
  if (!method) {
    if (offers) throw new BadRequestException({ code: 'DELIVERY_REQUIRED', message: 'Elige cómo recibir tu pedido' });
    return new D(0);
  }
  const fee = method === DeliveryMethod.PICKUP ? (store.pickupAddress != null ? 0 : null) : method === DeliveryMethod.DELIVERY ? store.deliveryFee : store.shippingFee;
  if (fee == null) throw new BadRequestException({ code: 'DELIVERY_UNAVAILABLE', message: 'La tienda no ofrece esa forma de entrega' });
  return new D(fee);
}

// Avance del pedido una vez pagado. Solo hacia adelante (se puede saltar pasos).
export const FULFILLMENT_FLOW = ['PAID', 'PROCESSING', 'SHIPPED', 'FULFILLED'] as const;
export const canAdvance = (from: string, to: string) => {
  const a = FULFILLMENT_FLOW.indexOf(from as never), b = FULFILLMENT_FLOW.indexOf(to as never);
  return a >= 0 && b > a;
};
