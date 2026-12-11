import { WaitlistService } from './waitlist.module';

// Prisma en memoria con lo justo para join().
function setup(existing?: any, mailFails = false) {
  let row = existing;
  const sent: string[] = [];
  const prisma = {
    waitlistEntry: {
      findUnique: async () => row,
      create: async ({ data }: any) => (row = { id: 1, confirmMailAt: new Date(), confirmedAt: null, unsubscribedAt: null, ...data }),
      update: async ({ data }: any) => (row = { ...row, ...data }),
    },
  };
  const mail = { send: async (to: string) => { if (mailFails) throw new Error('caído'); sent.push(to); } };
  const svc = new WaitlistService(prisma as any, mail as any, { get: () => 'https://api.test' } as any);
  return { svc, sent, row: () => row };
}

const dto = { email: ' Ana@Gmail.com ', role: 'BUYER' as const, consent: true };
const old = new Date(Date.now() - 2 * 3_600_000);

describe('WaitlistService.join', () => {
  it('nuevo: guarda el correo en minúsculas y manda la confirmación', async () => {
    const t = setup();
    await t.svc.join(dto);
    expect(t.row().email).toBe('ana@gmail.com');
    expect(t.sent).toEqual(['ana@gmail.com']);
  });

  it('ya confirmado: no manda otro correo ni deja que un extraño le cambie el perfil', async () => {
    const t = setup({ id: 1, email: 'ana@gmail.com', role: 'BUYER', token: 'x', confirmedAt: old, unsubscribedAt: null, confirmMailAt: old });
    await t.svc.join({ ...dto, role: 'SELLER' });
    expect(t.sent).toEqual([]);
    expect(t.row().role).toBe('BUYER');
  });

  it('sin confirmar: no reenvía antes de una hora, sí después', async () => {
    const recent = setup({ id: 1, email: 'ana@gmail.com', role: 'BUYER', token: 'x', confirmedAt: null, unsubscribedAt: null, confirmMailAt: new Date() });
    await recent.svc.join(dto);
    expect(recent.sent).toEqual([]);
    const later = setup({ id: 1, email: 'ana@gmail.com', role: 'BUYER', token: 'x', confirmedAt: null, unsubscribedAt: null, confirmMailAt: old });
    await later.svc.join(dto);
    expect(later.sent).toEqual(['ana@gmail.com']);
  });

  it('dado de baja: pide confirmación con un enlace nuevo y sigue de baja hasta que el dueño confirme', async () => {
    const off = new Date(Date.now() - 3_600_000 * 3);
    const t = setup({ id: 1, email: 'ana@gmail.com', role: 'BUYER', token: 'x', confirmedAt: old, unsubscribedAt: off, confirmMailAt: old });
    await t.svc.join(dto);
    expect(t.sent).toEqual(['ana@gmail.com']);
    expect(t.row().unsubscribedAt).toBe(off);
    expect(t.row().token).not.toBe('x');
    const spam = setup({ id: 1, email: 'ana@gmail.com', role: 'BUYER', token: 'x', confirmedAt: old, unsubscribedAt: off, confirmMailAt: new Date() });
    await spam.svc.join(dto);
    expect(spam.sent).toEqual([]); // la baja no salta el límite de un correo por hora
  });

  it('si el correo falla, avisa y deja reintentar de inmediato', async () => {
    const t = setup(undefined, true);
    await expect(t.svc.join(dto)).rejects.toThrow('No pudimos enviarte el correo');
    expect(t.row().confirmMailAt.getTime()).toBe(0);
  });
});

describe('WaitlistService.confirm', () => {
  it('confirma (y reactiva una baja) solo con el enlace, y guarda desde cuándo acepta', async () => {
    let where: any, data: any;
    const prisma = { waitlistEntry: { updateMany: async (a: any) => ((where = a.where), (data = a.data), { count: 1 }) } };
    const svc = new WaitlistService(prisma as any, {} as any, { get: () => undefined } as any);
    expect(await svc.confirm('tok')).toBe(true);
    expect(where).toEqual({ token: 'tok', OR: [{ confirmedAt: null }, { unsubscribedAt: { not: null } }] });
    expect(data).toMatchObject({ unsubscribedAt: null, confirmedAt: expect.any(Date), consentAt: expect.any(Date) });
  });
});

describe('WaitlistService.unsubscribe', () => {
  it('da de baja y cambia el enlace, así un correo viejo no reactiva', async () => {
    let a: any;
    const svc = new WaitlistService({ waitlistEntry: { updateMany: async (x: any) => ((a = x), { count: 1 }) } } as any, {} as any, { get: () => undefined } as any);
    await svc.unsubscribe('tok');
    expect(a.where).toEqual({ token: 'tok', unsubscribedAt: null });
    expect(a.data.token).toMatch(/^[0-9a-f]{48}$/);
    expect(a.data.unsubscribedAt).toBeInstanceOf(Date);
  });
});
