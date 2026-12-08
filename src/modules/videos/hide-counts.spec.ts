import { hideCounts, presentVideo } from './feed.service';

describe('presentVideo', () => {
  it('flattens tagged products and keeps hidden counts hidden', () => {
    const v = { owner: { id: 'autor' }, hideLikes: true, hideShares: false, likeCount: 7, shareCount: 3, products: [{ product: { id: 'p1' } }] };
    expect(presentVideo(v, 'otra')).toMatchObject({ likeCount: null, products: [{ id: 'p1' }] });
    expect(presentVideo({ ...v, products: undefined }, 'otra').products).toEqual([]);
  });
});

describe('hideCounts', () => {
  const v = { owner: { id: 'autor' }, hideLikes: true, hideShares: false, likeCount: 7, shareCount: 3 };

  it('hides likes from others but not from the author', () => {
    expect(hideCounts(v, 'otra')).toMatchObject({ likeCount: null, shareCount: 3 });
    expect(hideCounts(v, null)).toMatchObject({ likeCount: null });
    expect(hideCounts(v, 'autor')).toMatchObject({ likeCount: 7, shareCount: 3 });
  });

  it('hides shares when asked', () => {
    expect(hideCounts({ ...v, hideLikes: false, hideShares: true }, 'otra')).toMatchObject({ likeCount: 7, shareCount: null });
  });
});
