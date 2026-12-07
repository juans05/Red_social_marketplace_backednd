// Regalos contra un Postgres de verdad (mismo arranque que comment-hold.int.spec.ts; NUNCA la BD de producción).
//   TEST_DATABASE_URL=postgresql://postgres:test@localhost:55432/lq npx jest wallet.int
import { LiveMode, LiveStatus, PrismaClient } from '@prisma/client';
import { LiveService } from './live.service';
import { WalletService } from './wallet.service';

const url = process.env.TEST_DATABASE_URL;
const run = url ? describe : describe.skip;

run('Monedas y regalos', () => {
  let prisma: PrismaClient;
  let wallet: WalletService;
  const emitted: unknown[] = [];
  const tag = Date.now().toString(36);
  let hostId: string, fanId: string, liveId: string;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const mk = (n: string) => prisma.user.create({ data: { email: `${tag}-${n}@t.invalid`, passwordHash: 'x', username: `${tag}_${n}`, displayName: n } });
    const [host, fan, admin] = await Promise.all([mk('host'), mk('Fan'), mk('admin')]);
    hostId = host.id;
    fanId = fan.id;
    liveId = (await prisma.liveSession.create({ data: { hostId, mode: LiveMode.SOCIAL, title: 'Prueba', status: LiveStatus.LIVE } })).id;
    const live = { canWatch: async () => true, emit: (_: string, ev: string, d: unknown) => emitted.push([ev, d]) };
    wallet = new WalletService(prisma as never, live as never);
    await wallet.adjust(admin.id, `@${tag}_fan`, 100, 'prueba', '127.0.0.1'); // usuario en otra mayúscula
  });

  afterAll(() => prisma.$disconnect());

  it('10 regalos de 50 a la vez con 100 monedas: pasan 2, nunca saldo negativo', async () => {
    const r = await Promise.allSettled(Array.from({ length: 10 }, () => wallet.sendGift(fanId, liveId, 'regalo', 1)));
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(2);
    expect(await wallet.balance(fanId)).toEqual({ coins: 0, points: 0 });
    expect(await wallet.balance(hostId)).toEqual({ coins: 0, points: 100 });
    expect(emitted).toHaveLength(2);
  });

  it('sin saldo dice cuánto falta; a sí mismo no se puede', async () => {
    await expect(wallet.sendGift(fanId, liveId, 'rosa', 5)).rejects.toMatchObject({ response: { code: 'NO_COINS', missing: 5 } });
    await expect(wallet.sendGift(hostId, liveId, 'rosa', 1)).rejects.toThrow('No puedes regalarte');
    await expect(wallet.sendGift(fanId, liveId, 'rosa', 3)).rejects.toThrow('no existe');
  });

  it('el libro no se puede editar', async () => {
    await expect(prisma.walletEntry.updateMany({ where: { userId: fanId }, data: { coins: 999 } })).rejects.toThrow(/inmutable/);
  });
});
