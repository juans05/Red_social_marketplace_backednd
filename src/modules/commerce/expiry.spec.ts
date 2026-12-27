import { pushText } from '../push/push-text';
import { CommerceService } from './commerce.service';

describe('aviso de vencimiento', () => {
  it('avisa una vez por persona de su bolsa y de su pedido sin pagar', async () => {
    const sent: any[] = [];
    let claimed = false;
    const claim = async () => ({ count: claimed ? 0 : 1 });
    const prisma = {
      hold: { findMany: async () => [{ userId: 'u1' }], updateMany: claim },
      order: { findMany: async () => [{ id: 'o1', buyerId: 'u2' }], updateMany: async () => ({ count: claimed ? 0 : 1 }) },
      notification: { create: async ({ data }: any) => sent.push(data) },
    };
    const commerce = new CommerceService(prisma as never, {} as never, {} as never);
    await commerce.warnExpiring();
    claimed = true; // otra réplica (o la siguiente vuelta) ya no los toma
    await commerce.warnExpiring();
    expect(sent.map((s) => [s.userId, s.payload.kind])).toEqual([['u1', 'HOLD_EXPIRING'], ['u2', 'PAY_EXPIRING']]);
    expect(pushText('SYSTEM', sent[0].payload).title).toBe('Tu bolsa está por vencer');
  });
});
