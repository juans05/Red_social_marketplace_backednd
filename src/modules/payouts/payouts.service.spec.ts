import { UserStatus, WalletEntryType, WithdrawalStatus } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { MIN_WITHDRAW_POINTS, PayoutsService, soles } from './payouts.service';

const DAY = 86_400_000;
const OLD = new Date(Date.now() - 3 * DAY);
const ACCOUNT = { userId: 'u1', fullName: 'María Pérez', dni: '12345678', bank: 'BCP', accountNumber: '00219100123456789012', selfieDocId: 'kyc/s', createdAt: OLD, updatedAt: OLD };
const HASH = bcrypt.hashSync('Clave123', 4);

/** total: suma de todos los puntos; recent: regalos de los últimos 14 días (los que siguen en espera). */
function setup({ total = 0, recent = 0, account = ACCOUNT as typeof ACCOUNT | null, open = false, withdrawal = {} as any } = {}) {
  const writes: Record<string, any[]> = { withdrawals: [], entries: [], updates: [], notifications: [], mails: [], accounts: [] };
  const now = Date.now();
  const db: any = {
    $queryRaw: async () => [],
    user: { findUnique: async () => ({ email: 'm@x.pe' }), findUniqueOrThrow: async () => ({ passwordHash: HASH }) },
    payoutAccount: { findUnique: async () => account, findFirst: async () => null, delete: async () => ({}), upsert: async (a: any) => writes.accounts.push(a) },
    walletEntry: {
      aggregate: async ({ where }: any) =>
        where.type?.in?.includes(WalletEntryType.GIFT)
          ? { _sum: { points: recent || null }, _min: { createdAt: recent ? new Date(now - 10 * DAY) : null }, _max: { createdAt: recent ? new Date(now - 2 * DAY) : null } }
          : where.type === WalletEntryType.CHALLENGE_PRIZE
            ? { _sum: { points: null }, _min: { createdAt: null }, _max: { createdAt: null } }
            : { _sum: { points: total } },
      create: async ({ data }: any) => writes.entries.push(data),
    },
    challenge: { aggregate: async () => ({ _sum: { prizePoints: null } }) },
    withdrawal: {
      findMany: async () => [],
      findFirst: async () => (open ? { id: 'w0' } : null),
      create: async ({ data }: any) => (writes.withdrawals.push(data), { id: 'w1', ...data }),
      findUnique: async () => ({ id: 'w1', userId: 'u1', points: 8000, amount: { toFixed: () => '400.00' }, final: false, payableFrom: new Date(now - DAY), selfieDocId: 'kyc/s', user: { status: UserStatus.ACTIVE }, ...withdrawal }),
      updateMany: async (a: any) => (writes.updates.push(a), { count: 1 }),
    },
    notification: { create: async ({ data }: any) => writes.notifications.push(data) },
    auditLog: { create: async () => ({}) },
  };
  db.$transaction = (fn: any) => fn(db);
  const cloudinary = { destroy: jest.fn(), verifyUpload: jest.fn() };
  const mail = { send: jest.fn(async (to: string, subject: string) => void writes.mails.push(subject)) };
  return { writes, cloudinary, svc: new PayoutsService(db, cloudinary as any, mail as any) };
}

describe('PayoutsService', () => {
  it('cuenta los soles exactos: 7.600 puntos = S/ 380,00 (1 punto = 5 céntimos)', () => {
    expect(MIN_WITHDRAW_POINTS).toBe(7600);
    expect(soles(7600)).toBe('380.00');
    expect(soles(8251)).toBe('412.55');
  });

  it('los regalos de los últimos 14 días quedan en espera', async () => {
    const { svc } = setup({ total: 9000, recent: 1000 });
    await expect(svc.points('u1')).resolves.toMatchObject({ total: 9000, pending: 1000, available: 8000 });
  });

  it('no deja retirar menos de S/ 380 disponibles, aunque con lo que está en espera se llegue', async () => {
    const { svc, writes } = setup({ total: 9000, recent: 2000 }); // 7.000 disponibles
    await expect(svc.request('u1')).rejects.toThrow('El mínimo para retirar es S/ 380. Tienes S/ 350.00 disponibles');
    expect(writes.withdrawals).toEqual([]);
  });

  it('retira todo lo disponible, aparta los puntos y copia los datos de la cuenta', async () => {
    const { svc, writes } = setup({ total: 9000, recent: 1000 });
    await svc.request('u1');
    expect(writes.withdrawals[0]).toMatchObject({ userId: 'u1', points: 8000, amount: '400.00', final: false, bank: 'BCP', accountNumber: ACCOUNT.accountNumber });
    expect(writes.entries).toEqual([expect.objectContaining({ type: WalletEntryType.WITHDRAWAL, points: -8000 })]);
    expect(writes.mails).toEqual(['Pediste un retiro en Ventigo']); // aviso al correo por si no fue la persona
  });

  it('no deja retirar en las 48 h siguientes a registrar o cambiar la cuenta', async () => {
    const { svc, writes } = setup({ total: 9000, account: { ...ACCOUNT, updatedAt: new Date() } });
    await expect(svc.request('u1')).rejects.toThrow('Por seguridad, podrás retirar 48 horas');
    expect(writes.withdrawals).toEqual([]);
  });

  it('cambiar la cuenta exige la contraseña, y otro nombre o DNI exige otra selfie', async () => {
    const input = { fullName: 'María Pérez', dni: '12345678', bank: 'BBVA', accountNumber: '01100000000000000000' };
    await expect(setup().svc.saveAccount('u1', { ...input, password: 'robada' })).rejects.toThrow('Contraseña incorrecta');
    await expect(setup().svc.saveAccount('u1', { ...input, dni: '87654321', password: 'Clave123' })).rejects.toThrow('toma una selfie nueva');
    const ok = setup();
    await ok.svc.saveAccount('u1', { ...input, password: 'Clave123' }); // mismo titular, otro banco: sin selfie nueva
    expect(ok.writes.accounts[0].update).toMatchObject({ bank: 'BBVA', accountNumber: input.accountNumber });
    expect(ok.writes.mails).toEqual(['Cambiaste tu cuenta para cobrar en Ventigo']);
  });

  it('un retiro a la vez y solo con cuenta bancaria registrada', async () => {
    await expect(setup({ total: 9000, open: true }).svc.request('u1')).rejects.toThrow('Ya tienes un retiro en proceso');
    await expect(setup({ total: 9000, account: null }).svc.request('u1')).rejects.toThrow('Primero registra tu cuenta bancaria');
  });

  it('retiro final al eliminar la cuenta: sin mínimo, con lo que está en espera, y se paga cuando termina la espera', async () => {
    const { svc, writes } = setup({ total: 3000, recent: 1000 });
    await svc.closeAccount('u1');
    const w = writes.withdrawals[0];
    expect(w).toMatchObject({ points: 3000, amount: '150.00', final: true });
    expect(w.payableFrom.getTime()).toBeGreaterThan(Date.now() + 11 * DAY); // el último regalo cumple 14 días en 12
  });

  it('el retiro final no se salta las 48 h tras cambiar la cuenta y avisa por correo', async () => {
    const { svc, writes } = setup({ total: 3000, account: { ...ACCOUNT, updatedAt: new Date() } });
    await svc.closeAccount('u1');
    expect(writes.withdrawals[0].payableFrom.getTime()).toBeGreaterThan(Date.now() + 47 * 3_600_000);
    expect(writes.mails).toEqual(['Retiro final al eliminar tu cuenta de Ventigo']);
  });

  it('rechazar devuelve los puntos y avisa con el motivo', async () => {
    const { svc, writes } = setup();
    await svc.resolve('admin', 'w1', false, 'El CCI no es de la titular', '::1');
    expect(writes.updates[0].data).toMatchObject({ status: WithdrawalStatus.REJECTED, note: 'El CCI no es de la titular' });
    expect(writes.entries).toEqual([expect.objectContaining({ type: WalletEntryType.WITHDRAWAL_REFUND, points: 8000 })]);
    expect(writes.notifications[0].payload).toMatchObject({ kind: 'WITHDRAWAL', status: 'REJECTED', amount: '400.00' });
  });

  it('no se paga antes de que termine la espera, ni un retiro final de una cuenta que no se eliminó', async () => {
    await expect(setup({ withdrawal: { payableFrom: new Date(Date.now() + DAY) } }).svc.resolve('a', 'w1', true, 'OP-1', '::1')).rejects.toThrow('Aún no');
    await expect(setup({ withdrawal: { final: true } }).svc.resolve('a', 'w1', true, 'OP-1', '::1')).rejects.toThrow('cuenta ya está eliminada');
    const ok = setup();
    await ok.svc.resolve('a', 'w1', true, 'OP-123', '::1');
    expect(ok.writes.updates[0].data).toMatchObject({ status: WithdrawalStatus.PAID, operationNumber: 'OP-123' });
    expect(ok.writes.entries).toEqual([]); // pagar no devuelve puntos
  });
});
