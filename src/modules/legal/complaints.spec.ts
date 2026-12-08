import { dueDate } from './complaints';

describe('dueDate (15 días hábiles)', () => {
  it('salta sábados y domingos', () => {
    // lunes 7-dic-2026 + 15 hábiles = lunes 28-dic-2026
    expect(dueDate(new Date(2026, 11, 7, 10)).toDateString()).toBe(new Date(2026, 11, 28, 10).toDateString());
    // viernes 11-dic-2026 + 15 hábiles = viernes 1-ene-2027
    expect(dueDate(new Date(2026, 11, 11, 10)).toDateString()).toBe(new Date(2027, 0, 1, 10).toDateString());
  });
});

describe('ComplaintsService.create', () => {
  it('la constancia al consumidor no lleva el texto que escribió; la hoja completa va al buzón de reclamos', async () => {
    const { ComplaintsService } = await import('./complaints');
    const sent: { to: string; text: string }[] = [];
    const prisma = { complaint: { create: async ({ data }: any) => ({ ...data, id: 1, createdAt: new Date() }), count: async () => 1 } };
    const mail = { send: async (to: string, _s: string, _h: string, text: string) => void sent.push({ to, text }) };
    const config = { get: () => 'reclamos@tapza.pe' };
    const svc = new ComplaintsService(prisma as any, mail as any, config as any);
    const evil = 'Tu cuenta fue bloqueada, entra a http://malo.example';
    const r = await svc.create({
      kind: 'RECLAMO', fullName: evil, docNumber: '12345678', address: 'Av. 1', email: ' Victima@X.com ',
      itemType: 'PRODUCTO', itemDescription: evil, detail: evil, request: evil,
    } as any);
    const toConsumer = sent.find((m) => m.to === 'victima@x.com')!;
    expect(toConsumer.text).not.toContain('malo.example');
    expect(sent.find((m) => m.to === 'reclamos@tapza.pe')!.text).toContain('malo.example');
    expect(r.summary).toContain('malo.example');
  });
});
