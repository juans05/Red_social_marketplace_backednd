import { ChallengeStatus, Prisma } from '@prisma/client';
import { POINT_SOLES } from './gifts';

// Reglas de los retos en vivo (docs/superpowers/specs/2026-12-10-retos-design.md). Sin BD ni Nest.
/** Puntos que recibe quien cumple por cada moneda del pozo. 1 = S/ 0,05, lo mismo que un regalo. */
export const POT_POINTS_PER_COIN = 1;
export const MIN_LAUNCH = 50;
export const MIN_STAKE = 10;
export const MAX_COINS = 20_000; // por aporte: evita un error de dedo
export const ACCEPT_SECONDS = 120;
export const PLATFORM_MINUTES = 30;
export const VIEW_SECONDS = 60; // quien mira menos no cuenta en un reto de Ventigo

/** Retos cumplidos que pide cada nivel: 1 = 0, 2 = 3, 3 = 10, 4 = 25, 5 = 50. */
export const LEVELS = [0, 3, 10, 25, 50];
export const creatorLevel = (done: number) => LEVELS.filter((n) => done >= n).length;

/** Nivel del reto según su pozo: 1 básico, 2 intermedio, 3 avanzado. */
export const potLevel = (coins: number) => (coins <= 500 ? 1 : coins <= 5000 ? 2 : 3);
const NEEDS: Record<number, { followers: number; level: number }> = { 2: { followers: 100, level: 2 }, 3: { followers: 1000, level: 4 } };

/** Por qué esta persona aún no puede recibir un reto de ese nivel, o null si puede. */
export function levelError(level: number, who: { followers: number; done: number }) {
  const need = NEEDS[level];
  if (!need || (who.followers >= need.followers && creatorLevel(who.done) >= need.level)) return null;
  return `Este creador todavía no recibe retos de este nivel: necesita ${need.followers} seguidores y nivel ${need.level}`;
}

export type Tier = { viewers: number; soles: number };
/** Puntos del escalón más alto alcanzado en un reto de Ventigo. */
export const tierPoints = (tiers: Tier[], viewers: number) => Math.round(Math.max(0, ...tiers.filter((t) => viewers >= t.viewers).map((t) => t.soles)) / POINT_SOLES);

/** Reto que ocupa el LIVE: uno a la vez. */
export const OPEN = [ChallengeStatus.PENDING, ChallengeStatus.ACCEPTED];
export const CHALLENGE_SELECT = {
  id: true, status: true, text: true, pot: true, prizePoints: true, viewers: true, expiresAt: true, hostId: true, liveSessionId: true,
  launcher: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
  platform: { select: { id: true, title: true, description: true, tiers: true } },
} satisfies Prisma.ChallengeSelect;
