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
type Session = { u: string; c: string; a: number; e: number };
const sign = (secret: string, body: string) => createHmac('sha256', key(secret)).update(`pay:${body}`).digest('base64url');

export function paySession(secret: string, userId: string, communityId: string, cents: number, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({ u: userId, c: communityId, a: cents, e: now + 30 * 60_000 } satisfies Session)).toString('base64url');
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

type ChargeDto = { tokenId: string; email: string; device?: string; auth3ds?: object };
/** Lo que es igual en todo cobro: quién paga, con qué token y la autenticación 3DS. */
export function culqiBody(dto: ChargeDto, u: { displayName: string | null; phone: string | null }) {
  const [first, ...rest] = (u.displayName || 'Cliente').trim().split(/\s+/);
  return {
    currency_code: 'PEN', email: dto.email, source_id: dto.tokenId,
    antifraud_details: {
      first_name: first.slice(0, 50), last_name: (rest.join(' ') || first).slice(0, 50),
      ...(u.phone && { phone_number: u.phone }), ...(dto.device && { device_finger_print_id: dto.device }),
    },
    ...(dto.auth3ds && { authentication_3DS: dto.auth3ds }),
  };
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// JSON dentro de <script>: sin "<" para que nada cierre la etiqueta.
const inline = (o: unknown) => JSON.stringify(o).replace(/</g, '\\u003c');

type PayPage = {
  pk: string | null; title: string; amount: number; email: string; chargeUrl: string; returnUrl: string;
  /** Solo en la web: qué mostrar al terminar (la app cierra su WebView sola). */
  done?: { title: string; text: string; url: string }; paid?: boolean;
};
/** Página de pago: Checkout de Culqi (tarjeta y Yape) + autenticación 3DS. */
export function payPage(cfg: PayPage) {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pagar ${esc(cfg.title)}</title>
<style>body{margin:0;font-family:system-ui,sans-serif;color:#17121C;background:#fff}#msg{padding:16px 20px;text-align:center;color:#6A6170}#msg.err{color:#B3261E}#culqi{height:max(720px,100vh)}#done{max-width:420px;margin:12vh auto 0;padding:24px;text-align:center}#done a{display:inline-block;margin-top:16px;padding:14px 24px;border-radius:12px;background:#D6006A;color:#fff;text-decoration:none;font-weight:600}</style>
</head><body>${cfg.done ? `<div id="done"${cfg.paid ? '' : ' hidden'}><h1 tabindex="-1">${esc(cfg.done.title)}</h1><p>${esc(cfg.done.text)}</p><a href="${esc(cfg.done.url)}">Volver a Ventigo</a></div>` : ''}
${cfg.paid ? '</body></html>' : `<div id="msg" role="status">Cargando el pago seguro…</div><div id="culqi"></div>
<script src="https://js.culqi.com/checkout-js"></script>
<script src="https://3ds.culqi.com"></script>
<script>
const cfg = ${inline(cfg)};
let tokenId = null, email = cfg.email, device = null, paying = false;
const msg = (t, err) => { const m = document.getElementById('msg'); m.textContent = t || ''; m.className = err ? 'err' : ''; };
const tell = (s) => { try { TapzaPay.postMessage(s); } catch (e) {} };
async function charge(auth) {
  if (paying) return;
  paying = true;
  msg('Procesando el pago…');
  try {
    const r = await fetch(cfg.chargeUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tokenId, email, device: device || undefined, auth3ds: auth || undefined }) });
    const j = await r.json().catch(() => ({}));
    if (j.status === 'PAID') {
      const done = document.getElementById('done');
      if (done) { document.getElementById('culqi').remove(); msg(''); done.hidden = false; done.querySelector('h1').focus(); }
      else msg('¡Pago aprobado!');
      return tell('PAID');
    }
    if (j.status === '3DS') {
      msg('Tu banco pide confirmar el pago');
      Culqi3DS.settings = { charge: { totalAmount: cfg.amount, returnUrl: cfg.returnUrl, currency: 'PEN' }, card: { email } };
      return Culqi3DS.initAuthentication(tokenId);
    }
    msg(j.message || 'No se pudo realizar el cobro', true);
    tell('ERROR');
  } catch (e) {
    msg('Sin conexión. Revisa tu internet y vuelve a intentarlo.', true);
  } finally {
    paying = false;
  }
}
window.addEventListener('message', (e) => {
  if (e.origin !== location.origin || !e.data) return;
  if (e.data.parameters3DS) charge(e.data.parameters3DS);
  else if (e.data.error) { msg(e.data.error, true); tell('ERROR'); }
}, false);
(async () => {
  Culqi3DS.publicKey = cfg.pk;
  Culqi3DS.options = { showModal: true, showLoading: true, showIcon: true, style: { btnColor: '#D6006A', btnTextColor: '#FFFFFF' } };
  device = await Culqi3DS.generateDevice().catch(() => null);
  const pay = new CulqiCheckout(cfg.pk, {
    settings: { title: cfg.title, currency: 'PEN', amount: cfg.amount },
    client: { email: cfg.email },
    options: { lang: 'es', installments: false, modal: false, container: '#culqi',
      paymentMethods: { tarjeta: true, yape: true, billetera: false, bancaMovil: false, agente: false, cuotealo: false }, paymentMethodsSort: ['tarjeta', 'yape'] },
    appearance: { menuType: 'sliderTop', buttonCardPayText: 'Pagar', hiddenCulqiLogo: false,
      defaultStyle: { bannerColor: '#D6006A', buttonBackground: '#D6006A', buttonTextColor: '#FFFFFF', menuColor: '#D6006A', linksColor: '#D6006A', priceColor: '#17121C' } },
  });
  pay.culqi = () => {
    if (pay.token) { tokenId = pay.token.id; email = pay.token.email || cfg.email; charge(); }
    else if (pay.error) msg(pay.error.user_message || 'Revisa los datos e inténtalo otra vez', true);
  };
  pay.open();
  msg('');
})();
</script></body></html>`}`;
}
