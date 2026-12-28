// Retos contra un Postgres de verdad (mismo arranque que comment-hold.int.spec.ts; NUNCA la BD de producción).
//   TEST_DATABASE_URL=postgresql://postgres:test@localhost:55432/lq npx jest challenges.int
import { LiveMode, LiveStatus, PrismaClient } from '@prisma/client';
import { PayoutsService } from '../payouts/payouts.service';
import { ChallengeService } from './challenges.service';
import { WalletService } from './wallet.service';

const url = process.env.TEST_DATABASE_URL;
const run = url ? describe : describe.skip;
jest.setTimeout(60_000);

run('Retos en LIVE', () => {
  let prisma: PrismaClient, ch: ChallengeService, wallet: WalletService, payouts: PayoutsService;
  const emitted: [string, any][] = [];
  const room: { data: { user: { id: string } | null } }[] = [];
  const tag = Date.now().toString(36);
  let n = 0;
  const user = (coins = 0) =>
    prisma.user.create({ data: { email: `${tag}-c${++n}@t.invalid`, passwordHash: 'x', username: `${tag}_c${n}`, displayName: `U${n}`, emailVerifiedAt: new Date() } }).then(async (u) => {
      if (coins) await prisma.walletEntry.create({ data: { userId: u.id, type: 'ADJUSTMENT', coins, referenceType: 'test', referenceId: 't', idempotencyKey: `t:${u.id}` } });
      return u;
    });
  const liveOf = (hostId: string, acceptsChallenges = true) => prisma.liveSession.create({ data: { hostId, mode: LiveMode.SOCIAL, title: 'Prueba', status: LiveStatus.LIVE, startedAt: new Date(), settings: { acceptsChallenges } } });
  const coins = async (id: string) => (await wallet.balance(id)).coins;

  beforeAll(() => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const live = { canWatch: async () => true, emit: (_: string, ev: string, d: unknown) => emitted.push([ev, d]), server: { in: () => ({ fetchSockets: async () => room }) } };
    wallet = new WalletService(prisma as never, live as never);
    ch = new ChallengeService(prisma as never, live as never, wallet);
    payouts = new PayoutsService(prisma as never, {} as never, {} as never);
  });
  afterAll(() => prisma.$disconnect());

  it('lanzar, aceptar, sumar y cumplir: el pozo pasa a puntos y espera 14 días', async () => {
    const [host, ana, eva] = await Promise.all([user(), user(300), user(20)]);
    const l = await liveOf(host.id);
    await expect(ch.launch(eva.id, l.id, { text: 'Modela la casaca roja', coins: 50 })).rejects.toMatchObject({ response: { code: 'NO_COINS', missing: 30 } });
    await expect(ch.launch(host.id, l.id, { text: 'Me reto solo', coins: 50 })).rejects.toMatchObject({ status: 403 });
    await expect(ch.launch(ana.id, l.id, { text: 'haz porno', coins: 50 })).rejects.toMatchObject({ status: 400 });
    const c = await ch.launch(ana.id, l.id, { text: 'Modela la casaca roja', coins: 100 });
    expect([c.coins, await coins(ana.id)]).toEqual([200, 200]);
    await expect(ch.launch(ana.id, l.id, { text: 'Otro reto más', coins: 50 })).rejects.toMatchObject({ response: { code: 'CHALLENGE_OPEN' } });
    await expect(ch.stake(eva.id, c.challenge.id, 10)).rejects.toMatchObject({ status: 409 }); // aún no lo aceptan
    await expect(ch.answer(ana.id, c.challenge.id, true)).rejects.toMatchObject({ status: 404 }); // solo quien transmite
    await ch.answer(host.id, c.challenge.id, true);
    await ch.stake(eva.id, c.challenge.id, 10);
    const done = await ch.finish(host.id, c.challenge.id, true);
    expect(done).toMatchObject({ status: 'DONE', pot: 110, prizePoints: 110 });
    await expect(ch.finish(host.id, c.challenge.id, true)).rejects.toMatchObject({ status: 409 });
    expect(await payouts.points(host.id)).toMatchObject({ total: 110, pending: 110, available: 0 });
    expect(emitted.filter(([e]) => e === 'challenge').map(([, d]) => d.status)).toEqual(['PENDING', 'ACCEPTED', 'ACCEPTED', 'DONE']);
    expect((await ch.creator(host.id)).done).toBe(1);
  });

  it('si se rinde, no responde o termina el LIVE, cada quien recupera lo suyo una sola vez', async () => {
    const [host, ana, eva] = await Promise.all([user(), user(200), user(200)]);
    const l = await liveOf(host.id);
    const a = (await ch.launch(ana.id, l.id, { text: 'Canta un vals', coins: 100 })).challenge;
    await ch.answer(host.id, a.id, true);
    await ch.stake(eva.id, a.id, 50);
    await Promise.allSettled([ch.finish(host.id, a.id, false), ch.finish(host.id, a.id, false), ch.finish(host.id, a.id, true)]);
    const after = [await coins(ana.id), await coins(eva.id), (await wallet.balance(host.id)).points];
    expect([[200, 200, 0], [100, 150, 150]]).toContainEqual(after); // gana una sola de las tres: nunca devuelve y paga a la vez
    const b = (await ch.launch(eva.id, l.id, { text: 'Baila festejo', coins: 50 })).challenge;
    const before = await coins(eva.id);
    await ch.sweep(new Date());
    expect((await prisma.challenge.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('PENDING');
    await Promise.all([ch.sweep(new Date(Date.now() + 121_000)), ch.sweep(new Date(Date.now() + 121_000))]);
    expect((await prisma.challenge.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('EXPIRED');
    expect(await coins(eva.id)).toBe(before + 50);
    const d = (await ch.launch(eva.id, l.id, { text: 'Cuenta un chiste', coins: 50 })).challenge;
    await ch.answer(host.id, d.id, true);
    await prisma.liveSession.update({ where: { id: l.id }, data: { status: LiveStatus.ENDED } });
    await expect(ch.finish(host.id, d.id, true)).rejects.toMatchObject({ status: 409 });
    await ch.sweep();
    expect(await coins(eva.id)).toBe(before + 50);
  });

  it('muchos suman mientras se cierra: lo que salió de las billeteras es lo que se paga', async () => {
    const [host, ana] = await Promise.all([user(), user(100)]);
    const fans = await Promise.all(Array.from({ length: 8 }, () => user(40)));
    const l = await liveOf(host.id);
    const c = (await ch.launch(ana.id, l.id, { text: 'Prueba tres tallas', coins: 100 })).challenge;
    await ch.answer(host.id, c.id, true);
    await Promise.allSettled([...fans.flatMap((f) => [ch.stake(f.id, c.id, 30), ch.stake(f.id, c.id, 30)]), ch.finish(host.id, c.id, true)]);
    const left = await Promise.all(fans.map((f) => coins(f.id)));
    expect(left.every((x) => x === 40 || x === 10)).toBe(true); // 30 + 30 no alcanza con 40
    const spent = left.reduce((s, x) => s + 40 - x, 100);
    expect((await wallet.balance(host.id)).points).toBe(spent);
  });

  it('solo se reta a quien lo permite, y los pozos grandes piden nivel', async () => {
    const [host, ana] = await Promise.all([user(), user(2000)]);
    const off = await liveOf(host.id, false);
    await expect(ch.launch(ana.id, off.id, { text: 'Modela la falda', coins: 50 })).rejects.toMatchObject({ response: { code: 'CHALLENGES_OFF' } });
    const l = await liveOf(host.id);
    await expect(ch.launch(ana.id, l.id, { text: 'Modela la falda', coins: 600 })).rejects.toMatchObject({ response: { code: 'CHALLENGE_LEVEL' } });
    const c = (await ch.launch(ana.id, l.id, { text: 'Modela la falda', coins: 500 })).challenge;
    await ch.answer(host.id, c.id, true);
    await expect(ch.stake(ana.id, c.id, 10)).rejects.toMatchObject({ response: { code: 'CHALLENGE_LEVEL' } });
    await ch.finish(host.id, c.id, false);
    expect(await coins(ana.id)).toBe(2000);
  });

  it('anular un reto cumplido devuelve las monedas y quita los puntos en espera', async () => {
    const [host, ana, admin] = await Promise.all([user(), user(100), user()]);
    const l = await liveOf(host.id);
    const c = (await ch.launch(ana.id, l.id, { text: 'Cincuenta sentadillas', coins: 100 })).challenge;
    await ch.answer(host.id, c.id, true);
    await ch.finish(host.id, c.id, true);
    await prisma.walletEntry.create({ data: { userId: host.id, type: 'GIFT', points: 40, referenceType: 'test', referenceId: 't', idempotencyKey: `g:${host.id}` } });
    await prisma.report.create({ data: { reporterId: ana.id, targetType: 'CHALLENGE', targetId: c.id, reason: 'SCAM' } });
    expect((await ch.reported()).find((x) => x.id === c.id)).toMatchObject({ reports: [expect.objectContaining({ reason: 'SCAM' })] });
    await ch.resolveReport(admin.id, c.id, true, 'No hizo el reto', '127.0.0.1');
    await expect(ch.resolveReport(admin.id, c.id, true, 'Otra vez', '127.0.0.1')).rejects.toMatchObject({ status: 409 });
    expect(await coins(ana.id)).toBe(100);
    expect(await payouts.points(host.id)).toMatchObject({ total: 40, pending: 40, available: 0 });
    expect((await ch.creator(host.id)).done).toBe(0);
  });

  it('reto de Ventigo: cupos, solo cuentan cuentas verificadas que miran 60 s y paga el escalón', async () => {
    const [admin, host, other, fan1, fan2, quick, fresh] = await Promise.all([user(), user(), user(), user(), user(), user(), user()]);
    // Solo cuentan cuentas con algunos días: `fresh` está verificada pero recién creada.
    await prisma.user.updateMany({ where: { id: { in: [fan1.id, fan2.id, quick.id] } }, data: { createdAt: new Date(Date.now() - 4 * 86_400_000) } });
    const fake = await prisma.user.create({ data: { email: `${tag}-nov@t.invalid`, passwordHash: 'x', username: `${tag}_nov`, displayName: 'No' } });
    const p = await ch.createPlatform(admin.id, { title: 'Baila con tu look', description: 'Un minuto bailando con una prenda', level: 1, tiers: [{ viewers: 4, soles: 20 }, { viewers: 2, soles: 5 }], slots: 1, endsAt: new Date(Date.now() + 86_400_000).toISOString() }, '127.0.0.1');
    const took = await Promise.allSettled([ch.take(host.id, p.id), ch.take(other.id, p.id)]);
    expect(took.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const winner = took[0].status === 'fulfilled' ? host : other;
    const mine = (await ch.platforms(winner.id)).find((x) => x.id === p.id)!;
    expect(mine).toMatchObject({ slotsLeft: 0, mine: { status: 'TAKEN' } });
    const l = await liveOf(winner.id, false);
    await ch.startPlatform(winner.id, mine.mine!.id, l.id);
    const at = (...ids: string[]) => room.splice(0, room.length, ...ids.map((id) => ({ data: { user: { id } } })), { data: { user: null } });
    at(fan1.id, fan1.id, fan2.id, quick.id, winner.id, fake.id, fresh.id); // fan1 con dos pantallas cuenta una vez
    for (let i = 0; i < 3; i++) await ch.countViewers(15);
    at(fan1.id, fan2.id, fake.id, fresh.id);
    await ch.countViewers(15);
    room.length = 0;
    const r = await ch.finish(winner.id, mine.mine!.id, true);
    expect(r).toMatchObject({ status: 'DONE', viewers: 2, prizePoints: 100 });
    expect(await payouts.points(winner.id)).toMatchObject({ total: 100, pending: 100 });
    await ch.closePlatform(admin.id, p.id, '127.0.0.1');
    expect((await ch.platforms(winner.id)).find((x) => x.id === p.id)?.mine?.status).toBe('DONE');
  });
});
