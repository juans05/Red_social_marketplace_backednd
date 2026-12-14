// Prueba de concurrencia de «Comenta y es tuyo» contra un Postgres (y Redis) de verdad.
// Se salta si no hay TEST_DATABASE_URL. Para correrla (BD vacía, NUNCA la de producción):
//   docker run -d --name lq-pg -e POSTGRES_PASSWORD=test -e POSTGRES_DB=lq -p 55432:5432 postgres:14-alpine
//   docker run -d --name lq-redis -p 56379:6379 redis:7-alpine
//   DATABASE_URL=postgresql://postgres:test@localhost:55432/lq npx prisma migrate deploy
//   TEST_DATABASE_URL=postgresql://postgres:test@localhost:55432/lq TEST_REDIS_URL=redis://localhost:56379 npx jest comment-hold
import { HoldStatus, LiveMode, LiveStatus, PrismaClient, ProductStatus, StoreStatus } from '@prisma/client';
import { StoreAccessService } from '../commerce/store-access';
import { CommerceService } from '../commerce/commerce.service';
import { LiveService } from './live.service';

const url = process.env.TEST_DATABASE_URL;
const run = url ? describe : describe.skip;

run('«Comenta y es tuyo» con 20 personas a la vez', () => {
  let prisma: PrismaClient;
  const tag = Date.now().toString(36);
  let live: LiveService;
  let liveId: string;
  let users: string[];

  const product = (storeId: string, stock: number, variants?: Record<string, number>) =>
    prisma.product.create({
      data: {
        storeId, title: `P-${tag}-${stock}`, price: 50, stock, status: ProductStatus.ACTIVE,
        ...(variants && { options: Object.keys(variants), variants: { create: Object.entries(variants).map(([label, s]) => ({ label, stock: s })) } }),
      },
    });

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const mk = (i: number) => prisma.user.create({ data: { email: `${tag}-${i}@t.invalid`, passwordHash: 'x', username: `${tag}_${i}`, displayName: `U${i}` } });
    const host = await mk(0);
    users = (await Promise.all(Array.from({ length: 20 }, (_, i) => mk(i + 1)))).map((u) => u.id);
    const store = await prisma.store.create({ data: { ownerId: host.id, name: 'Tienda', slug: `t-${tag}`, status: StoreStatus.ACTIVE } });
    liveId = (await prisma.liveSession.create({ data: { hostId: host.id, mode: LiveMode.COMMERCE, title: 'Prueba', status: LiveStatus.LIVE, storeId: store.id } })).id;
    (globalThis as { storeId?: string }).storeId = store.id;
    const config = { get: (k: string) => (k === 'REDIS_URL' ? process.env.TEST_REDIS_URL : undefined) };
    const access = new StoreAccessService(prisma as never);
    live = new LiveService(prisma as never, config as never, new CommerceService(prisma as never, {} as never, access), access);
    live.onModuleInit();
  });

  afterAll(async () => {
    live.onModuleDestroy();
    await prisma.$disconnect();
  });

  it('3 unidades: exactamente 3 separados, nadie con 2 y el stock queda en 0', async () => {
    const p = await product((globalThis as { storeId?: string }).storeId!, 3);
    const t0 = Date.now();
    const replies = await Promise.all(users.map((u) => live.quickHold(u, liveId, p.id)));
    const ms = Date.now() - t0;
    const held = replies.filter((r) => r.status === 'HELD');
    expect(held).toHaveLength(3);
    expect(replies.filter((r) => r.status === 'SOLD_OUT')).toHaveLength(17);
    const rows = await prisma.hold.findMany({ where: { productId: p.id, status: HoldStatus.ACTIVE } });
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((h) => h.userId)).size).toBe(3);
    for (const h of rows) expect(Math.abs(h.expiresAt.getTime() - Date.now() - 30 * 60_000)).toBeLessThan(60_000); // vence en 30 min (sin corrimiento de zona horaria)
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(0);
    console.log(`20 «lo quiero» por 3 unidades: todas las respuestas en ${ms} ms`);
  });

  it('la misma persona escribiendo 5 veces se lleva 1', async () => {
    const p = await product((globalThis as { storeId?: string }).storeId!, 10);
    const replies = await Promise.all(Array.from({ length: 5 }, () => live.quickHold(users[0], liveId, p.id)));
    expect(replies.filter((r) => r.status === 'HELD')).toHaveLength(1);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(9);
  });

  it('con tallas: descuenta la talla y el total juntos; sin talla pregunta', async () => {
    const p = await product((globalThis as { storeId?: string }).storeId!, 3, { S: 1, M: 2 });
    expect((await live.quickHold(users[1], liveId, p.id)).status).toBe('CHOOSE');
    const replies = await Promise.all(users.slice(1, 8).map((u) => live.quickHold(u, liveId, p.id, 'm')));
    expect(replies.filter((r) => r.status === 'HELD')).toHaveLength(2);
    const v = await prisma.productVariant.findMany({ where: { productId: p.id }, orderBy: { label: 'asc' } });
    expect(v.map((x) => [x.label, x.stock])).toEqual([['M', 0], ['S', 1]]);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(1);
  });

  it('con 9 separados, 5 pedidos simultáneos de productos distintos no pasan el tope de 10', async () => {
    const storeId = (globalThis as { storeId?: string }).storeId!;
    const u = users[19];
    for (let i = 0; i < 9; i++) expect((await live.quickHold(u, liveId, (await product(storeId, 5)).id)).status).toBe('HELD');
    const others = await Promise.all(Array.from({ length: 5 }, () => product(storeId, 5)));
    await Promise.all(others.map((p) => live.quickHold(u, liveId, p.id)));
    expect(await prisma.hold.count({ where: { userId: u, status: HoldStatus.ACTIVE } })).toBe(10);
  });

  it('deshacer devuelve la unidad y se puede volver a separar', async () => {
    const p = await product((globalThis as { storeId?: string }).storeId!, 1);
    const r = await live.quickHold(users[2], liveId, p.id);
    if (r.status !== 'HELD') throw new Error(r.status);
    await live.unhold(users[2], liveId, r.hold.id);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: p.id } })).stock).toBe(1);
    expect((await live.quickHold(users[3], liveId, p.id)).status).toBe('HELD');
  });
});
