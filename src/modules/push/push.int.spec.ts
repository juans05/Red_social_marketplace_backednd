// Envío de push contra un Postgres de verdad (Firebase simulado). Se salta sin TEST_DATABASE_URL; ver comment-hold.int.spec.ts.
import { generateKeyPairSync } from 'node:crypto';
import { NotificationType, PrismaClient } from '@prisma/client';
import { PushService } from './push.service';

const url = process.env.TEST_DATABASE_URL;
(url ? describe : describe.skip)('PushService', () => {
  let prisma: PrismaClient;
  let push: PushService;
  const calls: { url: string; body: string }[] = [];
  const realFetch = global.fetch;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const sa = { project_id: 'p', client_email: 'x@p.iam', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
    push = new PushService(prisma as never, { get: () => JSON.stringify(sa) } as never);
    global.fetch = (async (u: string, init: RequestInit) => {
      calls.push({ url: u, body: String(init.body) });
      if (u.includes('oauth2')) return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }));
      return String(init.body).includes('"token":"muerto"') ? new Response('{"error":{"status":"NOT_FOUND"}}', { status: 404 }) : new Response('{}');
    }) as typeof fetch;
  });
  afterAll(async () => {
    global.fetch = realFetch;
    await prisma.$disconnect();
  });

  it('manda cada aviso nuevo a los teléfonos de su dueño una sola vez y borra tokens muertos', async () => {
    const tag = Date.now().toString(36);
    const u = await prisma.user.create({ data: { email: `${tag}@t.invalid`, passwordHash: 'x', username: `p_${tag}`, displayName: 'P' } });
    await prisma.pushToken.createMany({ data: [{ userId: u.id, token: `vivo-${tag}` }, { userId: u.id, token: 'muerto' }] });
    await prisma.notification.create({ data: { userId: u.id, type: NotificationType.LIVE_STARTED, payload: { liveId: 'L1', host: 'ana', title: 'Remate' } } });
    await push.tick();
    await push.tick(); // la segunda vuelta no repite
    const sent = calls.filter((c) => c.url.includes('fcm'));
    expect(sent).toHaveLength(2);
    const msg = JSON.parse(sent.find((c) => c.body.includes('vivo'))!.body).message;
    expect(msg.notification).toEqual({ title: '@ana está en vivo', body: 'Remate' });
    expect(msg.data).toMatchObject({ type: 'LIVE_STARTED', liveId: 'L1' });
    expect(await prisma.pushToken.count({ where: { userId: u.id } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: u.id, pushedAt: null } })).toBe(0);
  });
});
