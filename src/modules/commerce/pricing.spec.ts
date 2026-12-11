import { HOLD_CHOICES, HOLD_MINUTES, holdMinutesOf } from './pricing';

describe('holdMinutesOf', () => {
  it('usa el tiempo que eligió la tienda para su LIVE, o 30 min si no eligió o el valor no es válido', () => {
    expect(HOLD_CHOICES).toEqual([10, 15, 30, 60, 120, 1440]);
    expect(holdMinutesOf({ holdMinutes: 120 })).toBe(120);
    expect(holdMinutesOf({ holdMinutes: 1440 })).toBe(1440);
    expect(holdMinutesOf({})).toBe(HOLD_MINUTES);
    expect(holdMinutesOf(null)).toBe(30);
    expect(holdMinutesOf({ holdMinutes: 7 })).toBe(30);
    expect(holdMinutesOf({ holdMinutes: '60' })).toBe(30);
    expect(holdMinutesOf([60])).toBe(30);
  });
});
