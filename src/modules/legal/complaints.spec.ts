import { dueDate } from './complaints';

describe('dueDate (15 días hábiles)', () => {
  it('salta sábados y domingos', () => {
    // lunes 7-dic-2026 + 15 hábiles = lunes 28-dic-2026
    expect(dueDate(new Date(2026, 11, 7, 10)).toDateString()).toBe(new Date(2026, 11, 28, 10).toDateString());
    // viernes 11-dic-2026 + 15 hábiles = viernes 1-ene-2027
    expect(dueDate(new Date(2026, 11, 11, 10)).toDateString()).toBe(new Date(2027, 0, 1, 10).toDateString());
  });
});
