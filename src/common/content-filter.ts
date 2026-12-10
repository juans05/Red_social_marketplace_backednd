// Filtro de palabras para textos que escribe la gente (pie de video, comentarios, chat del LIVE).
// Se compara sin tildes ni mayúsculas y deshaciendo trucos simples (p0rn0 → porno).
// ponytail: lista fija en código; pasar a una tabla editable desde el panel si moderación necesita cambiarla seguido.

const SEXUAL = new RegExp(
  [
    'violad[oa]s?', 'violar(la|lo|te)?', 'violacion(?!\\s+de\\s+(los\\s+|la\\s+|mis\\s+|sus\\s+)?(derechos?|copyright|privacidad|normas?|reglas?|terminos|contrato|ley))',
    'abuso\\s+sexual', 'pedofil\\w*', 'pederast\\w*', 'zoofil\\w*', 'incesto', 'porno\\w*', 'xxx+',
    'nudes', 'desnud[oa]s?', 'onlyfans', 'contenido\\s*\\+\\s*18', '\\+\\s*18\\s*contenido',
    'vendo\\s+(mi\\s+)?pack', 'pack\\s+(hot|caliente|privado|\\+\\s*18)', 'sexo\\s+(explicito|en\\s+vivo|gratis|oral|anal)',
    'kinesiologa', 'escort', 'prepago', 'loli', 'hentai',
  ].map((w) => `\\b${w}\\b`).join('|'),
  'i',
);
const VIOLENCE = /\b(gore|decapitad\w*|descuartiz\w*|sicari\w*|te\s+(voy\s+a\s+)?mat(o|ar)|matar(te|la|lo|los|las)|te\s+vamos\s+a\s+matar)\b/i;
const SELF_HARM = /\b(suicid\w*|cortarme\s+las\s+venas|matarme|autolesion\w*)\b/i;

const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e').replace(/4|@/g, 'a').replace(/5/g, 's');

/** Marcas para el moderador según el texto: TEXTO_SEXUAL, TEXTO_VIOLENCIA, TEXTO_AUTOLESION. */
export function textFlags(text = ''): string[] {
  const t = normalize(text);
  return [
    ...(SEXUAL.test(t) ? ['TEXTO_SEXUAL'] : []),
    ...(VIOLENCE.test(t) ? ['TEXTO_VIOLENCIA'] : []),
    ...(SELF_HARM.test(t) ? ['TEXTO_AUTOLESION'] : []),
  ];
}

/** Comentarios y chat: se rechaza lo sexual y las amenazas. Hablar de autolesión no se bloquea (puede ser un pedido de ayuda). */
export const blockedComment = (text: string) => textFlags(text).some((f) => f !== 'TEXTO_AUTOLESION');

export const BLOCKED_COMMENT_MESSAGE = 'Tu mensaje tiene palabras que no están permitidas en Ventigo';
