import { creatorLevel, levelError, potLevel, tierPoints } from './challenges';

describe('Reglas de los retos', () => {
  it('el nivel de quien cumple sube con los retos cumplidos', () => {
    expect([0, 2, 3, 9, 10, 24, 25, 50, 500].map(creatorLevel)).toEqual([1, 1, 2, 2, 3, 3, 4, 5, 5]);
  });

  it('los pozos grandes piden seguidores y nivel', () => {
    expect([50, 500, 501, 5000, 5001].map(potLevel)).toEqual([1, 1, 2, 2, 3]);
    expect(levelError(1, { followers: 0, done: 0 })).toBeNull();
    expect(levelError(2, { followers: 100, done: 2 })).toMatch(/todavía no recibe/);
    expect(levelError(2, { followers: 99, done: 3 })).toMatch(/todavía no recibe/);
    expect(levelError(2, { followers: 100, done: 3 })).toBeNull();
    expect(levelError(3, { followers: 1000, done: 25 })).toBeNull();
    expect(levelError(3, { followers: 1000, done: 24 })).toMatch(/todavía no recibe/);
  });

  it('un reto de Ventigo paga el escalón más alto que se alcanzó', () => {
    const tiers = [{ viewers: 100, soles: 5 }, { viewers: 500, soles: 20 }];
    expect([0, 99, 100, 499, 500, 9999].map((n) => tierPoints(tiers, n))).toEqual([0, 0, 100, 100, 400, 400]);
  });
});
