import { contrastWithWhite, hasContact, median, orderCollections, profileError, profileOf, readableColor, storeFaqs, TAP_KINDS } from './store-page';

describe('readableColor', () => {
  it('darkens a light color until white text passes 4.5:1 and keeps a dark one as is', () => {
    const y = readableColor('#ffd23f');
    expect(y).not.toBe('#FFD23F');
    expect(contrastWithWhite(y)).toBeGreaterThanOrEqual(4.5);
    expect(readableColor('#7c3aed')).toBe('#7C3AED');
    expect(contrastWithWhite(readableColor('#FFFFFF'))).toBeGreaterThanOrEqual(4.5);
  });
});

describe('profileOf', () => {
  it('fills defaults for an old store and drops what is not valid', () => {
    const d = profileOf(null);
    expect(d.show).toEqual({ badges: true, live: true, featured: true, faq: true, hours: true, followers: true, owner: false });
    expect(d).toMatchObject({ hours: null, returns: null, faqOff: [], faqs: [], tabs: { order: [], hidden: [] }, waTemplate: null });
    const p = profileOf({ show: { owner: true, badges: 'yes' }, faqs: 'x', faqOff: ['payment', 'nope'], tabs: { order: ['Polos', 3] } });
    expect(p.show.owner).toBe(true);
    expect(p.show.badges).toBe(true);
    expect(p.faqs).toEqual([]);
    expect(p.faqOff).toEqual(['payment']);
    expect(p.tabs.order).toEqual(['Polos']);
  });
});

describe('profileError', () => {
  const ok = profileOf({ hours: { days: [0, 1, 2], open: '09:00', close: '19:00' }, returns: 'Cambio de talla hasta 7 días, con etiqueta.' });
  it('accepts a valid profile', () => expect(profileError(ok)).toBeNull());
  it('rejects hours backwards, repeated days and no days', () => {
    expect(profileError({ ...ok, hours: { days: [0], open: '19:00', close: '09:00' } })).toMatch(/cierre/);
    expect(profileError({ ...ok, hours: { days: [0, 0], open: '09:00', close: '19:00' } })).toMatch(/día/);
    expect(profileError({ ...ok, hours: { days: [], open: '09:00', close: '19:00' } })).toMatch(/día/);
  });
  it('rejects more than 6 questions counting the automatic ones', () => {
    const faqs = Array.from({ length: 3 }, (_, i) => ({ q: `¿P${i}?`, a: 'Sí' }));
    expect(profileError({ ...ok, faqs })).toMatch(/6/); // 4 automáticas + 3
    expect(profileError({ ...ok, faqs, faqOff: ['hours'] })).toBeNull();
  });
  it('rejects phones, links and banned words in the texts', () => {
    expect(profileError({ ...ok, returns: 'escríbeme al 987 654 321' })).toMatch(/teléfonos/);
    expect(profileError({ ...ok, waTemplate: 'mira wa.me/51987' })).toMatch(/teléfonos/);
    expect(profileError({ ...ok, faqs: [{ q: '¿Hay?', a: 'vendo mi pack' }] })).toMatch(/permitidas/);
  });
});

describe('hasContact', () => {
  it('finds phones written with spaces, links and handles', () => {
    for (const t of ['9 8 7 6 5 4 3 2 1', '987-654-321', 'wa.me/51987', 'www.x.com', 'https://bit.ly/a', 'sígueme @modalucia']) expect(hasContact(t)).toBe(true);
    for (const t of ['Cambio 7 días con etiqueta', 'Delivery S/ 8.50 en Lima', 'Polos desde 2 x S/ 50']) expect(hasContact(t)).toBe(false);
  });
});

describe('storeFaqs', () => {
  const store = { yapeNumber: '987654321', plinNumber: null, pickupAddress: null, deliveryFee: '8', deliveryArea: 'Lima', shippingFee: null };
  it('builds automatic answers only from data the store has, then its own', () => {
    const p = profileOf({ returns: 'Cambio 7 días.', faqs: [{ q: '¿Por mayor?', a: 'Desde 6.' }] });
    const f = storeFaqs(store, p);
    expect(f.map((x) => x.id)).toEqual(['delivery', 'payment', 'returns', 'c0']);
    expect(f[0].a).toContain('S/ 8.00');
    expect(f[1].a).toBe('Con Yape, al separar en la app.');
    expect(storeFaqs({ ...store, deliveryFee: null }, p).map((x) => x.id)).not.toContain('delivery');
    expect(storeFaqs(store, { ...p, faqOff: ['payment'] }).map((x) => x.id)).not.toContain('payment');
  });
});

describe('orderCollections', () => {
  it('follows the seller order, hides hidden tabs and puts new ones last by size', () => {
    const counts = [{ name: 'Joggers', count: 16 }, { name: 'Polos', count: 20 }, { name: 'Gorros', count: 2 }, { name: 'Casacas', count: 12 }, { name: 'Medias', count: 5 }];
    expect(orderCollections(counts, { order: ['Casacas', 'Polos', 'Borrada'], hidden: ['Gorros'] }).map((c) => c.name)).toEqual(['Casacas', 'Polos', 'Joggers', 'Medias']);
  });
});

describe('median and TAP_KINDS', () => {
  it('computes the median and lists valid tap kinds', () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 9])).toBe(5);
    expect(median([1, 2, 3, 10])).toBe(2.5);
    expect(TAP_KINDS).toEqual(expect.arrayContaining(['whatsapp', 'faq:delivery', 'faq:c5']));
    expect(TAP_KINDS).not.toContain('faq:c6');
  });
});
