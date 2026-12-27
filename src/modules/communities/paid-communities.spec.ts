import { CommunityPaymentStatus, CommunityRole } from '@prisma/client';
import { CommunitiesService, PERIOD_DAYS, hasAccess } from './communities.service';

const DAY = 86_400_000;
const now = new Date('2026-12-01T12:00:00Z');

describe('hasAccess', () => {
  it('free communities, members without expiry and paid-up members get in; expired members do not', () => {
    expect(hasAccess(null, new Date(now.getTime() - DAY), now)).toBe(true); // comunidad gratis
    expect(hasAccess(20, null, now)).toBe(true); // dueño o miembro de antes del cobro
    expect(hasAccess(20, new Date(now.getTime() + DAY), now)).toBe(true);
    expect(hasAccess(20, new Date(now.getTime() - 1), now)).toBe(false);
  });
});

function setup(opts: { member?: { role?: CommunityRole; paidUntil: Date | null } | null; price?: number | null; owner?: string } = {}) {
  const writes: Record<string, any[]> = { members: [], counts: [], payments: [] };
  const db: any = {
    community: {
      findFirst: async () => ({ id: 'c1', ownerId: opts.owner ?? 'own', price: opts.price === undefined ? 20 : opts.price, yapeNumber: '999888777', plinNumber: null }),
      update: async (a: any) => writes.counts.push(a.data),
      findUnique: async () => ({ slug: 'mi-comunidad' }), // el aviso lleva a la comunidad
    },
    communityMember: {
      findUnique: async () =>
        opts.member === undefined || opts.member === null
          ? null
          : { role: opts.member.role ?? CommunityRole.MEMBER, points: 0, paidUntil: opts.member.paidUntil, community: { price: opts.price === undefined ? 20 : opts.price } },
      update: async (a: any) => writes.members.push(a.data),
      create: async (a: any) => writes.members.push(a.data),
    },
    communityPayment: {
      findFirst: async (a: any) => (a.where.community?.ownerId === 'own' ? { id: 'p1', communityId: 'c1', userId: 'ana' } : null),
      updateMany: async (a: any) => (writes.payments.push(a.data), { count: 1 }),
      update: async (a: any) => writes.payments.push(a.data),
      count: async () => 0,
    },
    notification: { create: async () => ({}) },
  };
  db.$transaction = (fn: any) => fn(db);
  return { writes, db, svc: new CommunitiesService(db, {} as any) };
}

describe('Paid communities', () => {
  it('a paid community cannot be joined for free', async () => {
    await expect(setup().svc.join('ana', 'c1')).rejects.toMatchObject({ response: { code: 'PAYMENT_REQUIRED' } });
  });

  it('an expired member is locked out of the content', async () => {
    const { svc } = setup({ member: { paidUntil: new Date(Date.now() - DAY) } });
    await expect(svc.ranking('ana', 'c1')).rejects.toMatchObject({ response: { code: 'MEMBERSHIP_EXPIRED' } });
  });

  it('activation adds 30 days from today for new members and from the expiry date when renewing early', async () => {
    const fresh = setup({ member: null });
    const end = await fresh.svc.activate(fresh.db, 'c1', 'ana', now);
    expect(end.getTime()).toBe(now.getTime() + PERIOD_DAYS * DAY);
    expect(fresh.writes.counts).toEqual([{ memberCount: { increment: 1 } }]);

    const until = new Date(now.getTime() + 5 * DAY);
    const early = setup({ member: { paidUntil: until } });
    expect((await early.svc.activate(early.db, 'c1', 'ana', now)).getTime()).toBe(until.getTime() + PERIOD_DAYS * DAY);
    expect(early.writes.counts).toEqual([]); // ya era miembro: no suma al conteo
  });

  it('only the owner reviews payments; approving grants access', async () => {
    const { svc, writes } = setup({ member: null });
    await expect(svc.reviewPayment('intruso', 'p1', true)).rejects.toMatchObject({ status: 404 });
    const r = await svc.reviewPayment('own', 'p1', true);
    expect(r.approved).toBe(true);
    expect(writes.payments[0]).toMatchObject({ status: CommunityPaymentStatus.APPROVED });
    expect(writes.members[0].paidUntil).toBeInstanceOf(Date);
  });

  it('the owner cannot pay their own community, and free communities take no payments', async () => {
    await expect(setup({ owner: 'ana' }).svc.pay('ana', 'c1', { method: 'YAPE', receiptPublicId: 'x' })).rejects.toMatchObject({ status: 400 });
    await expect(setup({ price: null }).svc.pay('ana', 'c1', { method: 'YAPE', receiptPublicId: 'x' })).rejects.toMatchObject({ status: 400 });
    await expect(setup().svc.pay('ana', 'c1', { method: 'PLIN', receiptPublicId: 'x' })).rejects.toMatchObject({ status: 400 }); // sin Plin
  });
});
