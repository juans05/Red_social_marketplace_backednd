import { Candidate, noTaste, rank } from './ranking';

const now = Date.now();
const video = (id: string, ownerId: string, extra: Partial<Candidate> = {}): Candidate =>
  ({ id, ownerId, categoryId: null, tags: [], createdAt: new Date(now - 3_600_000), likeCount: 0, commentCount: 0, shareCount: 0, viewCount: 0, ...extra });

describe('orden de Para ti', () => {
  it('sube lo popular y lo que sigo, baja lo ya visto y quita lo que no me gusta', () => {
    const videos = [video('nuevo', 'a'), video('popular', 'b', { likeCount: 50 }), video('seguido', 'c'), video('visto', 'd', { likeCount: 50 }), video('no', 'e', { likeCount: 999 })];
    const taste = { ...noTaste(), follows: new Set(['c']), seen: new Set(['visto']), disliked: new Set(['no']) };
    const order = rank(videos, taste, now);
    expect(order[0]).toBe('popular');
    expect(order.indexOf('seguido')).toBeLessThan(order.indexOf('nuevo'));
    expect(order.at(-1)).toBe('visto');
    expect(order).not.toContain('no');
  });

  it('un «No me gusta» baja también lo parecido', () => {
    const videos = [video('misma-categoria', 'a', { categoryId: 'autos' }), video('mismo-autor', 'b'), video('otro', 'c')];
    const taste = { ...noTaste(), categories: new Map([['autos', -3]]), owners: new Map([['b', -3]]) };
    expect(rank(videos, taste, now)[0]).toBe('otro');
  });

  it('no pone más de dos seguidos de la misma persona', () => {
    const order = rank([video('a1', 'a', { likeCount: 9 }), video('a2', 'a', { likeCount: 8 }), video('a3', 'a', { likeCount: 7 }), video('b1', 'b')], noTaste(), now);
    expect(order).toEqual(['a1', 'a2', 'b1', 'a3']);
  });
});
