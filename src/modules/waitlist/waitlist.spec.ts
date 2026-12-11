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

  it('ya confirmado: no manda otro correo, solo actualiza si compra o vende', async () => {
    const t = setup({ id: 1, email: 'ana@gmail.com', role: 'BUYER', token: 'x', confirmedAt: old, unsubscribedAt: null, confirmMailAt: old });
    await t.svc.join({ ...dto, role: 'SELLER' });
    expect(t.sent).toEqual([]);
    expect(t.row().role).toBe('SELLER');
  });

  it('sin confirmar: no reenvía antes de una hora, sí después', async () => {
    const recent = setup({ id: 1, email: 'ana@gmail.com', role: 'BUYER', token: 'x', confirmedAt: null, unsubscribedAt: null, confirmMailAt: new Date() });
    await recent.svc.join(dto);
    expect(recent.sent).toEqual([]);
    const later = setup({ id: 1, email: 'ana@gmail.com', role: 'BUYER', token: 'x', confirmedAt: null, unsubscribedAt: null, confirmMailAt: old });
    await later.svc.join(dto);
    expect(later.sent).toEqual(['ana@gmail.com']);
  });

  it('dado de baja: vuelve a pedir confirmación aunque haga menos de una hora', async () => {
    const t = setup({ id: 1, email: 'ana@gmail.com', role: 'BUYER', token: 'x', confirmedAt: old, unsubscribedAt: new Date(), confirmMailAt: new Date() });
    await t.svc.join(dto);
    expect(t.sent).toEqual(['ana@gmail.com']);
    expect(t.row().confirmedAt).toBeNull();
    expect(t.row().unsubscribedAt).toBeNull();
  });

  it('si el correo falla, avisa y deja reintentar de inmediato', async () => {
    const t = setup(undefined, true);
    await expect(t.svc.join(dto)).rejects.toThrow('No pudimos enviarte el correo');
    expect(t.row().confirmMailAt.getTime()).toBe(0);
  });
});
