import { VideoStatus } from '@prisma/client';
import { Cap } from '../common/cap';
import { anonymousMail, complaintInboxMail, ipKey } from './mail/mail.service';
import { holdLimitReached } from './commerce/hold-limit';
import { PayoutsService } from './payouts/payouts.service';
import { AiModerationService } from './videos/ai-moderation.service';
import { VideosService } from './videos/videos.service';

describe('Cap', () => {
  it('deja pasar hasta el tope y vuelve a empezar al terminar la ventana', () => {
    const c = new Cap(2, 1000);
    expect([c.take('a', 0), c.take('a', 1), c.take('a', 2), c.take('b', 2), c.take('a', 1001)]).toEqual([true, true, false, true, true]);
  });
});

describe('correos sin sesión', () => {
  it('una sola IP no deja sin correos a las demás', () => {
    const one = Array.from({ length: 100 }, () => anonymousMail('1.1.1.1')).filter(Boolean);
    expect([one.length, anonymousMail('2.2.2.2')]).toEqual([10, true]);
  });

  it('las direcciones de un mismo /64 cuentan como una', () => {
    expect(ipKey('2001:db8:1:2::1')).toBe(ipKey('2001:db8:1:2:ffff:ffff:ffff:ffff'));
    expect(ipKey('2001:db8::1')).not.toBe(ipKey('2001:db8:0:1::1'));
    expect(ipKey('::ffff:1.2.3.4')).toBe('::ffff:1.2.3.4');
  });

  it('los avisos de reclamos tienen un máximo total', () => {
    const sent = Array.from({ length: 100 }, (_, i) => complaintInboxMail(`10.0.0.${i}`)).filter(Boolean);
    expect(sent.length).toBe(40);
  });
});

describe('publicar un video repetido', () => {
  it('no borra el archivo que ya está publicado', async () => {
    const cloudinary = { verifyUpload: async () => ({ public_id: 'pub', version: 1, bytes: 1, duration: 3 }), destroy: jest.fn() };
    const prisma = {
      video: {
        count: async ({ where }: any) => (where.mediaProviderId === 'pub' ? 1 : 0), // el publicado usa ese archivo
        findFirst: async () => ({ status: VideoStatus.READY, ownerId: 'u' }),
      },
    };
    const svc = new VideosService(prisma as any, cloudinary as any, {} as any);
    await expect(svc.create({ id: 'u', emailVerifiedAt: new Date() } as any, { publicId: 'pub' } as any)).rejects.toThrow('Ya publicaste');
    expect(cloudinary.destroy).not.toHaveBeenCalled();
  });
});

describe('separar sin pagar', () => {
  const db = (holds: number, unpaid: number, reviewing: number) =>
    ({ hold: { count: async () => holds }, orderItem: { count: async () => unpaid }, order: { count: async () => reviewing } }) as any;
  it('cuenta también lo que está en pedidos sin pagar', async () => {
    expect(await holdLimitReached(db(4, 5, 0), 'u')).toBe(false);
    expect(await holdLimitReached(db(0, 10, 0), 'u')).toBe(true);
    expect(await holdLimitReached(db(0, 0, 5), 'u')).toBe(true);
  });
});

describe('retiro con un premio anulado', () => {
  it('no se puede marcar como pagado si el saldo quedó negativo', async () => {
    const tx = {
      withdrawal: {
        findUnique: async () => ({ userId: 'u', points: 100, payableFrom: new Date(0), final: false, user: { status: 'ACTIVE' } }),
        updateMany: async () => ({ count: 1 }),
      },
    };
    const svc = new PayoutsService({ $transaction: (fn: any) => fn(tx) } as any, {} as any, {} as any);
    jest.spyOn(svc, 'points').mockResolvedValue({ total: -100 } as any);
    await expect(svc.resolve('admin', 'w1', true, 'op', '::1')).rejects.toThrow('negativo');
  });
});

describe('revisión con IA', () => {
  it('no publica si una foto dudosa que no está entre las 6 primeras es mala', async () => {
    const prisma = { video: { findUniqueOrThrow: async () => ({ mediaProviderId: 'p', durationSeconds: 30, thumbnailUrl: null }) } };
    const svc = new AiModerationService(prisma as any, { get: () => 'k' } as any) as any;
    let n = 0;
    svc.scoreFrame = async () => ({ frame: { b64: String(n), mime: 'image/jpeg', score: 1 - n++ / 100 }, scores: { sexual: 0.5 } });
    const asked: number[] = [];
    svc.claude = {};
    svc.askClaude = async (frames: unknown[]) => (asked.push(frames.length), { publish: asked.length === 1, reason: 'x' });
    expect(await svc.check('v')).toEqual(['IA_DUDOSO', 'IA: x']);
    expect(asked).toEqual([6, 4]);
  });
});
