import { MarkKind, MarksService, MarkTarget } from './marks';

// LIVE solo para súper amigos de «host»; «ana» está en la lista, «beto» no.
const prisma: any = {
  liveSession: { findUnique: async () => ({ hostId: 'host', visibility: 'CLOSE_FRIENDS' }), findFirst: async () => ({ id: 'l1' }) },
  closeFriend: { findUnique: async (a: any) => (a.where.ownerId_friendId.friendId === 'ana' ? { ownerId: 'host' } : null) },
  mark: { findMany: async () => [], count: async () => 3, deleteMany: async () => ({}), upsert: async () => ({}), create: async () => ({}), createMany: async () => ({}) },
};
const marks = new MarksService(prisma, {} as never);

describe('marcas de un LIVE privado', () => {
  it('outsiders neither see the count nor mark it', async () => {
    for (const who of ['beto', null]) await expect(marks.get(who, MarkTarget.live, 'l1')).rejects.toMatchObject({ status: 404 });
    await expect(marks.set('beto', MarkTarget.live, 'l1', MarkKind.like, true)).rejects.toMatchObject({ status: 404 });
    await expect(marks.get('ana', MarkTarget.live, 'l1')).resolves.toMatchObject({ likes: 3 });
  });
});
