import { blockedComment, textFlags } from './content-filter';

describe('textFlags', () => {
  it('flags sexual and violent text, ignoring accents and tricks', () => {
    expect(textFlags('Vendo mi PACK, contenido +18')).toEqual(['TEXTO_SEXUAL']);
    expect(textFlags('mira este p0rn0')).toEqual(['TEXTO_SEXUAL']);
    expect(textFlags('video de una violación')).toEqual(['TEXTO_SEXUAL']);
    expect(textFlags('te voy a matar')).toEqual(['TEXTO_VIOLENCIA']);
    expect(textFlags('pensé en el suicidio')).toEqual(['TEXTO_AUTOLESION']);
  });

  it('leaves normal shop and copyright talk alone', () => {
    expect(textFlags('Pack de 3 polos a S/50, talla M')).toEqual([]);
    expect(textFlags('Eso es una violación de derechos de autor')).toEqual([]);
    expect(textFlags('Vestido color nude, precioso')).toEqual([]);
  });
});

describe('blockedComment', () => {
  it('blocks threats and sexual offers but not a cry for help', () => {
    expect(blockedComment('te mato')).toBe(true);
    expect(blockedComment('quiero nudes')).toBe(true);
    expect(blockedComment('a veces pienso en el suicidio')).toBe(false);
  });
});
