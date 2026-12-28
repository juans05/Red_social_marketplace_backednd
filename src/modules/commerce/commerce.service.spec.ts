import { HoldStatus, LiveStatus, Prisma } from '@prisma/client';
import { levelOf } from '../communities/communities.service';
import { CommerceService } from './commerce.service';
import { buildVariants, discounted, orderTotals } from './pricing';

const access = { isTeam: async (u: string) => u === 'seller', orderPeople: async () => ['seller'], require: async () => ({ storeId: 's1' }), access: async () => ({ storeId: 's1', ownerId: 'u1', role: 'OWNER', perms: [], maxOfferPercent: 100, maxPrizePercent: 100 }) } as any;

describe('pricing', () => {
  it('rounds discounts to the cent and only applies the coupon to items not already on a flash offer', () => {
    expect(discounted('89.90', 20).toString()).toBe('71.92');
    expect(discounted('10.05', 15).toString()).toBe('8.54'); // 8.5425
    const t = orderTotals([{ unitPrice: '100.00' }, { unitPrice: '71.92', offerId: 'o1' }], 15);
    expect([t.subtotal.toString(), t.discount.toString(), t.total.toString()]).toEqual(['171.92', '15', '156.92']);
    expect(orderTotals([{ unitPrice: '50' }]).discount.toString()).toBe('0');
  });

  it('builds every color/size combination with its own stock and the total', () => {
    const v = buildVariants([{ name: 'Color', values: ['Rojo', ' Azul ', 'Rojo'] }, { name: 'Talla', values: ['S', 'M'] }], [{ label: 'Rojo / M', stock: 3 }, { label: 'Azul / S', stock: 2 }]);
    expect(v!.variants).toEqual([
      { label: 'Rojo / S', stock: 0 }, { label: 'Rojo / M', stock: 3 }, { label: 'Azul / S', stock: 2 }, { label: 'Azul / M', stock: 0 },
    ]);
    expect(v!.stock).toBe(5);
    expect(buildVariants([])).toBeNull();
    expect(buildVariants([{ name: 'Talla', values: [' '] }])).toBeNull();
    const many = Array.from({ length: 11 }, (_, i) => `v${i}`);
    expect(() => buildVariants([{ name: 'A', values: many }, { name: 'B', values: many }])).toThrow('Hasta 100');
  });

  it('maps community points to levels', () => {
    expect([0, 4, 5, 19, 20, 33015].map(levelOf)).toEqual([1, 1, 2, 2, 3, 9]);
  });
});

describe('CommerceService.hold', () => {
  function setup({ stock = 1, options = [] as string[], variants = {} as Record<string, number>, offer = null as null | { id: string; percent: number; unitsLeft: number } } = {}) {
    const created: any[] = [];
    const nVariants = Object.keys(variants).length;
    let unitsLeft = offer?.unitsLeft ?? 0;
    const tx = {
      product: {
        findFirst: async () => ({ id: 'p1', price: new Prisma.Decimal('100.00'), storeId: 's1', options, store: { ownerId: 'seller' }, _count: { variants: nVariants } }),
        updateMany: async () => (stock > 0 ? (stock--, { count: 1 }) : { count: 0 }),
      },
      productVariant: {
        updateMany: async ({ where }: any) => ((variants[where.label] ?? 0) > 0 ? (variants[where.label]--, { count: 1 }) : { count: 0 }),
      },
      hold: { count: async () => 0, create: async ({ data }: any) => (created.push(data), data) },
      orderItem: { count: async () => 0 },
      order: { count: async () => 0 },
      liveSession: { findFirst: async (a: any) => (a.where.status === LiveStatus.LIVE ? { id: 'l1', storeId: 's1' } : null) },
      liveOffer: {
        findFirst: async () => offer,
        updateMany: async () => (unitsLeft > 0 ? (unitsLeft--, { count: 1 }) : { count: 0 }),
      },
    };
    const prisma = { $transaction: (fn: any) => fn(tx) };
    return { created, svc: new CommerceService(prisma as any, {} as any, access) };
  }

  it('decrements stock and refuses when sold out', async () => {
    const { svc, created } = setup({ stock: 1 });
    await svc.hold('buyer', { productId: 'p1' });
    expect(created[0]).toMatchObject({ userId: 'buyer', storeId: 's1', offerId: null });
    expect(created[0].unitPrice.toString()).toBe('100');
    await expect(svc.hold('buyer', { productId: 'p1' })).rejects.toMatchObject({ response: { code: 'SOLD_OUT' } });
  });

  it('requires a size when the product has sizes', async () => {
    const { svc } = setup({ options: ['S', 'M'] });
    await expect(svc.hold('buyer', { productId: 'p1' })).rejects.toMatchObject({ response: { code: 'OPTION_REQUIRED' } });
    await expect(svc.hold('buyer', { productId: 'p1', option: 'M' })).resolves.toMatchObject({ option: 'M' });
  });

  it('locks the flash-offer price while offer units last, then falls back to the normal price', async () => {
    const { svc, created } = setup({ stock: 5, offer: { id: 'o1', percent: 30, unitsLeft: 1 } });
    await svc.hold('a', { productId: 'p1', liveSessionId: 'l1' });
    await svc.hold('b', { productId: 'p1', liveSessionId: 'l1' });
    expect(created.map((h) => [h.unitPrice.toString(), h.offerId])).toEqual([['70', 'o1'], ['100', null]]);
  });

  it('with variants, a sold-out combination is refused even if others have stock', async () => {
    const { svc } = setup({ stock: 3, options: ['Rojo / M', 'Azul / M'], variants: { 'Rojo / M': 1, 'Azul / M': 2 } });
    await expect(svc.hold('a', { productId: 'p1', option: 'Rojo / M' })).resolves.toMatchObject({ option: 'Rojo / M' });
    await expect(svc.hold('b', { productId: 'p1', option: 'Rojo / M' })).rejects.toMatchObject({ response: { code: 'SOLD_OUT' } });
    await expect(svc.hold('b', { productId: 'p1', option: 'Azul / M' })).resolves.toMatchObject({ option: 'Azul / M' });
  });

  it('never lets sellers hold their own products', async () => {
    const { svc } = setup();
    await expect(svc.hold('seller', { productId: 'p1' })).rejects.toMatchObject({ response: { code: 'OWN_PRODUCT' } });
  });
});

describe('CommerceService.sweep', () => {
  it('returns stock once per expired hold even if two sweeps race', async () => {
    let status: HoldStatus = HoldStatus.ACTIVE;
    const increments: any[] = [];
    const tx = {
      hold: {
        updateMany: async () => (status === HoldStatus.ACTIVE ? ((status = HoldStatus.EXPIRED), { count: 1 }) : { count: 0 }),
        findUniqueOrThrow: async () => ({ productId: 'p1', offerId: null, option: null }),
      },
      product: { update: async (a: any) => increments.push(a) },
    };
    const prisma = {
      hold: { findMany: async () => [{ id: 'h1' }], updateMany: async () => ({ count: 0 }) }, // sin nada por vencer
      order: { findMany: async () => [] },
      $transaction: (fn: any) => fn(tx),
    };
    const svc = new CommerceService(prisma as any, {} as any, access);
    await Promise.all([svc.sweep(), svc.sweep()]);
    expect(increments).toHaveLength(1);
  });
});

describe('CommerceService.adminStores', () => {
  it('joins each store with its owner\'s LIVE minutes (0 when the owner has none)', async () => {
    const prisma = {
      store: {
        findMany: async () => [
          { id: 's1', owner: { id: 'u1' }, selfieDocId: 'kyc/selfie', businessPhotoIds: ['kyc/local'] },
          { id: 's2', owner: { id: 'u2' }, selfieDocId: null, businessPhotoIds: [] },
        ],
      },
      creditLedger: { groupBy: async () => [{ userId: 'u1', _sum: { secondsDelta: 7200 } }] },
    };
    const cloudinary = { privateImageUrl: (id: string) => `signed:${id}` };
    const svc = new CommerceService(prisma as any, cloudinary as any, access);
    const r = await svc.adminStores();
    expect(r.map((s) => [s.id, s.balanceSeconds])).toEqual([['s1', 7200], ['s2', 0]]);
    expect(r[0]).toMatchObject({ documents: { selfie: true, businessPhotos: 1 } });
    expect(r[1]).toMatchObject({ documents: { selfie: false, businessPhotos: 0 } });
    expect(JSON.stringify(r)).not.toContain('kyc/'); // ni ids ni enlaces: las imágenes se piden aparte
    expect(r[0]).not.toHaveProperty('selfieDocId');
  });

  it('cannot approve a store that has not sent its documents', async () => {
    const tx = { store: { findUniqueOrThrow: async () => ({ verificationStatus: 'PENDING', selfieDocId: null, businessPhotoIds: [] }) } };
    const svc = new CommerceService({ $transaction: (f: any) => f(tx) } as any, {} as any, access);
    await expect(svc.setVerification('admin', 's1', 'APPROVED' as any, 'ok', '1.1.1.1')).rejects.toMatchObject({ response: { code: 'STORE_DOCUMENTS_MISSING' } });
  });
});
