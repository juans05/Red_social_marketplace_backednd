// Sucursales y LIVE con varias tiendas contra un Postgres de verdad (mismo arranque que comment-hold.int.spec.ts; NUNCA la BD de producción).
//   TEST_DATABASE_URL=postgresql://postgres:test@localhost:55432/lq npx jest branches.int
import { HoldStatus, LiveMode, LiveStatus, OrderStatus, PaymentMethod, PrismaClient, StoreRole, StoreStatus, VerificationStatus } from '@prisma/client';
import { LiveService } from '../live/live.service';
import { BranchService } from './branches';
import { CommerceService } from './commerce.service';
import { StoreAccessService } from './store-access';

const url = process.env.TEST_DATABASE_URL;
const run = url ? describe : describe.skip;

jest.setTimeout(60_000);
run('Sucursales', () => {
  let prisma: PrismaClient, commerce: CommerceService, branches: BranchService, access: StoreAccessService, live: LiveService;
  const tag = Date.now().toString(36);
  let n = 0;
  const user = () => prisma.user.create({ data: { email: `${tag}-b${++n}@t.invalid`, passwordHash: 'x', username: `${tag}_b${n}`, displayName: `U${n}`, emailVerifiedAt: new Date(), createdAt: new Date('2026-01-01') } });
  const shop = async (ownerId: string, name: string) =>
    prisma.store.create({ data: { ownerId, name, slug: `${tag}-${name}-${++n}`, status: StoreStatus.ACTIVE, verificationStatus: VerificationStatus.APPROVED, yapeNumber: '911111111' } });
  const key = () => `k-${tag}-${++n}-aaaaaaaaaaaaaaaa`;
  const stockOf = async (productId: string) => ({
    total: (await prisma.product.findUniqueOrThrow({ where: { id: productId } })).stock,
    variants: Object.fromEntries((await prisma.productVariant.findMany({ where: { productId } })).map((v) => [v.label, v.stock])),
    rows: Object.fromEntries((await prisma.branchStock.findMany({ where: { productId } })).map((r) => [`${r.branchId}|${r.label}`, r.stock])),
  });

  beforeAll(() => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    access = new StoreAccessService(prisma as never);
    commerce = new CommerceService(prisma as never, {} as never, access);
    branches = new BranchService(prisma as never, access);
    live = new LiveService(prisma as never, { get: () => undefined } as never, commerce, access);
    live.onModuleInit();
  });
  afterAll(async () => {
    live.onModuleDestroy();
    await prisma.$disconnect();
  });

  it('la primera sucursal se queda con el stock; separar, vencer y cerrar mantienen los totales', async () => {
    const [ana, eva] = await Promise.all([user(), user()]);
    const s = await shop(ana.id, 'ana');
    const p = await commerce.createProduct(ana.id, s.id, { title: 'Polo', price: '40', stock: 0, variantGroups: [{ name: 'Talla', values: ['S', 'M'] }], variants: [{ label: 'S', stock: 2 }, { label: 'M', stock: 1 }] });
    const plain = await commerce.createProduct(ana.id, s.id, { title: 'Gorra', price: '20', stock: 5 });
    const b1 = await branches.create(ana.id, s.id, { name: 'Miraflores' });
    expect((await stockOf(p.id)).rows).toEqual({ [`${b1.id}|S`]: 2, [`${b1.id}|M`]: 1 });
    expect((await stockOf(plain.id)).rows).toEqual({ [`${b1.id}|`]: 5 });

    const b2 = await branches.create(ana.id, s.id, { name: 'Gamarra' });
    await commerce.updateProduct(ana.id, s.id, p.id, { branchStock: [{ branchId: b2.id, label: 'M', stock: 4 }] });
    expect(await stockOf(p.id)).toMatchObject({ total: 7, variants: { S: 2, M: 5 } });

    const h = await commerce.hold(eva.id, { productId: p.id, option: 'M', branchId: b2.id });
    expect(await stockOf(p.id)).toMatchObject({ total: 6, variants: { M: 4 }, rows: { [`${b2.id}|M`]: 3 } });
    await commerce.hold(eva.id, { productId: p.id, option: 'M' }); // sin elegir: la primera que tiene
    await commerce.hold(eva.id, { productId: p.id, option: 'M' }); // Miraflores se agotó: sale de Gamarra
    expect((await stockOf(p.id)).rows).toMatchObject({ [`${b1.id}|M`]: 0, [`${b2.id}|M`]: 2 });
    await commerce.cancelHold(eva.id, h.id);
    expect((await stockOf(p.id)).rows).toMatchObject({ [`${b2.id}|M`]: 3 });
    await expect(commerce.hold(eva.id, { productId: p.id, option: 'M', branchId: b1.id })).rejects.toMatchObject({ response: { code: 'SOLD_OUT' } });

    await branches.archive(ana.id, s.id, b2.id); // su stock pasa a la que queda
    expect(await stockOf(p.id)).toMatchObject({ total: 5, rows: { [`${b1.id}|M`]: 3, [`${b1.id}|S`]: 2 } });
    for (const x of await prisma.hold.findMany({ where: { userId: eva.id, status: HoldStatus.ACTIVE } })) await commerce.cancelHold(eva.id, x.id);
    expect(await stockOf(p.id)).toMatchObject({ total: 7, rows: { [`${b1.id}|M`]: 5 } }); // lo de la sucursal cerrada también vuelve
    await branches.archive(ana.id, s.id, b1.id); // la última: vuelve a ser una tienda simple
    expect(await stockOf(p.id)).toMatchObject({ total: 7, rows: {} });
    await commerce.hold(eva.id, { productId: p.id, option: 'S' });
    expect((await stockOf(p.id)).total).toBe(6);
  });

  it('20 personas por las 3 unidades de una sucursal: 3 separados y nadie toca la otra', async () => {
    const ana = await user();
    const s = await shop(ana.id, 'cola');
    const p = await commerce.createProduct(ana.id, s.id, { title: 'Short', price: '30', stock: 3 });
    const b1 = await branches.create(ana.id, s.id, { name: 'A' });
    const b2 = await branches.create(ana.id, s.id, { name: 'B' });
    await commerce.updateProduct(ana.id, s.id, p.id, { branchStock: [{ branchId: b2.id, stock: 10 }] });
    const buyers = await Promise.all(Array.from({ length: 20 }, user));
    const r = await Promise.allSettled(buyers.map((b) => commerce.hold(b.id, { productId: p.id, branchId: b1.id })));
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(3);
    expect(await stockOf(p.id)).toMatchObject({ total: 10, rows: { [`${b1.id}|`]: 0, [`${b2.id}|`]: 10 } });
  }, 30_000);

  it('cobro por sucursal: la Bolsa se separa por quien cobra y cada pedido dice a dónde pagar', async () => {
    const [ana, eva] = await Promise.all([user(), user()]);
    const s = await shop(ana.id, 'cobro');
    const p = await commerce.createProduct(ana.id, s.id, { title: 'Casaca', price: '100', stock: 4 });
    const b1 = await branches.create(ana.id, s.id, { name: 'Uno', yapeNumber: '922222222', yapeName: 'Rosa' });
    const b2 = await branches.create(ana.id, s.id, { name: 'Dos', couponCode: 'verano', couponAmount: '10', couponMin: '80' });
    await branches.savePayments(ana.id, s.id, { branchPayments: true });
    await commerce.updateProduct(ana.id, s.id, p.id, { branchStock: [{ branchId: b2.id, stock: 4 }] });
    await expect(commerce.hold(eva.id, { productId: p.id, branchId: b2.id })).rejects.toMatchObject({ response: { code: 'BRANCH_NO_PAYMENT' } });
    await branches.update(ana.id, s.id, b2.id, { bankName: 'BCP', bankAccount: '1911234567890', bankHolder: 'Luis' });
    await commerce.hold(eva.id, { productId: p.id, branchId: b1.id });
    await commerce.hold(eva.id, { productId: p.id, branchId: b2.id });

    const bag = await commerce.myHolds(eva.id);
    expect(bag.map((g) => [g.branch?.name, g.methods, g.hasCode])).toEqual([['Uno', ['YAPE'], false], ['Dos', ['TRANSFER'], true]]);
    expect(bag[0].store.yapeNumber).toBe('922222222'); // las apps que no conocen sucursales ven el número correcto
    await expect(commerce.checkout(eva.id, { storeId: s.id, branchId: b2.id, method: PaymentMethod.YAPE, idempotencyKey: key() })).rejects.toMatchObject({ response: { code: 'METHOD_UNAVAILABLE' } });
    const o = await commerce.checkout(eva.id, { storeId: s.id, branchId: b2.id, method: PaymentMethod.TRANSFER, couponCode: 'VERANO', idempotencyKey: key() });
    expect(o).toMatchObject({ branch: { name: 'Dos' }, payTo: { bankName: 'BCP', bankAccount: '1911234567890', bankHolder: 'Luis', yapeNumber: null } });
    expect([o.subtotal, o.discount, o.total].map(Number)).toEqual([100, 10, 90]);
    expect(await prisma.hold.count({ where: { userId: eva.id, status: HoldStatus.ACTIVE } })).toBe(1); // lo de la otra sucursal sigue en la Bolsa
    await commerce.cancel(eva.id, o.id);
    expect((await stockOf(p.id)).rows).toMatchObject({ [`${b2.id}|`]: 4 });
    const old = await commerce.checkout(eva.id, { storeId: s.id, method: PaymentMethod.YAPE, idempotencyKey: key() }); // app vieja: no manda sucursal
    expect(old.branch?.name).toBe('Uno');
  });

  it('el encargado de una sucursal solo ve sus pedidos y solo cambia su stock', async () => {
    const [ana, leo, eva] = await Promise.all([user(), user(), user()]);
    const s = await shop(ana.id, 'equipo');
    const p = await commerce.createProduct(ana.id, s.id, { title: 'Bolso', price: '50', stock: 2 });
    const b1 = await branches.create(ana.id, s.id, { name: 'Uno' });
    const b2 = await branches.create(ana.id, s.id, { name: 'Dos' });
    await commerce.updateProduct(ana.id, s.id, p.id, { branchStock: [{ branchId: b2.id, stock: 2 }] });
    const m = { role: StoreRole.ADMIN, permissions: ['ORDERS', 'PRODUCTS', 'TEAM_LIVE', 'LIVE', 'PAYMENTS'], branchIds: [b2.id] };
    await expect(access.invite(ana.id, s.id, { ...m, branchIds: ['ajena'], username: leo.username })).rejects.toThrow(/sucursal/);
    await access.invite(ana.id, s.id, { ...m, username: leo.username });
    await access.accept(leo.id, s.id);

    await commerce.hold(eva.id, { productId: p.id, branchId: b1.id });
    const o1 = await commerce.checkout(eva.id, { storeId: s.id, branchId: b1.id, method: PaymentMethod.YAPE, idempotencyKey: key() });
    await commerce.hold(eva.id, { productId: p.id, branchId: b2.id });
    const o2 = await commerce.checkout(eva.id, { storeId: s.id, branchId: b2.id, method: PaymentMethod.YAPE, idempotencyKey: key() });
    expect((await commerce.storeOrders(leo.id, s.id)).map((o) => o.id)).toEqual([o2.id]);
    await expect(commerce.order(leo.id, o1.id)).rejects.toMatchObject({ status: 404 });
    await expect(commerce.cancel(leo.id, o1.id)).rejects.toMatchObject({ status: 404 });
    const told = async (id: string) => (await prisma.notification.findMany({ where: { userId: leo.id, payload: { path: ['orderId'], equals: id } } })).length;
    expect([await told(o1.id), await told(o2.id)]).toEqual([0, 1]);

    await commerce.updateProduct(leo.id, s.id, p.id, { branchStock: [{ branchId: b2.id, stock: 9 }] });
    await expect(commerce.updateProduct(leo.id, s.id, p.id, { branchStock: [{ branchId: b1.id, stock: 9 }] })).rejects.toMatchObject({ status: 403 });
    await expect(commerce.updateProduct(leo.id, s.id, p.id, { price: '1' })).rejects.toMatchObject({ status: 403 });
    await expect(branches.update(leo.id, s.id, b1.id, { name: 'X' })).rejects.toMatchObject({ status: 404 });
    await expect(branches.savePayments(leo.id, s.id, { branchPayments: true })).rejects.toMatchObject({ status: 403 });
    await expect(branches.create(leo.id, s.id, { name: 'Tres' })).rejects.toMatchObject({ status: 403 });
    // No puede darle a otra persona una sucursal que él no lleva, ni «todas».
    await expect(access.invite(leo.id, s.id, { role: StoreRole.PRESENTER, permissions: [], branchIds: [], username: eva.username })).rejects.toMatchObject({ status: 403 });
    await expect(access.invite(leo.id, s.id, { role: StoreRole.PRESENTER, permissions: [], branchIds: [b1.id], username: eva.username })).rejects.toMatchObject({ status: 403 });
    await access.invite(leo.id, s.id, { role: StoreRole.PRESENTER, permissions: [], branchIds: [b2.id], username: eva.username });
  });

  it('LIVE con dos empresas: numera sin chocar, separa de la sucursal elegida y respeta los permisos de cada tienda', async () => {
    const [ana, luz, eva] = await Promise.all([user(), user(), user()]);
    const a = await shop(ana.id, 'moda');
    const l = await shop(luz.id, 'luz');
    const pa = await commerce.createProduct(ana.id, a.id, { title: 'Vestido', price: '100', stock: 1 });
    const pl = await commerce.createProduct(luz.id, l.id, { title: 'Aretes', price: '20', stock: 3 });
    const b1 = await branches.create(ana.id, a.id, { name: 'Miraflores' });
    const b2 = await branches.create(ana.id, a.id, { name: 'Gamarra', discountPercent: 10, discountDays: [] });
    await commerce.updateProduct(ana.id, a.id, pa.id, { branchStock: [{ branchId: b2.id, stock: 2 }] });
    await access.invite(luz.id, l.id, { role: StoreRole.PRESENTER, permissions: ['SHOWCASE'], username: ana.username });
    const host = { ...ana } as never;
    await prisma.creditLedger.create({ data: { userId: ana.id, type: 'ADJUSTMENT', secondsDelta: 3600, referenceType: 'test', referenceId: 't', idempotencyKey: `t:${ana.id}` } });
    const sellers = [{ storeId: a.id, branchId: b2.id }, { storeId: l.id }];
    await expect(live.create(host, { title: 'Feria', mode: LiveMode.COMMERCE, sellers })).rejects.toBeTruthy(); // aún no aceptó la invitación
    await access.accept(ana.id, l.id);
    const { id } = await live.create(host, { title: 'Feria', mode: LiveMode.COMMERCE, sellers });
    await live.start(ana.id, id);

    const cat = await live.catalog(id);
    expect(cat.map((p) => [p.title, p.code, p.stock, p.seller?.branchName ?? p.seller?.storeName]).sort()).toEqual([['Aretes', 2, 3, 'luz'], ['Vestido', 1, 2, 'Gamarra']]);
    await live.pin(ana.id, id, pl.id);
    await expect(live.offer(ana.id, id, { productId: pl.id, percent: 20, minutes: 1, units: 1 })).rejects.toMatchObject({ status: 403 }); // Luz no le dio ofertas
    await live.offer(ana.id, id, { productId: pa.id, percent: 5, minutes: 1, units: 1 });

    const r = await live.quickHold(eva.id, id, pa.id);
    if (r.status !== 'HELD') throw new Error(r.status);
    expect(Number(r.hold.unitPrice)).toBe(90); // el descuento de la sucursal (10 %) gana a la oferta de 5 %
    expect((await prisma.liveOffer.findFirstOrThrow({ where: { liveSessionId: id } })).unitsLeft).toBe(1); // y no gasta la oferta
    expect((await prisma.hold.findUniqueOrThrow({ where: { id: r.hold.id } })).branchId).toBe(b2.id);
    expect((await live.quickHold(eva.id, id, pl.id)).status).toBe('HELD');
    const bag = await commerce.myHolds(eva.id);
    expect(bag.map((g) => [g.store.name, g.branch?.name ?? null])).toEqual([['moda', 'Gamarra'], ['luz', null]]);

    await live.setSellers(ana.id, id, [{ storeId: l.id }]);
    const d = await live.detail(eva.id, id);
    expect(d.sellers.map((x) => x.storeName)).toEqual(['luz']);
    expect(d.showcase.map((x) => [x.title, x.code])).toEqual([['Aretes', 2]]); // el número no cambia al sacar a la otra
    expect(d.offer).toBeNull();
    const other = await user();
    expect((await live.quickHold(other.id, id, pa.id)).status).toBe('NOT_FOUND');
    await expect(live.setSellers(ana.id, id, [])).rejects.toMatchObject({ status: 400 });
    await live.setSellers(ana.id, id, [{ storeId: a.id }, { storeId: l.id }]); // sin sucursal = todas las de la empresa
    expect((await live.catalog(id)).find((p) => p.id === pa.id)?.stock).toBe(2); // 1 de Miraflores + 1 de Gamarra
    expect(b1.id).toBeTruthy();

    // Luz la saca del equipo: sus productos salen del LIVE, pero el LIVE sigue.
    const m = await prisma.storeMember.findFirstOrThrow({ where: { storeId: l.id, userId: ana.id } });
    await access.remove(luz.id, l.id, m.id);
    await live.sweep();
    expect((await live.detail(eva.id, id)).sellers.map((x) => x.storeName)).toEqual(['moda']);
    expect((await prisma.liveSession.findUniqueOrThrow({ where: { id } })).status).toBe(LiveStatus.LIVE);
    await live.end(ana.id, id);
  }, 60_000);

  it('la trivia de una tienda invitada da cupón de esa tienda', async () => {
    const [ana, luz, eva] = await Promise.all([user(), user(), user()]);
    const [a, l] = [await shop(ana.id, 't1'), await shop(luz.id, 't2')];
    await access.invite(luz.id, l.id, { role: StoreRole.PRESENTER, permissions: ['TRIVIA'], maxPrizePercent: 10, username: ana.username });
    await access.accept(ana.id, l.id);
    await prisma.creditLedger.create({ data: { userId: ana.id, type: 'ADJUSTMENT', secondsDelta: 3600, referenceType: 'test', referenceId: 't', idempotencyKey: `t:${ana.id}` } });
    const { id } = await live.create({ ...ana } as never, { title: 'Trivia', mode: LiveMode.COMMERCE, sellers: [{ storeId: a.id }, { storeId: l.id }] });
    await live.start(ana.id, id);
    const q = { question: '¿2 + 2?', options: ['3', '4'], correctIndex: 1 };
    await expect(live.startGame(ana.id, id, { ...q, prizePercent: 20, storeId: l.id })).rejects.toMatchObject({ status: 403 });
    const g = await live.startGame(ana.id, id, { ...q, prizePercent: 10, storeId: l.id });
    await live.answer(eva.id, g.id, 1);
    await live.resolveGame(g.id);
    expect((await prisma.coupon.findFirstOrThrow({ where: { userId: eva.id } })).storeId).toBe(l.id);
    await live.end(ana.id, id);
  }, 60_000);

  it('un pedido viejo sin sucursal se cancela y su unidad vuelve a la primera sucursal', async () => {
    const [ana, eva] = await Promise.all([user(), user()]);
    const s = await shop(ana.id, 'viejo');
    const p = await commerce.createProduct(ana.id, s.id, { title: 'Taza', price: '15', stock: 2 });
    await commerce.hold(eva.id, { productId: p.id });
    const o = await commerce.checkout(eva.id, { storeId: s.id, method: PaymentMethod.YAPE, idempotencyKey: key() });
    expect(o.status).toBe(OrderStatus.PENDING_PAYMENT);
    const b = await branches.create(ana.id, s.id, { name: 'Única' });
    await commerce.cancel(eva.id, o.id);
    expect(await stockOf(p.id)).toMatchObject({ total: 2, rows: { [`${b.id}|`]: 2 } });
  });
});
