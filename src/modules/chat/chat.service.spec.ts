import { ChatService } from './chat.module';

// Base falsa mínima: ana y beto se siguen mutuamente; caro solo sigue a ana.
function setup(opts: { blocked?: boolean; banned?: boolean; stores?: string[]; wrote?: string[] } = {}) {
  const follows = [['ana', 'beto'], ['beto', 'ana'], ['caro', 'ana']];
  const sent: any[] = [];
  const pushed: any[] = [];
  const conv = { id: 'c1', members: ['ana', 'beto'] };
  const prisma: any = {
    follow: { count: async (a: any) => follows.filter(([f, d]) => a.where.OR.some((o: any) => o.followerId === f && o.followedId === d)).length },
    block: { findFirst: async () => (opts.blocked ? { blockerId: 'beto' } : null) },
    user: { findUnique: async (a: any) => ({ username: a.where.id, displayName: a.where.id.toUpperCase() }), count: async () => (opts.banned ? 0 : 1), findFirst: async (a: any) => ({ id: a.where.id, username: a.where.id, displayName: a.where.id, avatarUrl: null }) },
    conversation: {
      upsert: async (a: any) => ({ id: a.where.pairKey }),
      findFirst: async (a: any) =>
        a.where.id === conv.id && conv.members.includes(a.where.members.some.userId)
          ? { id: conv.id, members: [{ user: { id: conv.members.find((m) => m !== a.where.members.some.userId) } }] }
          : null,
      update: async () => ({}),
    },
    conversationMember: { update: async () => ({}) },
    directMessage: {
      create: async (a: any) => (sent.push(a.data), a.data),
      count: async (a: any) => (opts.wrote?.includes(a.where.senderId) ? 1 : 0),
    },
    store: { count: async (a: any) => (opts.stores?.includes(a.where.ownerId) ? 1 : 0) },
    $transaction: (ops: any[]) => Promise.all(ops),
  };
  const push: any = { toUser: async (...a: any[]) => void pushed.push(a) };
  return { svc: new ChatService(prisma, push), sent, pushed };
}

describe('ChatService', () => {
  it('only friends (mutual follows) can start a chat, and there is one chat per pair', async () => {
    const { svc } = setup();
    await expect(svc.start('ana', 'beto')).resolves.toMatchObject({ id: 'ana:beto', canWrite: true });
    await expect(svc.start('beto', 'ana')).resolves.toMatchObject({ id: 'ana:beto' });
    await expect(svc.start('caro', 'ana')).rejects.toMatchObject({ status: 400 }); // solo sigue, no es amiga
  });

  it('anyone can write to a store; the store can only answer who wrote first', async () => {
    const store = setup({ stores: ['ana'] });
    await expect(store.svc.start('caro', 'ana')).resolves.toMatchObject({ canWrite: true }); // compradora → tienda
    await expect(store.svc.start('ana', 'caro')).rejects.toMatchObject({ status: 400 }); // la tienda no inicia
    await expect(setup({ stores: ['ana'], wrote: ['caro'] }).svc.start('ana', 'caro')).resolves.toMatchObject({ canWrite: true });
    await expect(setup({ wrote: ['caro'] }).svc.start('ana', 'caro')).rejects.toMatchObject({ status: 400 }); // sin tienda, haber recibido un mensaje no abre el chat
    await expect(setup({ stores: ['ana'], blocked: true }).svc.start('caro', 'ana')).rejects.toMatchObject({ status: 400 });
  });

  it('a new message reaches the other phone, never the sender; a rejected one sends nothing', async () => {
    const { svc, pushed } = setup();
    await svc.send('ana', 'c1', 'x'.repeat(200));
    await new Promise(setImmediate);
    expect(pushed).toEqual([['beto', 'ANA', `${'x'.repeat(119)}…`, { type: 'CHAT', conversationId: 'c1', senderId: 'ana' }, 'c1']]);
    const blocked = setup({ blocked: true });
    await expect(blocked.svc.send('ana', 'c1', 'hola')).rejects.toBeDefined();
    expect(blocked.pushed).toEqual([]);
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
