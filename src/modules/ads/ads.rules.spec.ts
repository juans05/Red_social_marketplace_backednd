import { available, creatorGets, creatorPoints, liveAtError, mentionCents, reserveFor } from './ads.rules';

const now = new Date('2026-12-24T12:00:00Z');
const at = (h: number) => new Date(now.getTime() + h * 3_600_000);

describe('reglas de publicidad', () => {
  it('el creador recibe el 90 %', () => {
    expect([creatorGets(110), creatorGets(140), creatorGets(25)]).toEqual([99, 126, 22.5]);
  });

  it('el saldo libre descuenta lo comprometido (ejemplo: faltan S/ 30)', () => {
    const libre = available(220, 220);
    expect(140 - 110 - libre).toBe(30);
  });

  it('paga cada anuncio por interacción con tope', () => {
    expect(mentionCents(60, 100, 0)).toBe(3500); // 5 + 30
    expect(mentionCents(60, 100, 18)).toBe(5300);
    expect(mentionCents(60, 500, 50)).toBe(6000);
    expect(reserveFor('MENTION', 60, 2)).toBe(480);
    expect(reserveFor('LIVE', 110, 2)).toBe(110);
  });

  it('convierte lo pagado en puntos (S/ 110 → S/ 99 para el creador)', () => {
    expect(creatorPoints(11000) * 0.05).toBeCloseTo(99);
    expect(creatorPoints(17400) * 0.05).toBeCloseTo(156.6);
    expect(creatorPoints(1)).toBe(0);
  });

  it('rechaza fechas pasadas, lejanas, choques y agenda llena', () => {
    expect(liveAtError(at(-1), 1, [], now)).toContain('futura');
    expect(liveAtError(new Date('x'), 1, [], now)).toContain('futura');
    expect(liveAtError(at(24 * 61), 1, [], now)).toContain('60 días');
    expect(liveAtError(at(10), 2, [{ liveAt: at(11), hours: 1 }], now)).toContain('a esa hora');
    expect(liveAtError(at(12), 1, [{ liveAt: at(11), hours: 1 }], now)).toBeNull();
    expect(liveAtError(at(100), 1, [1, 2, 3].map((d) => ({ liveAt: at(d * 24), hours: 1 })), now)).toContain('3 campañas');
  });
});
