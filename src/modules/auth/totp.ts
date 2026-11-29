import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';

// TOTP (RFC 6238, SHA-1, 6 dígitos, 30 s): compatible con Google Authenticator, Authy, 1Password.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32(buf: Buffer): string {
  let bits = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  return (bits.match(/.{1,5}/g) ?? []).map((c) => B32[parseInt(c.padEnd(5, '0'), 2)]).join('');
}

export function totp(secret: Buffer, at = Date.now()): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac('sha1', secret).update(msg).digest();
  const n = (h.readUInt32BE(h[h.length - 1] & 0xf) & 0x7fffffff) % 1_000_000;
  return n.toString().padStart(6, '0');
}

// ponytail: acepta ±1 ventana (90 s) y no bloquea la reutilización del mismo código dentro de ella.
// Guardar el último contador usado si se necesita protección anti-replay estricta.
export function verifyTotp(secret: Buffer, code: string, at = Date.now()): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  return [-1, 0, 1].some((w) => timingSafeEqual(Buffer.from(totp(secret, at + w * 30_000)), Buffer.from(code)));
}

export const newTotpSecret = () => randomBytes(20);

// El secreto se guarda cifrado (AES-256-GCM): un volcado de la BD no permite generar códigos.
const keyOf = (k: string) => createHash('sha256').update(k).digest();

export function seal(plain: Buffer, key: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyOf(key), iv);
  const data = Buffer.concat([c.update(plain), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64url')).join('.');
}

export function unseal(sealed: string, key: string): Buffer {
  const [iv, tag, data] = sealed.split('.').map((s) => Buffer.from(s, 'base64url'));
  const d = createDecipheriv('aes-256-gcm', keyOf(key), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]);
}
