// «Comenta y es tuyo»: reconoce en un comentario del LIVE la intención de separar.
// Estricto a propósito: solo frases cortas que EMPIEZAN con la palabra clave (o son solo el número).
// «no lo quiero», «¿lo quiero en rojo?» o una frase larga son comentarios normales.

export type HoldIntent = { code?: number; option?: string };

const KEYWORDS = ['lo quiero', 'lo kiero', 'mio', 'separo'];
const FILLER = new Set(['talla', 'en', 'el', 'la', 'color', 'nro', 'numero', 'n']);

const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // sin tildes: «mío» = «mio»
    .replace(/[!.,;:#¡]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** `keyword`: la palabra que eligió quien transmite («la llevo», «yo»…); vacía = las de siempre. */
export function parseHoldIntent(text: string, keyword = ''): HoldIntent | null {
  if (/[?¿]/.test(text)) return null; // una pregunta no separa
  const t = normalize(text);
  const own = normalize(keyword);
  let rest: string;
  const kw = (own ? [own] : KEYWORDS).find((k) => t === k || t.startsWith(k + ' '));
  if (kw) rest = t.slice(kw.length).trim();
  else if (/^\d{1,3}( |$)/.test(t)) rest = t; // solo el número: «3» o «3 m»
  else return null;

  const words = rest.split(' ').filter((w) => w && !FILLER.has(w));
  if (words.length > 3) return null; // frase larga: es conversación, no un pedido
  // Sin palabra clave, solo «3» o «3 M»: «3 soles es mucho» o «2 personas» son conversación.
  if (!kw && (words.length > 2 || (words[1] && words[1].length > 3))) return null;
  const intent: HoldIntent = {};
  if (words[0] && /^\d{1,3}$/.test(words[0])) intent.code = Number(words.shift());
  if (words.length) intent.option = words.join(' ');
  return intent;
}

/** La opción del producto que corresponde a lo escrito («m» → «M», «rojo m» → «Rojo / M»), o null si no hay una sola. */
export function matchOption(written: string | undefined, options: string[]): string | null {
  if (!written) return null;
  if (options.includes(written)) return written; // tocó la opción en la app
  const w = normalize(written).split(/[\s/]+/).filter(Boolean);
  const parts = (o: string) => normalize(o).split(/[\s/]+/).filter(Boolean);
  const hits = options.filter((o) => {
    const p = parts(o);
    return w.every((x) => p.includes(x));
  });
  return hits.length === 1 ? hits[0] : null;
}
