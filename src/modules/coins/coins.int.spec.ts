// Compra de monedas con Culqi simulado contra un Postgres de verdad. Se salta sin TEST_DATABASE_URL; ver comment-hold.int.spec.ts.
import { PrismaClient } from '@prisma/client';
import { readSession } from '../communities/culqi';
import { CoinsService } from './coins.service';

const url = process.env.TEST_DATABASE_URL;
jest.setTimeout(60_000);
const ENV: Record<string, string> = { CULQI_PUBLIC_KEY: 'pk_test_abc123', CULQI_SECRET_KEY: 'sk_test_xyz789', CULQI_KEYS_SECRET: 'secreto' };

(url ? describe : describe.skip)('Comprar monedas en la web', () => {
  let prisma: PrismaClient, coins: CoinsService;
  const realFetch = global.fetch;
  const sent: Record<string, unknown>[] = [];
  const mails: string[] = [];
  let reply: () => Response;
  let wait = 0;
  const tag = Date.now().toString(36);
  const make = (env: Record<string, string>) => new CoinsService(prisma as never, { get: (k: string) => env[k] } as never, { send: async (to: string, s: string) => void mails.push(`${to} ${s}`) } as never);
  const user = (n: string, birth: string | null = '1995-01-01') =>
    prisma.user.create({ data: { email: `${tag}-${n}@t.invalid`, passwordHash: 'x', username: `${n}_${tag}`, displayName: 'Ana Pérez', birthDate: birth && new Date(birth) } });
  const balance = async (id: string) => (await prisma.walletEntry.aggregate({ where: { userId: id }, _sum: { coins: true } }))._sum.coins ?? 0;
  const CARD = { tokenId: 'tkn_test_1', email: 'm@t.pe', device: 'd1' };
  const token = (u: string) => u.split('/').pop()!;

  beforeAll(() => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    coins = make(ENV);
    global.fetch = (async (_u: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      if (wait) await new Promise((r) => setTimeout(r, wait));
      return reply();
    }) as typeof fetch;
  });
  afterAll(async () => {
    global.fetch = realFetch;
    await prisma.$disconnect();
  });

  it('cobra el precio del paquete una sola vez, acredita, manda la constancia y queda en el historial', async () => {
    const u = await user('a');
    const t = token((await coins.checkout(u.id, 350, 'https://x/api/v1')).url);
    expect(await coins.page(t, 'https://x/pay')).toContain('pk_test_abc123');

    reply = () => new Response(JSON.stringify({ action_code: 'REVIEW' }));
    expect(await coins.charge(t, CARD)).toEqual({ status: '3DS' });
    expect(await balance(u.id)).toBe(0);

    reply = () => new Response(JSON.stringify({ object: 'charge', id: `chr_${tag}` }), { status: 201 });
    const before = sent.length;
    await Promise.all([1, 2, 3, 4].map(() => prisma.$queryRaw`SELECT 1 FROM pg_sleep(0.2)`)); // conexiones ya abiertas: las dos llamadas se cruzan
    wait = 1500; // Culqi tarda: el segundo toque llega con el primero en curso
    const two = await Promise.all([coins.charge(t, CARD), coins.charge(t, CARD)]); // doble toque o dos pestañas
    wait = 0;
    expect(two.filter((r) => r.status === 'PAID')).toHaveLength(1);
    expect(sent.length - before).toBe(1);
    expect(sent.at(-1)).toMatchObject({ amount: 3300, currency_code: 'PEN', source_id: 'tkn_test_1' });
    expect((await coins.charge(t, CARD)).status).toBe('PAID'); // ya pagado: no cobra otra vez
    expect(sent.length - before).toBe(1);
    expect(await balance(u.id)).toBe(350);
    expect(mails).toEqual([expect.stringContaining('350 monedas')]);
    expect(await coins.mine(u.id)).toMatchObject({ active: true, history: [{ coins: 350, amountCents: 3300 }] });
    expect(await coins.page(t, 'https://x/pay')).toContain('Ya tienes');
  });

  it('un cobro rechazado no da monedas y se puede reintentar', async () => {
    const u = await user('b');
    const t = token((await coins.checkout(u.id, 70, 'https://x')).url);
    reply = () => new Response(JSON.stringify({ user_message: 'Tarjeta sin fondos' }), { status: 402 });
    expect(await coins.charge(t, CARD)).toEqual({ status: 'ERROR', message: 'Tarjeta sin fondos' });
    expect((await coins.mine(u.id)).history).toEqual([]);
    reply = () => new Response(JSON.stringify({ object: 'charge', id: `chr_b_${tag}` }), { status: 201 });
    expect((await coins.charge(t, CARD)).status).toBe('PAID');
    expect(await balance(u.id)).toBe(70);
  });

  it('si se corta la conexión con Culqi no se vuelve a cobrar a ciegas', async () => {
    const u = await user('c');
    const t = token((await coins.checkout(u.id, 70, 'https://x')).url);
    reply = () => { throw new Error('socket'); };
    expect((await coins.charge(t, CARD)).status).toBe('ERROR');
    const n = sent.length;
    expect((await coins.charge(t, CARD)).status).toBe('ERROR');
    expect(sent.length).toBe(n);
  });

  it('solo paquetes que existen, mayores de 18 y con las llaves puestas', async () => {
    const [u, kid] = await Promise.all([user('d'), user('e', '2015-01-01')]);
    await expect(coins.checkout(u.id, 999, 'https://x')).rejects.toMatchObject({ status: 400 });
    await expect(coins.checkout(kid.id, 70, 'https://x')).rejects.toMatchObject({ status: 403 });
    for (const env of [{}, { ...ENV, CULQI_SECRET_KEY: '' }, { ...ENV, CULQI_SECRET_KEY: 'sk_live_x1' }, { ...ENV, NODE_ENV: 'production' }] as Record<string, string>[]) {
      await expect(make(env).checkout(u.id, 70, 'https://x')).rejects.toMatchObject({ status: 503 });
      expect((await make(env).mine(u.id)).active).toBe(false);
    }
    expect(readSession('otro', token((await coins.checkout(u.id, 70, 'https://x')).url))).toBeNull();
  });
});
