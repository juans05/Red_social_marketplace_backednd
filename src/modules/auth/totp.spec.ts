import { base32, seal, totp, unseal, verifyTotp } from './totp';

describe('totp', () => {
  // RFC 6238, apéndice B (SHA-1): T=59 s → 94287082; los 6 dígitos finales son 287082.
  const rfcSecret = Buffer.from('12345678901234567890');

  it('matches the RFC 6238 test vectors', () => {
    expect(totp(rfcSecret, 59_000)).toBe('287082');
    expect(totp(rfcSecret, 1_111_111_109_000)).toBe('081804');
  });

  it('accepts the adjacent window and rejects older codes or garbage', () => {
    const now = 1_111_111_109_000;
    expect(verifyTotp(rfcSecret, totp(rfcSecret, now - 30_000), now)).toBe(true);
    expect(verifyTotp(rfcSecret, totp(rfcSecret, now - 90_000), now)).toBe(false);
    expect(verifyTotp(rfcSecret, '12345', now)).toBe(false);
  });

  it('encodes base32 as authenticator apps expect', () => {
    expect(base32(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
  });

  it('round-trips the sealed secret and rejects the wrong key', () => {
    const sealed = seal(rfcSecret, 'k1');
    expect(unseal(sealed, 'k1')).toEqual(rfcSecret);
    expect(() => unseal(sealed, 'k2')).toThrow();
  });
});
