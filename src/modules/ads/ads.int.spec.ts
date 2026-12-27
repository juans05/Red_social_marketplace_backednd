// Publicidad contra un Postgres de verdad (desechable; NUNCA la BD de producción).
//   TEST_DATABASE_URL=postgresql://postgres:test@localhost:55432/lq npx jest ads.int
import { LiveMode, LiveStatus, PrismaClient } from '@prisma/client';
import { StoreAccessService } from '../commerce/store-access';
import { CommerceService } from '../commerce/commerce.service';
import { PayoutsService } from '../payouts/payouts.service';
import { AdsService, NewCampaign } from './ads.service';
import { countPromoView } from './promo';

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
    const product = await prisma.product.create({ data: { storeId: store.id, title: 'Zapatillas', price: 89, stock: 5, status: 'ACTIVE', images: ['https://img.invalid/p'] } });
    return { owner, store, product };
  };
  const fund = async (b: Awaited<ReturnType<typeof brand>>, amount: number) => {
    const d = await ads.deposit(b.owner.id, b.store.id, amount, 'r');
    await ads.reviewDeposit(b.owner.id, d.id, true, undefined, '::1');
  };
  const campaign = (productId: string, creatorIds: string[], over: Partial<NewCampaign> = {}): NewCampaign =>
    ({ kind: 'LIVE', productId, say: 'Son muy cómodas', sendsProduct: true, photoIds: ['p'], liveHours: 1, price: 110, creatorIds, ...over });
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
    await expect(ads.create(b.owner.id, b.store.id, campaign(b.product.id, [creator.id]))).rejects.toMatchObject({ response: { code: 'AD_NO_FUNDS', missing: 110 } });
    await fund(b, 110);
    await ads.create(b.owner.id, b.store.id, campaign(b.product.id, [creator.id]));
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
      await ads.create(b.owner.id, b.store.id, campaign(b.product.id, [creator.id]));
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
    const r = await Promise.allSettled([ads.create(b.owner.id, b.store.id, campaign(b.product.id, [x.id])), ads.create(b.owner.id, b.store.id, campaign(b.product.id, [y.id]))]);
    expect(r.filter((v) => v.status === 'fulfilled')).toHaveLength(1);
    expect((await ads.brand(b.owner.id, b.store.id)).available).toBe(0);
  });

  it('por interacción: cobra lo anunciado, el reclamo lo decide el administrador y lo no gastado vuelve', async () => {
    const b = await brand(), creator = await user();
    await fund(b, 240);
    await ads.create(b.owner.id, b.store.id, campaign(b.product.id, [creator.id], { kind: 'MENTION', price: 60 }));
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
    await ads.create(b.owner.id, b.store.id, campaign(b.product.id, [], { auto: 10, price: 100 }));
    const offers = (await ads.brand(b.owner.id, b.store.id)).campaigns[0].offers;
    expect(offers.map((o) => o.creatorId)).toContain(creator.id);
    expect(offers.map((o) => o.creatorId)).not.toContain(b.owner.id);
    const mine = offers.find((o) => o.creatorId === creator.id)!;
    await ads.answer(creator.id, mine.id, { action: 'ACCEPT', liveAt: inDays(1) });
    await prisma.adOffer.update({ where: { id: mine.id }, data: { liveAt: new Date(Date.now() - 80 * 3_600_000) } });
    await ads.mine(creator.id);
    expect((await prisma.adOffer.findUniqueOrThrow({ where: { id: mine.id } })).status).toBe('CANCELLED');
  });

  it('devolución: solo el saldo libre, y vuelve si se rechaza', async () => {
    const b = await brand();
    await fund(b, 100);
    const to = { bank: 'BCP', account: '19112345678', holder: 'Marca SAC' };
    await expect(ads.refund(b.owner.id, b.store.id, { amount: 101, ...to })).rejects.toMatchObject({ status: 400 });
    await ads.refund(b.owner.id, b.store.id, { amount: 60, ...to });
    expect(await ads.brand(b.owner.id, b.store.id)).toMatchObject({ available: 40, refunded: 60 });
    const [row] = (await ads.adminRefunds()).filter((r) => r.storeId === b.store.id);
    await ads.reviewRefund(b.owner.id, row.id, false, 'Cuenta errada', '::1');
    expect((await ads.brand(b.owner.id, b.store.id)).available).toBe(100);
  });

  const shortVideo = (ownerId: string, over = {}) => prisma.video.create({ data: { ownerId, status: 'READY', visibility: 'PRIVATE', playbackUrl: 'https://v.invalid/x', ...over } });

  it('short: la marca lo ve antes, pide un solo cambio y al aprobar se publica con etiqueta', async () => {
    const b = await brand(), creator = await user();
    await fund(b, 100);
    await ads.create(b.owner.id, b.store.id, campaign(b.product.id, [creator.id], { kind: 'SHORT', price: 100 }));
    const [offer] = await ads.mine(creator.id);
    await ads.answer(creator.id, offer.id, { action: 'ACCEPT' });
    const open = await shortVideo(creator.id, { visibility: 'PUBLIC' });
    await expect(ads.deliver(creator.id, offer.id, open.id)).rejects.toMatchObject({ status: 400 });
    const v = await shortVideo(creator.id);
    await ads.deliver(creator.id, offer.id, v.id);
    expect((await ads.brand(b.owner.id, b.store.id)).campaigns[0].offers[0].video).toMatchObject({ playbackUrl: 'https://v.invalid/x' });
    await ads.changes(b.owner.id, b.store.id, offer.id, 'Muestra la suela por favor');
    await ads.deliver(creator.id, offer.id, v.id);
    await expect(ads.changes(b.owner.id, b.store.id, offer.id, 'Otro cambio más largo')).rejects.toMatchObject({ status: 400 });
    await ads.review(b.owner.id, b.store.id, offer.id, true);
    expect(await prisma.video.findUniqueOrThrow({ where: { id: v.id } })).toMatchObject({ visibility: 'PUBLIC', adLabel: 'Publicidad · Marca' });
    expect(await payouts.points(creator.id)).toMatchObject({ total: 1800 });
  });

  it('short por vistas: paga S/ 30 cada 1.000 al cerrar los 30 días y devuelve el resto', async () => {
    const b = await brand(), creator = await user();
    await fund(b, 100);
    await ads.create(b.owner.id, b.store.id, campaign(b.product.id, [creator.id], { kind: 'SHORT', price: 100, perView: true }));
    const [offer] = await ads.mine(creator.id);
    await ads.answer(creator.id, offer.id, { action: 'ACCEPT' });
    const v = await shortVideo(creator.id);
    await ads.deliver(creator.id, offer.id, v.id);
    await ads.review(b.owner.id, b.store.id, offer.id, true);
    await ads.mine(creator.id);
    expect((await ads.mine(creator.id))[0].status).toBe('RUNNING');
    // El contador público no paga: solo vistas de cuentas verificadas, ajenas al trato y hechas mientras corre.
    await prisma.video.update({ where: { id: v.id }, data: { viewCount: 1_000_000 } });
    const day = new Date(new Date().toISOString().slice(0, 10));
    const real = sockets.slice(0, 100).map((x) => x.data.user!.id);
    await prisma.user.updateMany({ where: { id: { in: [creator.id, b.owner.id] } }, data: { emailVerifiedAt: new Date(), status: 'ACTIVE' } });
    await prisma.videoView.createMany({ data: [...real, creator.id, b.owner.id, (await user()).id].map((viewerId) => ({ videoId: v.id, viewerId, day })) });
    await prisma.videoView.create({ data: { videoId: v.id, viewerId: real[0], day: new Date(day.getTime() - 40 * 86_400_000) } });
    await prisma.adOffer.update({ where: { id: offer.id }, data: { runningSince: new Date(Date.now() - 31 * 86_400_000) } });
    await ads.mine(creator.id);
    expect(await payouts.points(creator.id)).toMatchObject({ total: 54 }); // 100 vistas = S/ 3 → S/ 2,70
    expect(await ads.brand(b.owner.id, b.store.id)).toMatchObject({ spent: 3, committed: 0, available: 97 });
  });

  it('promocionar: separa el tope, cobra una vista por persona y día, y paga la mitad a quien transmite', async () => {
    const b = await brand(), host = await user();
    await fund(b, 10);
    await ads.promote(b.owner.id, b.store.id, { productId: b.product.id, budget: 10, inShorts: false, inSearch: true, inLive: true });
    expect((await ads.brand(b.owner.id, b.store.id)).available).toBe(0);
    const promo = (await prisma.adPromo.findFirstOrThrow({ where: { storeId: b.store.id } }));
    const viewers = sockets.slice(0, 20).map((s) => s.data.user!.id);
    for (const id of [...viewers, viewers[0]]) await countPromoView(prisma as never, promo, id, { id: 'live-' + tag, hostId: host.id });
    expect((await prisma.adPromo.findUniqueOrThrow({ where: { id: promo.id } })).views).toBe(20);
    expect(await payouts.points(host.id)).toMatchObject({ total: 3 }); // 20 vistas = S/ 0,30; mitad = S/ 0,15
    await ads.stopPromo(b.owner.id, b.store.id, promo.id);
    expect(await ads.brand(b.owner.id, b.store.id)).toMatchObject({ spent: 0.3, committed: 0, available: 9.7 });
  });

  it('quien mira un LIVE contratado ve el producto; el máximo del creador se respeta', async () => {
    const b = await brand(), creator = await user();
    await fund(b, 330);
    await ads.saveSettings(creator.id, { maxActive: 1, receiving: true, autoAds: true });
    await ads.create(b.owner.id, b.store.id, campaign(b.product.id, [creator.id], { times: 2 }));
    const [x, y] = await ads.mine(creator.id);
    await ads.answer(creator.id, x.id, { action: 'ACCEPT', liveAt: inDays(1) });
    await expect(ads.answer(creator.id, y.id, { action: 'ACCEPT', liveAt: inDays(3) })).rejects.toMatchObject({ status: 400 });
    const live = await prisma.liveSession.create({ data: { hostId: creator.id, mode: LiveMode.SOCIAL, title: 'Ad', status: LiveStatus.LIVE, startedAt: new Date() } });
    expect((await ads.liveAd(live.id)).ad).toBeNull(); // la fecha acordada es mañana
    await prisma.adOffer.update({ where: { id: x.id }, data: { liveAt: new Date() } });
    expect((await ads.liveAd(live.id)).ad).toMatchObject({ productId: b.product.id, brand: 'Marca', auto: false });
    // Separar desde el anuncio queda ligado al LIVE: así cuenta para el pago por interacción.
    const buyer = await user();
    const commerce = new CommerceService(prisma as never, {} as never, new StoreAccessService(prisma as never));
    const hold = await commerce.hold(buyer.id, { productId: b.product.id, liveSessionId: live.id });
    expect(await prisma.hold.findUniqueOrThrow({ where: { id: hold.id } })).toMatchObject({ liveSessionId: live.id, storeId: b.store.id });
    await ads.saveSettings(creator.id, { maxActive: 3, receiving: false, autoAds: true });
    await expect(ads.create(b.owner.id, b.store.id, campaign(b.product.id, [creator.id]))).rejects.toMatchObject({ status: 400 });
  });

  it('anuncio solo en un LIVE: solo cobra a quien está dentro de la sala', async () => {
    const b = await brand(), host = await user();
    await fund(b, 10);
    await ads.promote(b.owner.id, b.store.id, { productId: b.product.id, budget: 10, inShorts: false, inSearch: false, inLive: true });
    const live = await prisma.liveSession.create({ data: { hostId: host.id, mode: LiveMode.SOCIAL, title: 'Ad', status: LiveStatus.LIVE, startedAt: new Date(Date.now() - 901_000) } });
    const inside = sockets[7].data.user!.id;
    const outside = (await prisma.user.update({ where: { id: (await user()).id }, data: { emailVerifiedAt: new Date(), status: 'ACTIVE' } })).id;
    for (const id of [inside, outside]) expect((await ads.liveAd(live.id, id)).ad).toMatchObject({ auto: true }); // el anuncio se ve igual
    expect(await prisma.adPromoView.count({ where: { liveId: live.id, userId: outside } })).toBe(0);
    expect(await prisma.adPromoView.count({ where: { liveId: live.id, userId: inside } })).toBe(1);
  });

  it('anuncio dicho en el LIVE: los separados de cuentas sin verificar no suman al pago', async () => {
    const b = await brand(), creator = await user();
    const live = await prisma.liveSession.create({ data: { hostId: creator.id, mode: LiveMode.SOCIAL, title: 'Ad', status: LiveStatus.ENDED } });
    const real = sockets[8].data.user!.id, fake = (await user()).id;
    for (const userId of [real, fake]) {
      await prisma.hold.create({ data: { userId, productId: b.product.id, storeId: b.store.id, liveSessionId: live.id, unitPrice: 10, expiresAt: new Date(Date.now() + 60_000) } });
    }
    const cents = await (ads as any).mentionsDue({ creatorId: creator.id, price: 100, campaign: { storeId: b.store.id }, mentions: [{ liveSessionId: live.id, viewers: 0, createdAt: new Date(Date.now() - 60_000) }] });
    expect(cents).toBe(600); // 500 base + 100 por la única persona real
  });
});
