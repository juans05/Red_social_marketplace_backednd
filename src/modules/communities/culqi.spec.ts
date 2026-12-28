import { keyMode, paySession, readSession, seal, unseal } from './culqi';

describe('culqi', () => {
  it('cifra y descifra la llave; con otro secreto no abre', () => {
    const s = seal('a', 'sk_test_123');
    expect(s).not.toContain('sk_test');
    expect(unseal('a', s)).toBe('sk_test_123');
    expect(() => unseal('b', s)).toThrow();
  });
  it('la sesión de pago no se puede alterar y vence', () => {
    const t = paySession('a', 'u1', 'c1', 500, 0);
    expect(readSession('a', t, 1000)).toMatchObject({ u: 'u1', c: 'c1' });
    expect(readSession('b', t, 1000)).toBeNull();
    const [, mac] = t.split('.');
    const forged = `${Buffer.from(JSON.stringify({ u: 'u2', c: 'c1', e: 9e15 })).toString('base64url')}.${mac}`;
    expect(readSession('a', forged, 1000)).toBeNull();
    expect(readSession('a', t, 31 * 60_000)).toBeNull();
  });
  it('reconoce llaves de prueba y producción', () => {
    expect(keyMode('pk_test_x')).toBe('test');
    expect(keyMode('sk_live_x')).toBe('live');
    expect(keyMode('abc')).toBeNull();
  });
});
