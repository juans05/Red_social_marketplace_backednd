import { Prisma } from '@prisma/client';
import { CommerceService } from './commerce.service';

const product = (id: string, extra: object = {}) => ({ id, storeId: 's1', title: id, price: new Prisma.Decimal('10'), images: [], options: [], variants: [], collection: null, ...extra });

function setup({ profile = null as unknown, featured = [] as string[], sales = 0, reviewMinutes = [] as number[], viewer = false, products = [product('p1'), product('p2')] } = {}) {
  const calls: Record<string, any[]> = { update: [], upsert: [], destroy: [] };
  const store = {
    id: 's1', name: 'Moda Lucía', slug: 'moda', description: null, logoUrl: null, coverUrl: null, themeColor: null, verificationStatus: 'APPROVED',
    whatsappNumber: '987654321', yapeNumber: '987654321', plinNumber: null, pickupAddress: null, deliveryFee: new Prisma.Decimal('8'), deliveryArea: 'Lima', shippingFee: null,
    selfieDocId: null, businessPhotoIds: [], featuredProductIds: featured, profile, createdAt: new Date('2026-12-01T12:00:00Z'), ownerId: 'u1',
    owner: { id: 'u1', username: 'lucia', displayName: 'Lucía', avatarUrl: null },
  };
  const t0 = new Date('2026-12-10T10:00:00Z').getTime();
  const prisma = {
    store: {
      findFirst: async () => store,
      findUnique: async () => store,
      findUniqueOrThrow: async () => store,
      update: async (a: any) => (calls.update.push(a.data), { ...store, ...a.data }),
    },
    product: {
      findMany: async (a: any) => (a.where.id?.in ? products.filter((p) => a.where.id.in.includes(p.id)) : products),
      groupBy: async () => [{ collection: 'Polos', _count: 2 }],
    },
    review: { aggregate: async () => ({ _avg: { rating: null }, _count: 0 }), groupBy: async () => [] },
    order: { count: async () => sales },
    paymentAttempt: { findMany: async () => reviewMinutes.map((m) => ({ createdAt: new Date(t0), reviewedAt: new Date(t0 + m * 60_000) })) },
    follow: { count: async () => 40, findUnique: async () => (viewer ? { followerId: 'v' } : null) },
    liveSession: { findFirst: async () => null },
    storeTap: {
      upsert: async (a: any) => calls.upsert.push(a),
      groupBy: async () => [{ kind: 'whatsapp', _sum: { count: 9 } }, { kind: 'faq:delivery', _sum: { count: 30 } }, { kind: 'faq:c0', _sum: { count: 12 } }],
    },
  };
  const cloudinary = {
    verifyUpload: async (_u: string, purpose: string, id: string) => ({ public_id: id, version: 7, purpose }),
    imageUrl: (r: any, t: string) => `https://res.cloudinary.com/c/image/upload/${t},f_auto,q_auto/v${r.version}/${r.public_id}`,
    destroy: async (...a: any[]) => calls.destroy.push(a),
  };
  return { calls, svc: new CommerceService(prisma as any, cloudinary as any, access) };
}

const access = { isTeam: async (u: string) => u === 'seller', orderPeople: async () => ['seller'], require: async () => ({ storeId: 's1' }), access: async () => ({ storeId: 's1', ownerId: 'u1', role: 'OWNER', perms: [], maxOfferPercent: 100, maxPrizePercent: 100 }) } as any;

describe('Tienda: apariencia', () => {
  it('rejects a featured product that is not from the store', async () => {
    const { svc } = setup();
    await expect(svc.saveAppearance('u1', undefined, { featuredProductIds: ['p1', 'ajeno'] })).rejects.toThrow('Ese producto no es de tu tienda');
  });

  it('saves the readable color, the cover url and deletes the replaced logo', async () => {
    const { svc, calls } = setup();
    (svc as any).prisma.store.findUniqueOrThrow = async () => ({ id: 's1', logoUrl: 'https://res.cloudinary.com/c/image/upload/c_fill,w_400,h_400,f_auto,q_auto/v3/liveza/dev/avatar/u1/viejo', coverUrl: null, businessPhotoIds: [] });
    await svc.saveAppearance('u1', undefined, { themeColor: '#ffd23f', coverPublicId: 'liveza/dev/cover/u1/nuevo', logoPublicId: null });
    expect(calls.update[0].themeColor).not.toBe('#FFD23F');
    expect(calls.update[0].coverUrl).toContain('c_fill,w_1200,h_675');
    expect(calls.update[0].logoUrl).toBeNull();
    expect(calls.destroy).toEqual([['image', 'liveza/dev/avatar/u1/viejo']]);
  });
});

describe('Tienda: información', () => {
  const body = { show: { badges: true, live: true, featured: true, faq: true, hours: true, followers: true, owner: false }, faqOff: [], faqs: [], tabs: { order: [], hidden: [] } };
  it('rejects a phone in the returns text and saves a valid profile', async () => {
    const { svc, calls } = setup();
    await expect(svc.saveProfile('u1', undefined, { ...body, returns: 'yapéame al 987654321' } as any)).rejects.toThrow('teléfonos');
    await svc.saveProfile('u1', undefined, { ...body, returns: 'Cambio 7 días' } as any);
    expect(calls.update[0].profile.returns).toBe('Cambio 7 días');
  });
});

describe('Tienda: lo que ve el comprador', () => {
  it('hides the owner name unless the seller turns it on, and only sends following with a session', async () => {
    const off = await setup().svc.store('moda');
    expect(off.owner).toEqual({ id: 'u1' });
    expect(off).not.toHaveProperty('following');
    const on = await setup({ profile: { show: { owner: true } }, viewer: true }).svc.store('moda', 'v');
    expect(on.owner).toMatchObject({ username: 'lucia' });
    expect(on.following).toBe(true);
  });

  it('drops featured products that are no longer active and keeps the order', async () => {
    const s = await setup({ featured: ['p2', 'borrado', 'p1'] }).svc.store('moda');
    expect(s.featured.map((p: any) => p.id)).toEqual(['p2', 'p1']);
  });

  it('shows sales from 5 and fast payments from 5 reviews with a median of 30 minutes or less', async () => {
    expect((await setup({ sales: 4 }).svc.store('moda')).badges.sales).toBeUndefined();
    const b = (await setup({ sales: 5, reviewMinutes: [5, 10, 20, 40, 90] }).svc.store('moda')).badges;
    expect(b).toMatchObject({ verified: true, sales: 5, fastPay: true, since: '2026-12' });
    expect((await setup({ reviewMinutes: [5, 10, 20, 40] }).svc.store('moda')).badges.fastPay).toBe(false);
  });

  it('leaves out what the seller turned off', async () => {
    const s = await setup({ profile: { show: { badges: false, faq: false, followers: false }, hours: { days: [0], open: '09:00', close: '18:00' } } }).svc.store('moda');
    expect(s).not.toHaveProperty('badges');
    expect(s).not.toHaveProperty('faq');
    expect(s).not.toHaveProperty('followers');
    expect(s.profile.hours).toEqual({ days: [0], open: '09:00', close: '18:00' });
    const all = await setup().svc.store('moda');
    expect(all.faq.map((f: any) => f.id)).toEqual(['delivery', 'payment']);
    expect(all.pays).toEqual(['YAPE']);
  });
});

describe('Tienda: contador', () => {
  it('adds one tap for the Lima day and sums the last 7 days for the seller', async () => {
    const { svc, calls } = setup();
    await svc.tap('moda', 'whatsapp', new Date('2026-12-12T03:00:00Z')); // 11 dic en Lima
    expect(calls.upsert[0].where.storeId_kind_day.day.toISOString()).toBe('2026-12-11T00:00:00.000Z');
    expect(calls.upsert[0].update).toEqual({ count: { increment: 1 } });
    expect(await svc.taps7d('s1')).toEqual({ whatsapp: 9, faq: 42, byKind: { whatsapp: 9, 'faq:delivery': 30, 'faq:c0': 12 } });
  });
});
