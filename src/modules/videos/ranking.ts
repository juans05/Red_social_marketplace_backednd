// Orden de «Para ti»: popularidad que se enfría con el tiempo, empujada por lo que esta persona sigue y mira.

export type Candidate = {
  id: string; ownerId: string; categoryId: string | null; tags: string[]; createdAt: Date;
  likeCount: number; commentCount: number; shareCount: number; viewCount: number;
};

/** Categorías, etiquetas y autores con su saldo: suma lo que gusta (me gusta, guardar, ver) y resta el «No me gusta». */
export type Taste = {
  me?: string; follows: Set<string>; seen: Set<string>; disliked: Set<string>;
  categories: Map<string, number>; tags: Map<string, number>; owners: Map<string, number>;
};

export const noTaste = (): Taste => ({ follows: new Set(), seen: new Set(), disliked: new Set(), categories: new Map(), tags: new Map(), owners: new Map() });

// ponytail: pesos fijos sobre los 300 videos más nuevos. Cuando haya volumen, medir retención por video y ajustarlos.
export function score(v: Candidate, t: Taste, now: number) {
  const popular = 1 + Math.log1p(v.likeCount * 3 + v.commentCount * 4 + v.shareCount * 5 + v.viewCount * 0.2);
  const fresh = 1 / (1 + Math.max(0, now - v.createdAt.getTime()) / (48 * 3_600_000));
  const total = [...t.categories.values()].reduce((a, b) => a + Math.abs(b), 0);
  let s = popular * fresh;
  if (t.follows.has(v.ownerId)) s *= 2;
  const category = v.categoryId && total ? (t.categories.get(v.categoryId) ?? 0) / total : 0;
  s *= category >= 0 ? 1 + category : 1 / (1 - category);
  const tags = v.tags.reduce((a, x) => a + (t.tags.get(x) ?? 0), 0);
  if (tags) s *= tags > 0 ? 1.3 : 0.5;
  const owner = t.owners.get(v.ownerId) ?? 0;
  if (owner) s *= owner > 0 ? 1.5 : 0.5;
  if (t.seen.has(v.id)) s *= 0.15;
  if (v.ownerId === t.me) s *= 0.3;
  return s;
}

/** Ids de mejor a peor, sin lo marcado «No me gusta» y sin más de dos seguidos de la misma persona. */
export function rank(videos: Candidate[], t: Taste, now: number) {
  const left = videos.filter((v) => !t.disliked.has(v.id)).map((v) => ({ v, s: score(v, t, now) })).sort((a, b) => b.s - a.s).map((x) => x.v);
  const out: Candidate[] = [];
  while (left.length) {
    const [a, b] = out.slice(-2);
    const i = a && b && a.ownerId === b.ownerId ? left.findIndex((v) => v.ownerId !== a.ownerId) : 0;
    out.push(...left.splice(Math.max(i, 0), 1));
  }
  return out.map((v) => v.id);
}
