import { DeliveryMethod, OrderStatus } from '@prisma/client';
import { CommerceService } from './commerce.service';
import { canAdvance, deliveryCharge } from './pricing';

const access = { isTeam: async (u: string) => u === 'seller', orderPeople: async () => ['seller'], require: async () => ({ storeId: 's1' }), access: async () => ({ storeId: 's1', ownerId: 'u1', role: 'OWNER', perms: [], maxOfferPercent: 100, maxPrizePercent: 100 }) } as any;

describe('deliveryCharge', () => {
  const store = { pickupAddress: 'Av. Larco 123, Miraflores', deliveryFee: '10', shippingFee: null };

  it('charges the store fee for the chosen option and nothing for pickup', () => {
    expect(deliveryCharge(store, DeliveryMethod.DELIVERY).toString()).toBe('10');
    expect(deliveryCharge(store, DeliveryMethod.PICKUP).toString()).toBe('0');
  });

  it('rejects options the store does not offer and requires a choice when it offers any', () => {
    expect(() => deliveryCharge(store, DeliveryMethod.SHIPPING)).toThrow('no ofrece');
    expect(() => deliveryCharge(store)).toThrow('Elige cómo recibir');
  });

  it('stores without delivery settings keep the WhatsApp flow at no cost', () => {
    expect(deliveryCharge({ pickupAddress: null, deliveryFee: null, shippingFee: null }).toString()).toBe('0');
  });
});

describe('canAdvance', () => {
  it('only moves paid orders forward, allowing skipped steps', () => {
    expect(canAdvance('PAID', 'PROCESSING')).toBe(true);
    expect(canAdvance('PAID', 'FULFILLED')).toBe(true);
    expect(canAdvance('SHIPPED', 'PROCESSING')).toBe(false);
    expect(canAdvance('FULFILLED', 'FULFILLED')).toBe(false);
    expect(canAdvance('PAYMENT_UNDER_REVIEW', 'SHIPPED')).toBe(false);
  });
});

describe('CommerceService.review', () => {
  function setup(found: boolean) {
    const created: any[] = [];
    const prisma: any = {
      orderItem: { findFirst: async (a: any) => (found && a.where.order.status === OrderStatus.FULFILLED ? { id: 'i1', productId: 'p1', order: { storeId: 's1' } } : null) },
      review: { create: async (a: any) => (created.push(a.data), a.data) },
    };
    return { created, svc: new CommerceService(prisma, {} as any, access) };
  }

  it('lets the buyer of a delivered order review the product', async () => {
    const { svc, created } = setup(true);
    await svc.review('ana', { orderItemId: 'i1', rating: 5, comment: '  Llegó rápido  ' });
    expect(created[0]).toEqual({ orderItemId: 'i1', productId: 'p1', storeId: 's1', buyerId: 'ana', rating: 5, comment: 'Llegó rápido' });
  });

  it('refuses items from orders that are not delivered or not theirs', async () => {
    await expect(setup(false).svc.review('ana', { orderItemId: 'i1', rating: 4 })).rejects.toMatchObject({ status: 404 });
  });
});
