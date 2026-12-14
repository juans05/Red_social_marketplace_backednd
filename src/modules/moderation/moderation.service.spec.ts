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
    return { writes, cloudinary, svc: new ModerationService(prisma as any, cloudinary as any, {} as any) };
  }
  const dto = { reason: ReportReason.COPYRIGHT, note: 'Usa una canción sin licencia' };

  it('takes the video down, keeps the file and records a strike without suspending', async () => {
    const { writes, cloudinary, svc } = setup(0);
    await expect(svc.reject('mod', 'v1', dto, '::1')).resolves.toMatchObject({ status: VideoStatus.REJECTED, ownerSuspended: false });
    expect(writes.videos[0].data.status).toBe(VideoStatus.REJECTED);
    expect(writes.actions).toEqual([expect.objectContaining({ action: ModerationActionType.WARN, videoId: 'v1', targetUserId: 'u1' })]);
    expect(writes.users).toEqual([]);
    // Por derechos de autor el archivo se conserva para poder restaurarlo si el autor apela.
    expect(cloudinary.destroy).not.toHaveBeenCalled();
  });

  it('deletes the file when the reason is not copyright', async () => {
    const { cloudinary, svc } = setup(0);
    await svc.reject('mod', 'v1', { ...dto, reason: ReportReason.VIOLENCE }, '::1');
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

describe('ModerationService LIVE y productos', () => {
  function setup() {
    const writes: Record<string, any[]> = { reports: [], products: [], actions: [], notifications: [] };
    const db: any = {
      liveSession: { findUnique: async () => ({ hostId: 'host' }) },
      product: { findFirst: async () => ({ store: { ownerId: 'host' } }), findUnique: async () => ({ store: { ownerId: 'host' } }), update: async (a: any) => writes.products.push(a) },
      report: { create: async (a: any) => writes.reports.push(a.data), updateMany: async () => ({ count: 2 }) },
      moderationAction: { create: async ({ data }: any) => writes.actions.push(data), count: async () => 1 },
      notification: { create: async ({ data }: any) => writes.notifications.push(data) },
      auditLog: { create: async () => ({}) },
    };
    db.$transaction = (fn: any) => fn(db);
    const live = { end: jest.fn() };
    return { writes, live, svc: new ModerationService(db, {} as any, live as any) };
  }
  const viewer = { id: 'viewer', emailVerifiedAt: new Date() } as any;

  it('anyone can flag music in a LIVE without being the rights holder; nothing is cut until a moderator decides', async () => {
    const { writes, live, svc } = setup();
    await svc.report(viewer, { targetType: 'LIVE', targetId: 'l1', reason: ReportReason.COPYRIGHT, details: 'Suena Gasolina de fondo' } as any);
    expect(writes.reports[0]).toMatchObject({ targetType: 'LIVE', targetId: 'l1', reason: ReportReason.COPYRIGHT });
    expect(live.end).not.toHaveBeenCalled();
  });

  it('the owner cannot report their own LIVE', async () => {
    const { svc } = setup();
    await expect(svc.report({ ...viewer, id: 'host' }, { targetType: 'LIVE', targetId: 'l1', reason: ReportReason.COPYRIGHT } as any)).rejects.toThrow('propio');
  });

  it('removing a reported LIVE ends it and gives the host a strike', async () => {
    const { writes, live, svc } = setup();
    await svc.resolveListing('mod', 'LIVE', 'l1', { remove: true, reason: ReportReason.COPYRIGHT, note: 'Música con derechos de fondo' }, '::1');
    expect(writes.actions[0]).toMatchObject({ action: ModerationActionType.WARN, targetUserId: 'host', liveSessionId: 'l1' });
    expect(writes.notifications[0].payload).toMatchObject({ liveId: 'l1', decision: 'REJECTED' });
    expect(live.end).toHaveBeenCalledWith('host', 'l1', expect.stringContaining('moderación'));
  });

  it("a team member's store LIVE: the strike goes to the store owner, the presenter is only told", async () => {
    const { writes, live, svc } = setup();
    (svc as any).prisma.liveSession.findUnique = async () => ({ hostId: 'pres', store: { ownerId: 'duena' } });
    await svc.resolveListing('mod', 'LIVE', 'l1', { remove: true, reason: ReportReason.COPYRIGHT, note: 'Música con derechos' }, '::1');
    expect(writes.actions.map((x) => x.targetUserId)).toEqual(['duena']);
    expect(writes.notifications.map((n) => [n.userId, n.payload.strike ?? false])).toEqual([['duena', true], ['pres', false]]);
    expect(live.end).toHaveBeenCalledWith('pres', 'l1', expect.stringContaining('moderación'));
  });

  it('removing a reported product archives it; dismissing leaves it alone', async () => {
    const { writes, svc } = setup();
    await svc.resolveListing('mod', 'PRODUCT', 'p1', { remove: true, reason: ReportReason.ILLEGAL_GOODS, note: 'Réplica de marca' }, '::1');
    expect(writes.products[0]).toMatchObject({ where: { id: 'p1' }, data: { status: 'ARCHIVED' } });
    const second = setup();
    await second.svc.resolveListing('mod', 'PRODUCT', 'p1', { remove: false }, '::1');
    expect(second.writes.products).toEqual([]);
    expect(second.writes.actions).toEqual([]);
  });
});
