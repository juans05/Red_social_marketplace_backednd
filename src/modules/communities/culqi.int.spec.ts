// Cobro de membresía con Culqi simulado contra un Postgres de verdad. Se salta sin TEST_DATABASE_URL; ver comment-hold.int.spec.ts.
import { PrismaClient } from '@prisma/client';
import { CommunitiesService } from './communities.service';
import { CulqiService } from './culqi.service';
import { paySession, seal } from './culqi';

const url = process.env.TEST_DATABASE_URL;
(url ? describe : describe.skip)('Culqi: pagar la membresía', () => {
  let prisma: PrismaClient;
  let culqi: CulqiService;
  const realFetch = global.fetch;
  const sent: Record<string, unknown>[] = [];
  let reply: () => Response;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    culqi = new CulqiService(prisma as never, new CommunitiesService(prisma as never, {} as never), { get: () => 'secreto' } as never);
    global.fetch = (async (_u: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return reply();
    }) as typeof fetch;
  });
  afterAll(async () => {
    global.fetch = realFetch;
    await prisma.$disconnect();
  });

  it('pide 3DS, luego cobra en la cuenta del dueño, da 30 días y registra la comisión del 5%', async () => {
    const tag = Date.now().toString(36);
    const mk = (n: string) => prisma.user.create({ data: { email: `${tag}-${n}@t.invalid`, passwordHash: 'x', username: `${n}_${tag}`, displayName: 'Ana María Pérez' } });
    const [owner, member] = await Promise.all([mk('o'), mk('m')]);
    const c = await prisma.community.create({
      data: { ownerId: owner.id, slug: `c-${tag}`, name: 'Club', price: 20, culqiPublicKey: 'pk_test_abc123', culqiSecretEnc: seal('secreto', 'sk_test_xyz789') },
    });
    const token = paySession('secreto', member.id, c.id, 2000);
    expect(await culqi.page(token, 'https://x/pay')).toContain('pk_test_abc123');

    reply = () => new Response(JSON.stringify({ action_code: 'REVIEW' }), { status: 200 });
    expect(await culqi.charge(token, { tokenId: 'tkn_test_1', email: 'm@t.pe', device: 'd1' })).toEqual({ status: '3DS' });
    reply = () => new Response(JSON.stringify({ object: 'charge', id: `chr_test_${tag}` }), { status: 201 });
    const r = await culqi.charge(token, { tokenId: 'tkn_test_1', email: 'm@t.pe', device: 'd1', auth3ds: { eci: '05', xid: 'x' } });
    expect(r.status).toBe('PAID');

    expect(sent[1]).toMatchObject({ amount: 2000, currency_code: 'PEN', source_id: 'tkn_test_1', authentication_3DS: { eci: '05' }, antifraud_details: { device_finger_print_id: 'd1', first_name: 'Ana' } });
    const m = await prisma.communityMember.findUniqueOrThrow({ where: { communityId_userId: { communityId: c.id, userId: member.id } } });
    expect(Math.round((m.paidUntil!.getTime() - Date.now()) / 86_400_000)).toBe(30);
    const p = await prisma.communityPayment.findFirstOrThrow({ where: { communityId: c.id } });
    expect([p.status, p.method, Number(p.amount), Number(p.commission), p.providerRef]).toEqual(['APPROVED', 'CULQI', 20, 1, `chr_test_${tag}`]);
    expect(await prisma.notification.count({ where: { userId: owner.id } })).toBe(1);
  });

  it('rechaza un enlace alterado o de otro servidor', async () => {
    await expect(culqi.charge(paySession('otro', 'u', 'c', 500), { tokenId: 'tkn_test_1', email: 'a@b.pe' })).rejects.toThrow('venció');
  });
});
