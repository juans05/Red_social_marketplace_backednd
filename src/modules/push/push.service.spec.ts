import { generateKeyPairSync } from 'node:crypto';
import { PushService } from './push.service';

describe('PushService.toUser', () => {
  const realFetch = global.fetch;
  afterAll(() => { global.fetch = realFetch; });

  it('sends to every phone of that user, grouped by conversation', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const sa = { project_id: 'p', client_email: 'x@p.iam', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
    const prisma = { pushToken: { findMany: async () => [{ token: 'a' }, { token: 'b' }] } };
    const bodies: string[] = [];
    global.fetch = (async (u: string, init: RequestInit) => {
      if (u.includes('oauth2')) return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }));
      bodies.push(String(init.body));
      return new Response('{}');
    }) as typeof fetch;
    await new PushService(prisma as never, { get: () => JSON.stringify(sa) } as never).toUser('u1', 'Ana', 'hola', { type: 'CHAT' }, 'c1');
    expect(bodies).toHaveLength(2);
    expect(JSON.parse(bodies[0]).message).toMatchObject({ token: 'a', notification: { title: 'Ana', body: 'hola' }, data: { type: 'CHAT' }, android: { notification: { tag: 'c1' } } });
  });
});
