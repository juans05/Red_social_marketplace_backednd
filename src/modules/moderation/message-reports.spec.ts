import { ModerationActionType, ReportReason, ReportStatus, ReportTargetType } from '@prisma/client';
import { ModerationService, STRIKES_TO_SUSPEND } from './moderation.service';

// Mensaje m1 de beto a ana (miembros del chat). caro no es miembro.
function setup(priorStrikes = 0) {
  const writes: Record<string, any[]> = { reports: [], actions: [], deleted: [], users: [], audit: [] };
  const members = ['ana', 'beto'];
  const db: any = {
    directMessage: {
      findFirst: async ({ where }: any) =>
        where.id === 'm1' && where.senderId.not !== 'beto' && members.includes(where.conversation.members.some.userId) ? { id: 'm1' } : null,
      findUnique: async ({ where }: any) => (where.id === 'm1' ? { id: 'm1', body: 'insulto', senderId: 'beto' } : null),
      delete: async (a: any) => writes.deleted.push(a.where.id),
    },
    report: {
      create: async ({ data }: any) => writes.reports.push(data),
      updateMany: async (a: any) => (writes.reports.push(a.data), { count: 1 }),
    },
    moderationAction: {
      create: async ({ data }: any) => writes.actions.push(data),
      count: async () => priorStrikes + writes.actions.filter((a) => a.action === ModerationActionType.WARN).length,
    },
    user: { update: async ({ data }: any) => writes.users.push(data) },
    userSession: { updateMany: async () => ({ count: 1 }) },
    auditLog: { create: async ({ data }: any) => writes.audit.push(data) },
  };
  db.$transaction = (fn: any) => fn(db);
  return { writes, svc: new ModerationService(db, {} as any, {} as any) };
}
const report = (reason: ReportReason = ReportReason.HARASSMENT) => ({ targetType: ReportTargetType.DIRECT_MESSAGE, targetId: 'm1', reason });

describe('Direct message reports', () => {
  it('only the recipient can report, without needing a verified email, and never for copyright', async () => {
    const { svc, writes } = setup();
    await expect(svc.report({ id: 'ana', emailVerifiedAt: null } as any, report())).resolves.toEqual({ message: 'Gracias. Revisaremos la denuncia' });
    expect(writes.reports[0]).toMatchObject({ reporterId: 'ana', targetType: ReportTargetType.DIRECT_MESSAGE, targetId: 'm1' });
    await expect(svc.report({ id: 'beto' } as any, report())).rejects.toMatchObject({ status: 404 }); // su propio mensaje
    await expect(svc.report({ id: 'caro' } as any, report())).rejects.toMatchObject({ status: 404 }); // no es del chat
    await expect(svc.report({ id: 'ana' } as any, report(ReportReason.COPYRIGHT))).rejects.toMatchObject({ status: 400 });
  });

  it('removing deletes the message, keeps the text in the audit log and adds a strike that can suspend', async () => {
    const { svc, writes } = setup(STRIKES_TO_SUSPEND - 1);
    await expect(svc.resolveMessage('mod', 'm1', true, '1.1.1.1')).resolves.toEqual({ id: 'm1', removed: true, senderSuspended: true });
    expect(writes.deleted).toEqual(['m1']);
    expect(writes.reports[0]).toMatchObject({ status: ReportStatus.ACTIONED });
    expect(writes.actions[0]).toMatchObject({ targetUserId: 'beto', messageId: 'm1', action: ModerationActionType.WARN });
    expect(writes.audit[0].before).toEqual({ body: 'insulto', senderId: 'beto' });
  });

  it('dismissing keeps the message and adds no strike', async () => {
    const { svc, writes } = setup();
    await svc.resolveMessage('mod', 'm1', false, '1.1.1.1');
    expect(writes.deleted).toEqual([]);
    expect(writes.actions).toEqual([]);
    expect(writes.reports[0]).toMatchObject({ status: ReportStatus.DISMISSED });
  });
});
