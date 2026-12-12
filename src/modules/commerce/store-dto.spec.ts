import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { AppearanceDto, StoreProfileDto, TapDto } from './dto';

const errors = (cls: any, body: object) => validateSync(plainToInstance(cls, body) as object, { whitelist: true, forbidNonWhitelisted: true }).length;
const show = { badges: true, live: true, featured: true, faq: true, hours: true, followers: true, owner: false };
const profile = { show, faqOff: [], faqs: [], tabs: { order: [], hidden: [] } };

describe('store page DTOs', () => {
  it('validates appearance: hex color, up to 3 unique featured products, null clears', () => {
    expect(errors(AppearanceDto, { themeColor: '#7c3aed', featuredProductIds: ['a', 'b', 'c'], logoPublicId: null })).toBe(0);
    expect(errors(AppearanceDto, { themeColor: 'red' })).toBe(1);
    expect(errors(AppearanceDto, { featuredProductIds: ['a', 'b', 'c', 'd'] })).toBe(1);
    expect(errors(AppearanceDto, { featuredProductIds: ['a', 'a'] })).toBe(1);
  });

  it('validates the profile shape and limits', () => {
    expect(errors(StoreProfileDto, { ...profile, hours: { days: [0, 5], open: '09:00', close: '19:00' }, returns: '  Cambio  7 días ' })).toBe(0);
    expect(errors(StoreProfileDto, { ...profile, show: { ...show, owner: 'no' } })).toBe(1);
    expect(errors(StoreProfileDto, { ...profile, hours: { days: [7], open: '9:00', close: '19:00' } })).toBe(1);
    expect(errors(StoreProfileDto, { ...profile, faqOff: ['nope'] })).toBe(1);
    expect(errors(StoreProfileDto, { ...profile, faqs: Array.from({ length: 7 }, () => ({ q: '¿?', a: 'Sí' })) })).toBe(1);
    expect(errors(StoreProfileDto, { ...profile, faqs: [{ q: 'x'.repeat(61), a: 'Sí' }] })).toBe(1);
    expect(errors(StoreProfileDto, { ...profile, extra: 1 })).toBe(1);
  });

  it('accepts only known tap kinds', () => {
    expect(errors(TapDto, { kind: 'faq:c5' })).toBe(0);
    expect(errors(TapDto, { kind: 'faq:c9' })).toBe(1);
  });
});
