import { matchOption, parseHoldIntent } from './intent';

describe('parseHoldIntent', () => {
  it.each([
    ['lo quiero', {}],
    ['Lo quiero!!', {}],
    ['LO QUIERO 3', { code: 3 }],
    ['mío', {}],
    ['mio talla M', { option: 'm' }],
    ['separo 12 rojo', { code: 12, option: 'rojo' }],
    ['3', { code: 3 }],
    ['#3 M', { code: 3, option: 'm' }],
    ['lo quiero en rojo m', { option: 'rojo m' }],
    ['lo kiero', {}],
    ['3 xl', { code: 3, option: 'xl' }],
  ])('«%s» separa', (text, want) => expect(parseHoldIntent(text)).toEqual(want));

  it.each([
    'no lo quiero',
    '¿lo quiero en rojo?',
    'lo quiero pero en otro color que sea más claro',
    'quiero ver el polo',
    'hola',
    '3000 soles es mucho',
    'miooo',
    '3 soles es mucho',
    '2 personas',
  ])('«%s» es un comentario normal', (text) => expect(parseHoldIntent(text)).toBeNull());

  it('con palabra propia separa con esa y ya no con las de siempre', () => {
    expect(parseHoldIntent('La llevo 3 M', 'la llevo')).toEqual({ code: 3, option: 'm' });
    expect(parseHoldIntent('yó', 'Yo')).toEqual({});
    expect(parseHoldIntent('mío', 'la llevo')).toBeNull();
    expect(parseHoldIntent('3', 'la llevo')).toEqual({ code: 3 }); // el número sigue sirviendo
    expect(parseHoldIntent('no la llevo', 'la llevo')).toBeNull();
  });
});

describe('matchOption', () => {
  const opts = ['Rojo / M', 'Rojo / L', 'Azul / M'];
  it('elige la única opción que calza', () => {
    expect(matchOption('rojo m', opts)).toBe('Rojo / M');
    expect(matchOption('l', opts)).toBe('Rojo / L');
    expect(matchOption('M', ['S', 'M', 'L'])).toBe('M');
  });
  it('si calza más de una o ninguna, hay que preguntar', () => {
    expect(matchOption('m', opts)).toBeNull();
    expect(matchOption('verde', opts)).toBeNull();
    expect(matchOption(undefined, opts)).toBeNull();
  });
});
