import { LiveStatus } from '@prisma/client';
import { LiveService } from './live.service';

describe('recordatorio de LIVE programado', () => {
  it('avisa una sola vez a seguidores y a quien transmite', async () => {
    const sent: any[] = [];
    let claimed = false;
    const live = { id: 'l1', hostId: 'h', title: 'Remate', visibility: 'PUBLIC', scheduledAt: new Date(Date.now() + 5 * 60_000) };
    const prisma = {
      liveSession: {
        findMany: async ({ where }: any) => (where.host.status.notIn.includes('BANNED') ? [live] : []), // sin ese filtro no hay aviso
        updateMany: async ({ data }: any) => (data.status === LiveStatus.CANCELLED ? { count: 0 } : { count: claimed ? 0 : 1 }),
      },
      follow: { findMany: async () => [{ followerId: 'ana' }] },
      user: { findUniqueOrThrow: async () => ({ username: 'tienda' }) },
      notification: { createMany: async ({ data }: any) => sent.push(...data) },
    };
    const service = Object.assign(Object.create(LiveService.prototype), { prisma }) as LiveService;
    await service.scheduleTick();
    claimed = true;
    await service.scheduleTick();
    expect(sent.map((n) => [n.userId, n.payload.kind, !!n.payload.mine])).toEqual([['ana', 'LIVE_REMINDER', false], ['h', 'LIVE_REMINDER', true]]);
  });
});
