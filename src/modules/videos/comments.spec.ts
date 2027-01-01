import { FeedService } from './feed.service';

const row = (id: string, userId: string, replies: any[] = []) => ({ id, user: { id: userId }, likes: userId === 'ana' ? [{ userId: 'yo' }] : [], replies });

describe('opiniones de un video', () => {
  it('marks who bought, who sells and what I liked; «top» orders by likes', async () => {
    const findMany = jest.fn(async (_: any) => [row('c1', 'ana', [row('c2', 'rosa')]), row('c3', 'meli')]);
    const prisma: any = {
      video: { findFirst: async () => ({ id: 'v' }) },
      videoComment: { findMany },
      videoProduct: { findMany: async () => [{ product: { store: { ownerId: 'rosa', members: [] } } }] },
      order: { findMany: async () => [{ buyerId: 'ana' }] },
    };
    const { items } = (await new FeedService(prisma).comments('yo', 'v', undefined, undefined, 'top')) as any;
    expect(findMany.mock.calls[0][0].orderBy[0]).toEqual({ likeCount: 'desc' });
    expect(items[0]).toMatchObject({ bought: true, seller: false, likedByMe: true });
    expect(items[0].replies[0]).toMatchObject({ bought: false, seller: true, likedByMe: false });
    expect(items[1]).toMatchObject({ bought: false, seller: false });
    expect(items[0].likes).toBeUndefined();
  });
});
