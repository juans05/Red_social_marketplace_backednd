import { ModerationActionType, ReportReason, UserStatus, VideoStatus } from '@prisma/client';
import { contentFlags } from '../videos/videos.service';
import { ModerationService, STRIKES_TO_SUSPEND } from './moderation.service';

describe('contentFlags', () => {
  it('flags links and phrases typical of reposted content, and leaves normal captions alone', () => {
    expect(contentFlags('Mira mi tienda en www.ofertas.pe')).toEqual(['TEXTO_CON_ENLACE']);
    expect(contentFlags('Película completa en HD')).toEqual(['POSIBLE_CONTENIDO_AJENO']);
    expect(contentFlags('no copyright intended, créditos a su autor')).toEqual(['POSIBLE_CONTENIDO_AJENO']);
    expect(contentFlags('', ['fullmovie'])).toEqual(['POSIBLE_CONTENIDO_AJENO']); // también revisa etiquetas
    expect(contentFlags('Probándome la casaca nueva', ['moda'])).toEqual([]);
  });
});

describe('ModerationService.reject', () => {
  // Transacción simulada: guarda lo que se escribe para comprobar strikes y suspensión.
  function setup(priorStrikes: number) {
    const writes: Record<string, any[]> = { actions: [], users: [], sessions: [], videos: [] };
    const tx = {
      video: {
        findFirst: async () => ({ id: 'v1', ownerId: 'u1', status: VideoStatus.READY, mediaProviderId: 'liveza/dev/video/u1/a', thumbnailUrl: null }),
        updateMany: async (a: any) => (writes.videos.push(a), { count: 1 }),
      },
      report: { updateMany: async () => ({ count: 1 }) },
      moderationAction: {
        create: async ({ data }: any) => writes.actions.push(data),
        count: async () => priorStrikes + writes.actions.filter((a) => a.action === ModerationActionType.WARN).length,
      },
      user: { update: async ({ data }: any) => writes.users.push(data) },
      userSession: { updateMany: async (a: any) => (writes.sessions.push(a), { count: 2 }) },
      auditLog: { create: async () => ({}) },
      notification: { create: async () => ({}) },
    };
    const prisma = { $transaction: (fn: any) => fn(tx) };
    const cloudinary = { destroy: jest.fn(), publicIdFromUrl: () => undefined };
    return { writes, cloudinary, svc: new ModerationService(prisma as any, cloudinary as any) };
  }
  const dto = { reason: ReportReason.COPYRIGHT, note: 'Usa una canción sin licencia' };

  it('takes the video down, deletes the file and records a strike without suspending', async () => {
    const { writes, cloudinary, svc } = setup(0);
    await expect(svc.reject('mod', 'v1', dto, '::1')).resolves.toMatchObject({ status: VideoStatus.REJECTED, ownerSuspended: false });
    expect(writes.videos[0].data.status).toBe(VideoStatus.REJECTED);
    expect(writes.actions).toEqual([expect.objectContaining({ action: ModerationActionType.WARN, videoId: 'v1', targetUserId: 'u1' })]);
    expect(writes.users).toEqual([]);
    expect(cloudinary.destroy).toHaveBeenCalledWith('video', 'liveza/dev/video/u1/a');
  });

  it(`suspends the account and closes its sessions on strike number ${STRIKES_TO_SUSPEND}`, async () => {
    const { writes, svc } = setup(STRIKES_TO_SUSPEND - 1);
    await expect(svc.reject('mod', 'v1', dto, '::1')).resolves.toMatchObject({ ownerSuspended: true });
    expect(writes.users).toEqual([{ status: UserStatus.SUSPENDED }]);
    expect(writes.sessions).toHaveLength(1);
    expect(writes.actions.map((a) => a.action)).toEqual([ModerationActionType.WARN, ModerationActionType.SUSPEND]);
  });

  it('can reject without a strike', async () => {
    const { writes, svc } = setup(STRIKES_TO_SUSPEND - 1);
    await svc.reject('mod', 'v1', { ...dto, strike: false }, '::1');
    expect(writes.actions).toEqual([]);
    expect(writes.users).toEqual([]);
  });
});
