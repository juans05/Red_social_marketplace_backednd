// La página de la tienda: lo que la vendedora configura (perfil, color) y lo que se arma solo (preguntas, pestañas).
// Funciones puras: el servicio las usa al guardar y al mostrar la tienda.
import { BLOCKED_COMMENT_MESSAGE, blockedComment } from '../../common/content-filter';

export const DEFAULT_COLOR = '#D6006A'; // fucsia Ventigo para letra blanca

const channel = (h: string, i: number) => {
  const v = parseInt(h.slice(i, i + 2), 16) / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
/** Contraste de la letra blanca sobre [hex] (#RRGGBB), de 1 a 21. */
export const contrastWithWhite = (hex: string) => 1.05 / (0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5) + 0.05);

/** El color tal cual si la letra blanca se lee (4.5:1); si no, se oscurece lo justo. */
export function readableColor(hex: string): string {
  let out = hex.toUpperCase();
  let rgb = [1, 3, 5].map((i) => parseInt(out.slice(i, i + 2), 16));
  for (let k = 0; k < 40 && contrastWithWhite(out) < 4.5; k++) {
    rgb = rgb.map((v) => Math.round(v * 0.95));
    out = '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
  }
  return out;
}

export const AUTO_FAQS = ['delivery', 'payment', 'returns', 'hours'] as const;
export type AutoFaq = (typeof AUTO_FAQS)[number];
export const MAX_FAQS = 6;
export const TAP_KINDS = ['whatsapp', ...AUTO_FAQS.map((k) => `faq:${k}`), ...Array.from({ length: MAX_FAQS }, (_, i) => `faq:c${i}`)];
export const SHOW_KEYS = ['badges', 'live', 'featured', 'faq', 'hours', 'followers', 'owner'] as const;

export type StoreHours = { days: number[]; open: string; close: string };
export type StoreProfile = {
  show: Record<(typeof SHOW_KEYS)[number], boolean>;
  hours: StoreHours | null;
  returns: string | null;
  faqOff: AutoFaq[];
  faqs: { q: string; a: string }[];
  tabs: { order: string[]; hidden: string[] };
  waTemplate: string | null;
};

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, max) : null);
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : []);

/** El perfil guardado (o nada, en una tienda vieja) con los valores por defecto. Lo que no tiene la forma esperada se descarta. */
export function profileOf(json: unknown): StoreProfile {
  const j = obj(json), show = obj(j.show), h = obj(j.hours), tabs = obj(j.tabs);
  const hours = Array.isArray(h.days) && h.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) && HHMM.test(String(h.open)) && HHMM.test(String(h.close))
    ? { days: h.days as number[], open: h.open as string, close: h.close as string }
    : null;
  return {
    show: Object.fromEntries(SHOW_KEYS.map((k) => [k, typeof show[k] === 'boolean' ? show[k] : k !== 'owner'])) as StoreProfile['show'],
    hours,
    returns: text(j.returns, 200),
    faqOff: AUTO_FAQS.filter((k) => strings(j.faqOff).includes(k)),
    faqs: (Array.isArray(j.faqs) ? j.faqs : []).map((f) => ({ q: text(obj(f).q, 60), a: text(obj(f).a, 200) })).filter((f): f is { q: string; a: string } => !!f.q && !!f.a),
    tabs: { order: strings(tabs.order), hidden: strings(tabs.hidden) },
    waTemplate: text(j.waTemplate, 160),
  };
}

/** URL, wa.me, @usuario o un número de 9 dígitos o más (aunque lo escriban con espacios o guiones). */
export const hasContact = (t: string) =>
  /(https?:\/\/|www\.|wa\.me|bit\.ly|\b[\w-]+\.(com|pe|net|org|link)\b)/i.test(t) || /(^|\s)@[\w.]{3,}/.test(t) || /\d(?:[\s.\-]*\d){8,}/.test(t);

/** El primer problema del perfil, en palabras de la vendedora, o null si se puede guardar. */
export function profileError(p: StoreProfile): string | null {
  if (p.hours) {
    if (!p.hours.days.length || new Set(p.hours.days).size !== p.hours.days.length) return 'Elige al menos un día, sin repetir';
    if (p.hours.open >= p.hours.close) return 'La hora de cierre debe ser después de la de apertura';
  }
  if (AUTO_FAQS.length - p.faqOff.length + p.faqs.length > MAX_FAQS) return `Puedes tener hasta ${MAX_FAQS} preguntas: apaga o quita alguna`;
  const texts = [p.returns, p.waTemplate, ...p.faqs.flatMap((f) => [f.q, f.a])].filter((t): t is string => !!t);
  if (texts.some(hasContact)) return 'Los textos de tu tienda no pueden tener enlaces ni teléfonos: el comprador te escribe con el botón de WhatsApp';
  if (texts.some(blockedComment)) return BLOCKED_COMMENT_MESSAGE;
  return null;
}

type FaqStore = { yapeNumber: string | null; plinNumber: string | null; pickupAddress: string | null; deliveryFee: unknown; deliveryArea: string | null; shippingFee: unknown };
const money = (v: unknown) => (Number(v) === 0 ? 'gratis' : `S/ ${Number(v).toFixed(2)}`);
const DAYS = ['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom'];
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs.at(-1)}`);

/** Preguntas rápidas: las automáticas solo si la tienda tiene esos datos (y no las apagó), luego las suyas (c0, c1…). */
export function storeFaqs(s: FaqStore, p: StoreProfile): { id: string; q: string; a: string }[] {
  const auto: Record<AutoFaq, { q: string; a: string | null }> = {
    delivery: {
      q: '¿Hacen delivery?',
      a: (() => {
        const parts = [
          s.deliveryFee != null && `delivery en ${s.deliveryArea ?? 'su zona'}: ${money(s.deliveryFee)}`,
          s.shippingFee != null && `envío a provincia por agencia: ${money(s.shippingFee)}`,
          s.pickupAddress && 'recojo en tienda',
        ].filter((x): x is string => !!x);
        return parts.length ? `Sí. ${list(parts).replace(/^./, (c) => c.toUpperCase())}.` : null;
      })(),
    },
    payment: {
      q: '¿Cómo pago?',
      a: (() => {
        const m = [s.yapeNumber && 'Yape', s.plinNumber && 'Plin'].filter((x): x is string => !!x);
        return m.length ? `Con ${m.join(' o ')}, al separar en la app.` : null;
      })(),
    },
    returns: { q: '¿Puedo cambiar?', a: p.returns },
    hours: { q: '¿Cuándo atienden?', a: p.hours && `${list([...p.hours.days].sort().map((d) => DAYS[d]))}, de ${p.hours.open} a ${p.hours.close}.`.replace(/^./, (c) => c.toUpperCase()) },
  };
  return [
    ...AUTO_FAQS.filter((k) => !p.faqOff.includes(k) && auto[k].a).map((k) => ({ id: k, q: auto[k].q, a: auto[k].a as string })),
    ...p.faqs.map((f, i) => ({ id: `c${i}`, ...f })),
  ];
}

/** Pestañas: primero en el orden de la vendedora, sin las ocultas; las nuevas al final, de la más grande a la más chica. */
export function orderCollections(counts: { name: string; count: number }[], tabs: { order: string[]; hidden: string[] }) {
  const visible = counts.filter((c) => !tabs.hidden.includes(c.name));
  const pos = (n: string) => tabs.order.indexOf(n);
  return [
    ...visible.filter((c) => pos(c.name) >= 0).sort((a, b) => pos(a.name) - pos(b.name)),
    ...visible.filter((c) => pos(c.name) < 0).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  ];
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
