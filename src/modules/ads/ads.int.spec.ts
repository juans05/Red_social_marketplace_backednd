// Publicidad contra un Postgres de verdad (desechable; NUNCA la BD de producción).
//   TEST_DATABASE_URL=postgresql://postgres:test@localhost:55432/lq npx jest ads.int
import { LiveMode, LiveStatus, PrismaClient } from '@prisma/client';
import { StoreAccessService } from '../commerce/store-access';
import { PayoutsService } from '../payouts/payouts.service';
import { AdsService, NewCampaign } from './ads.service';

const url = process.env.TEST_DATABASE_URL;
const run = url ? describe : describe.skip;
jest.setTimeout(120_000);

run('Publicidad', () => {
  let prisma: PrismaClient, ads: AdsService, payouts: PayoutsService;
  const tag = Date.now().toString(36);
  let n = 0;
  const user = () => prisma.user.create({ data: { email: `${tag}-a${++n}@t.invalid`, passwordHash: 'x', status: 'ACTIVE', username: `${tag}_a${n}`, displayName: `A${n}` } });
  const brand = async () => {
    const owner = await user();
    const store = await prisma.store.create({ data: { ownerId: owner.id, name: 'Marca', slug: `${tag}-s${n}` } });
    return { owner, store };
  };
  const fund = async (b: Awaited<ReturnType<typeof brand>>, amount: number) => {
    const d = await ads.deposit(b.owner.id, b.store.id, amount, 'r');
    await ads.reviewDeposit(b.owner.id, d.id, true, undefined, '::1');
  };
  const campaign = (creatorIds: string[], over: Partial<NewCampaign> = {}): NewCampaign =>
    ({ kind: 'LIVE', productName: 'Zapatillas', say: 'Son muy cómodas', sendsProduct: true, photoIds: ['p'], liveHours: 1, price: 110, creatorIds, ...over });
  const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();

  // 100 cuentas verificadas, una repetida, una sin verificar y una pestaña anónima: cuentan 100.
  const sockets: { data: { user: { id: string } | null } }[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const cloudinary = { verifyUpload: async () => ({ public_id: 'x', version: 1 }), imageUrl: () => 'https://img.invalid/x' };
    ads = new AdsService(prisma as never, new StoreAccessService(prisma as never), cloudinary as never, { get: () => null } as never, { server: { in: () => ({ fetchSockets: async () => sockets }) } } as never);
    payouts = new PayoutsService(prisma as never, {} as never, {} as never);
    for (let i = 0; i < 100; i++) sockets.push({ data: { user: { id: (await prisma.user.update({ where: { id: (await user()).id }, data: { emailVerifiedAt: new Date() } })).id } } });
    sockets.push(sockets[0], { data: { user: { id: (await user()).id } } }, { data: { user: null } });
  });
  afterAll(() => prisma.$disconnect());

  it('contraoferta, depósito, LIVE, aprobación y pago una sola vez', async () => {
    const b = await brand(), creator = await user();
    await expect(ads.create(b.owner.id, b.store.id, campaign([creator.id]))).rejects.toMatchObject({ response: { code: 'AD_NO_FUNDS', missing: 110 } });
    await fund(b, 110);
    await ads.create(b.owner.id, b.store.id, campaign([creator.id]));
    const [offer] = await ads.mine(creator.id);
    await expect(ads.answer(creator.id, offer.id, { action: 'COUNTER', price: 100, liveAt: inDays(1) })).rejects.toMatchObject({ status: 400 });
    await ads.answer(creator.id, offer.id, { action: 'COUNTER', price: 140, liveAt: inDays(1) });
    await expect(ads.decide(b.owner.id, b.store.id, offer.id, true)).rejects.toMatchObject({ response: { missing: 30 } });
    await fund(b, 30);
    await ads.decide(b.owner.id, b.store.id, offer.id, true);
    expect((await ads.brand(b.owner.id, b.store.id)).available).toBe(0);

    await expect(ads.deliver(creator.id, offer.id)).rejects.toMatchObject({ status: 400 }); // sin LIVE no hay entrega
    await prisma.adOffer.update({ where: { id: offer.id }, data: { liveAt: new Date(Date.now() - 3_600_000) } });
    await prisma.liveSession.create({ data: { hostId: creator.id, mode: LiveMode.SOCIAL, title: 'Ad', status: LiveStatus.ENDED, startedAt: new Date(Date.now() - 3_600_000), endedAt: new Date() } });
    await ads.deliver(creator.id, offer.id);
    await ads.review(b.owner.id, b.store.id, offer.id, true);
    await expect(ads.review(b.owner.id, b.store.id, offer.id, true)).rejects.toMatchObject({ status: 400 });
    expect(await payouts.points(creator.id)).toMatchObject({ total: 2520, pending: 2520, available: 0 }); // S/ 126, en espera 14 días
    expect(await ads.brand(b.owner.id, b.store.id)).toMatchObject({ deposited: 140, spent: 140, committed: 0, available: 0 });
  });

  it('un mismo LIVE no se cobra en dos campañas', async () => {
    const b = await brand(), creator = await user();
    await fund(b, 220);
    for (const d of [1, 2]) {
      await ads.create(b.owner.id, b.store.id, campaign([creator.id]));
      const offer = (await ads.mine(creator.id)).find((o) => o.status === 'PENDING')!;
      await ads.answer(creator.id, offer.id, { action: 'ACCEPT', liveAt: inDays(d) });
    }
    await prisma.adOffer.updateMany({ where: { creatorId: creator.id }, data: { liveAt: new Date(Date.now() - 3_600_000) } });
    await prisma.liveSession.create({ data: { hostId: creator.id, mode: LiveMode.SOCIAL, title: 'Ad', status: LiveStatus.ENDED, startedAt: new Date(Date.now() - 3_600_000), endedAt: new Date() } });
    const [a, z] = await ads.mine(creator.id);
    await ads.deliver(creator.id, a.id);
    await expect(ads.deliver(creator.id, z.id)).rejects.toMatchObject({ status: 400 });
  });

  it('quien lleva una sola sucursal no gasta en publicidad', async () => {
    const b = await brand(), m = await user();
    await prisma.storeMember.create({ data: { storeId: b.store.id, userId: m.id, role: 'ADMIN', permissions: ['MONEY'], branchIds: ['x'], configuredById: b.owner.id, acceptedAt: new Date() } });
    await expect(ads.brand(m.id, b.store.id)).rejects.toMatchObject({ status: 403 });
  });

  it('dos campañas a la vez no gastan el mismo saldo', async () => {
    const b = await brand(), [x, y] = [await user(), await user()];
    await fund(b, 110);
    const r = await Promise.allSettled([ads.create(b.owner.id, b.store.id, campaign([x.id])), ads.create(b.owner.id, b.store.id, campaign([y.id]))]);
    expect(r.filter((v) => v.status === 'fulfilled')).toHaveLength(1);
    expect((await ads.brand(b.owner.id, b.store.id)).available).toBe(0);
  });

  it('por interacción: cobra lo anunciado, el reclamo lo decide el administrador y lo no gastado vuelve', async () => {
    const b = await brand(), creator = await user();
    await fund(b, 240);
    await ads.create(b.owner.id, b.store.id, campaign([creator.id], { kind: 'MENTION', price: 60 }));
    const [offer] = await ads.mine(creator.id);
    await ads.answer(creator.id, offer.id, { action: 'ACCEPT', liveAt: inDays(1) });
    await expect(ads.mention(creator.id, offer.id)).rejects.toMatchObject({ status: 400 }); // sin LIVE
    await prisma.liveSession.create({ data: { hostId: creator.id, mode: LiveMode.SOCIAL, title: 'Ad', status: LiveStatus.LIVE, startedAt: new Date() } });
    expect(await ads.mention(creator.id, offer.id)).toEqual({ viewers: 100, left: 3 });
    await expect(ads.mention(creator.id, offer.id)).rejects.toMatchObject({ status: 400 }); // hay que esperar
    await prisma.adMention.updateMany({ where: { offerId: offer.id }, data: { createdAt: new Date(Date.now() - 600_000) } });
    await ads.deliver(creator.id, offer.id);
    await ads.review(b.owner.id, b.store.id, offer.id, false, 'No mencionó el producto');
    await ads.resolveDispute(b.owner.id, offer.id, true, '::1');
    expect(await payouts.points(creator.id)).toMatchObject({ total: 630 }); // S/ 35 → S/ 31,50
    expect(await ads.brand(b.owner.id, b.store.id)).toMatchObject({ spent: 35, committed: 0, available: 205 });
  });

  it('sin entregar, el dinero vuelve; la búsqueda automática no elige a la propia marca', async () => {
    const b = await brand(), creator = await user();
    await prisma.liveSession.create({ data: { hostId: creator.id, mode: LiveMode.SOCIAL, title: 'Ad', status: LiveStatus.ENDED, startedAt: new Date(), endedAt: new Date() } });
    await fund(b, 1100);
    await ads.create(b.owner.id, b.store.id, campaign([], { auto: 10, price: 100 }));
    const offers = (await ads.brand(b.owner.id, b.store.id)).campaigns[0].offers;
    expect(offers.map((o) => o.creatorId)).toContain(creator.id);
    expect(offers.map((o) => o.creatorId)).not.toContain(b.owner.id);
    const mine = offers.find((o) => o.creatorId === creator.id)!;
    await ads.answer(creator.id, mine.id, { action: 'ACCEPT', liveAt: inDays(1) });
    await prisma.adOffer.update({ where: { id: mine.id }, data: { liveAt: new Date(Date.now() - 80 * 3_600_000) } });
    await ads.mine(creator.id);
    expect((await prisma.adOffer.findUniqueOrThrow({ where: { id: mine.id } })).status).toBe('CANCELLED');
  });
});
