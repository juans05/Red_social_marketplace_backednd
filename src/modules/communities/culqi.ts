import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// Culqi: cada dueño cobra con su propia cuenta. Aquí, lo que no depende de Nest (cifrado, sesión de pago y API).
export const CULQI_API = 'https://api.culqi.com/v2';
export const TAPZA_FEE = 0.05; // comisión de Ventigo por pago (se le cobra al dueño aparte)
export const CULQI_MIN_CENTS = 300; // Culqi 3DS no autentica montos menores a S/ 3

const key = (secret: string) => createHash('sha256').update(`culqi-keys:${secret}`).digest();

/** La llave secreta del dueño se guarda cifrada (AES-256-GCM): una copia de la BD no basta para cobrar en su nombre. */
export function seal(secret: string, plain: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(secret), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64url')).join('.');
}

export function unseal(secret: string, sealed: string) {
  const [iv, tag, enc] = sealed.split('.').map((p) => Buffer.from(p, 'base64url'));
  const d = createDecipheriv('aes-256-gcm', key(secret), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

// Sesión de pago: va en la URL de la página que abre la app. Firmada, dice quién paga qué comunidad y vence en 30 min.
type Session = { u: string; c: string; e: number };
const sign = (secret: string, body: string) => createHmac('sha256', key(secret)).update(`pay:${body}`).digest('base64url');

export function paySession(secret: string, userId: string, communityId: string, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({ u: userId, c: communityId, e: now + 30 * 60_000 } satisfies Session)).toString('base64url');
  return `${body}.${sign(secret, body)}`;
}

export function readSession(secret: string, token: string, now = Date.now()): Session | null {
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const want = Buffer.from(sign(secret, body));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString()) as Session;
    return s.e > now ? s : null;
  } catch {
    return null;
  }
}

export const keyMode = (k: string) => (/^(pk|sk)_test_/.test(k) ? 'test' : /^(pk|sk)_live_/.test(k) ? 'live' : null);

export type ChargeResult =
  | { status: 'PAID'; chargeId: string }
  | { status: '3DS' }
  | { status: 'ERROR'; message: string };

/** Cobro en la cuenta del dueño. Culqi pide 3DS respondiendo action_code REVIEW: la página autentica y se reenvía. */
export async function culqiCharge(sk: string, body: Record<string, unknown>): Promise<ChargeResult> {
  const res = await fetch(`${CULQI_API}/charges`, {
    method: 'POST',
    headers: { authorization: `Bearer ${sk}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (j.action_code === 'REVIEW') return { status: '3DS' };
  if (res.ok && j.object === 'charge' && typeof j.id === 'string') return { status: 'PAID', chargeId: j.id };
  return { status: 'ERROR', message: String(j.user_message ?? j.merchant_message ?? 'No se pudo realizar el cobro') };
}

/** Comprueba la llave secreta antes de guardarla (un error de tipeo se ve ahora y no cuando alguien quiere pagar). */
export async function culqiKeyWorks(sk: string) {
  const res = await fetch(`${CULQI_API}/charges`, { headers: { authorization: `Bearer ${sk}` } });
  return res.status !== 401 && res.status !== 403;
}
