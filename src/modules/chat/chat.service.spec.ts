import { ChatService } from './chat.module';

// Base falsa mínima: ana y beto se siguen mutuamente; caro solo sigue a ana.
function setup(opts: { blocked?: boolean; banned?: boolean } = {}) {
  const follows = [['ana', 'beto'], ['beto', 'ana'], ['caro', 'ana']];
  const sent: any[] = [];
  const conv = { id: 'c1', members: ['ana', 'beto'] };
  const prisma: any = {
    follow: { count: async (a: any) => follows.filter(([f, d]) => a.where.OR.some((o: any) => o.followerId === f && o.followedId === d)).length },
    block: { findFirst: async () => (opts.blocked ? { blockerId: 'beto' } : null) },
    user: { count: async () => (opts.banned ? 0 : 1), findFirst: async (a: any) => ({ id: a.where.id, username: a.where.id, displayName: a.where.id, avatarUrl: null }) },
    conversation: {
      upsert: async (a: any) => ({ id: a.where.pairKey }),
      findFirst: async (a: any) =>
        a.where.id === conv.id && conv.members.includes(a.where.members.some.userId)
          ? { id: conv.id, members: [{ user: { id: conv.members.find((m) => m !== a.where.members.some.userId) } }] }
          : null,
      update: async () => ({}),
    },
    conversationMember: { update: async () => ({}) },
    directMessage: { create: async (a: any) => (sent.push(a.data), a.data) },
    $transaction: (ops: any[]) => Promise.all(ops),
  };
  return { svc: new ChatService(prisma), sent };
}

describe('ChatService', () => {
  it('only friends (mutual follows) can start a chat, and there is one chat per pair', async () => {
    const { svc } = setup();
    await expect(svc.start('ana', 'beto')).resolves.toMatchObject({ id: 'ana:beto', canWrite: true });
    await expect(svc.start('beto', 'ana')).resolves.toMatchObject({ id: 'ana:beto' });
    await expect(svc.start('caro', 'ana')).rejects.toMatchObject({ status: 400 }); // solo sigue, no es amiga
  });

  it('outsiders cannot read or write; a block stops new messages', async () => {
    const { svc, sent } = setup();
    await expect(svc.send('caro', 'c1', 'hola')).rejects.toMatchObject({ status: 404 });
    await svc.send('ana', 'c1', '  hola  ');
    expect(sent).toEqual([expect.objectContaining({ senderId: 'ana', body: 'hola' })]);
    const blocked = setup({ blocked: true });
    await expect(blocked.svc.send('ana', 'c1', 'hola')).rejects.toMatchObject({ status: 400 });
    await expect(setup({ banned: true }).svc.send('ana', 'c1', 'hola')).rejects.toMatchObject({ status: 400 }); // suspendida
  });
});
