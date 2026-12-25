// Reglas de la publicidad. Montos en soles enteros.
export const MIN_PRICE = 20;
export const MAX_PRICE = 5000;
export const MAX_CREATORS = 10;
export const MAX_DEPOSIT = 50000;
export const HOURS = [1, 2, 3]; // 3 = 3 horas a más
export const MAX_AGENDA = 3; // campañas aceptadas y por hacer, por creador
export const ANSWER_HOURS = 24;
export const DEPOSIT_HOLD_HOURS = 48; // el precio se guarda mientras se confirma el depósito (un día hábil)
export const MAX_DAYS_AHEAD = 60;
export const CREATOR_SHARE = 0.9;
export const KINDS = ['LIVE', 'SHORT', 'MENTION'] as const;
export type Kind = (typeof KINDS)[number];
export const REVIEW_HOURS = 48;
export const GIVE_UP_HOURS = 72; // sin entregar tanto después de la fecha: se cancela y el dinero vuelve
export const SHORT_DAYS = 7;
// Pago por interacción: S/ 5 + S/ 0,30 por quien mira + S/ 1 por persona que separa en 5 minutos, con tope.
export const MENTION_WINDOW_MIN = 5;
export const MENTIONS_PER_HOUR = 4;
export const MENTION_GAP_MIN = 15;

export const mentionCents = (cap: number, viewers: number, taps: number) => Math.min(cap * 100, 500 + 30 * viewers + 100 * taps);
export const reserveFor = (kind: Kind, price: number, hours: number) => (kind === 'MENTION' ? price * MENTIONS_PER_HOUR * hours : price);
/** 90 % de lo pagado, en puntos de S/ 0,05 (céntimos × 0,9 ÷ 5). */
export const creatorPoints = (cents: number) => Math.floor((cents * 9) / 50);

export const creatorGets = (price: number) => Math.round(price * CREATOR_SHARE * 100) / 100;

/** Saldo libre = depositado y confirmado − separado en tratos cerrados − ofrecido y aún sin responder. */
export const available = (deposited: number, committed: number) => deposited - committed;

/** Por qué no sirve esa fecha y hora para el LIVE, o null. `taken` = los LIVE ya aceptados por el creador. */
export function liveAtError(liveAt: Date, hours: number, taken: { liveAt: Date; hours: number }[], now = new Date()): string | null {
  const t = liveAt.getTime();
  if (!(t > now.getTime())) return 'Elige una fecha y hora futura';
  if (t > now.getTime() + MAX_DAYS_AHEAD * 86_400_000) return `La fecha puede ser hasta dentro de ${MAX_DAYS_AHEAD} días`;
  if (taken.length >= MAX_AGENDA) return `Ya tienes ${MAX_AGENDA} campañas agendadas. Termina una antes de aceptar otra`;
  const h = 3_600_000;
  // Un short no ocupa horario (hours = 0): cuenta para el máximo, pero no choca.
  if (taken.some((x) => hours && x.hours && t < x.liveAt.getTime() + x.hours * h && x.liveAt.getTime() < t + hours * h)) return 'Ya tienes un LIVE de publicidad a esa hora';
  return null;
}
