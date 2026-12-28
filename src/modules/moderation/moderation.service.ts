import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import {
  ModerationActionType, NotificationType, Prisma, ProductStatus, ReportReason, ReportStatus, ReportTargetType, UserStatus, VideoStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CloudinaryService } from '../media/cloudinary.service';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { ApproveDto, CreateReportDto, RejectDto, ResolveReportDto } from './dto';
import { TRIAL_HOURS } from '../videos/feed.service';
import { LiveService } from '../live/live.service';

export type ListingType = typeof ReportTargetType.LIVE | typeof ReportTargetType.PRODUCT;

import { STRIKES_TO_SUSPEND, STRIKE_WINDOW_DAYS } from './strikes';
export { STRIKES_TO_SUSPEND, STRIKE_WINDOW_DAYS };
export const REPORTS_TO_HIDE = 3; // denuncias distintas que ocultan un video hasta revisarlo
export const COPYRIGHT_CLAIMS_PER_DAY = 5; // freno a denuncias falsas en masa
export const INSTANT_HIDES_PER_DAY = 3; // pasado esto, las denuncias de la misma persona ya no ocultan solas
// Motivos graves: basta una denuncia para ocultar el video mientras se revisa.
const HIDE_ON_FIRST_REPORT: ReportReason[] = [ReportReason.COPYRIGHT, ReportReason.MINOR_SAFETY, ReportReason.SEXUAL_CONTENT];
const OPEN = [ReportStatus.OPEN, ReportStatus.IN_REVIEW];

@Injectable()
export class ModerationService {
  constructor(private readonly prisma: PrismaService, private readonly cloudinary: CloudinaryService, private readonly live: LiveService) {}

  async report(user: AuthUser, dto: CreateReportDto) {
    if (dto.targetType === ReportTargetType.DIRECT_MESSAGE) return this.reportMessage(user.id, dto);
    if (dto.targetType === ReportTargetType.LIVE || dto.targetType === ReportTargetType.PRODUCT || dto.targetType === ReportTargetType.CHALLENGE) return this.reportListing(user, dto);
    // Cuentas verificadas: una denuncia puede ocultar contenido, no se permite desde cuentas desechables.
    if (!user.emailVerifiedAt) throw new ForbiddenException({ code: 'EMAIL_NOT_VERIFIED', message: 'Verifica tu correo para denunciar' });
    const video = await this.prisma.video.findFirst({
      where: { id: dto.targetId, deletedAt: null, status: { in: [VideoStatus.READY, VideoStatus.PENDING_REVIEW] } },
      select: { id: true, ownerId: true },
    });
    if (!video) throw new NotFoundException('Video no disponible');
    if (video.ownerId === user.id) throw new BadRequestException('No puedes denunciar tu propio video');
    if (dto.reason === ReportReason.COPYRIGHT) {
      const today = await this.prisma.report.count({
        where: { reporterId: user.id, reason: ReportReason.COPYRIGHT, createdAt: { gt: new Date(Date.now() - 86_400_000) } },
      });
      if (today >= COPYRIGHT_CLAIMS_PER_DAY) {
        throw new HttpException({ code: 'REPORT_LIMIT', message: 'Alcanzaste el límite diario de denuncias por derechos de autor' }, HttpStatus.TOO_MANY_REQUESTS);
      }
    }
    try {
      await this.prisma.report.create({
        data: {
          reporterId: user.id, targetType: ReportTargetType.VIDEO, targetId: video.id, reason: dto.reason, details: dto.details,
          ...(dto.reason === ReportReason.COPYRIGHT && { copyrightClaim: { ...dto.copyrightClaim, declaredAt: new Date().toISOString() } }),
        },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new BadRequestException('Ya denunciaste este video');
      throw e;
    }
    const open = await this.prisma.report.count({ where: { targetType: ReportTargetType.VIDEO, targetId: video.id, status: { in: OPEN } } });
    const instant = HIDE_ON_FIRST_REPORT.includes(dto.reason) && (await this.prisma.report.count({
      where: { reporterId: user.id, targetType: ReportTargetType.VIDEO, reason: { in: HIDE_ON_FIRST_REPORT }, createdAt: { gt: new Date(Date.now() - 86_400_000) } },
    })) <= (dto.reason === ReportReason.COPYRIGHT ? COPYRIGHT_CLAIMS_PER_DAY : INSTANT_HIDES_PER_DAY);
    if (instant || open >= REPORTS_TO_HIDE) {
      await this.prisma.video.updateMany({ where: { id: video.id, status: VideoStatus.READY }, data: { status: VideoStatus.PENDING_REVIEW } });
    } else {
      // Denunciado en su periodo de prueba: no llega a «Para ti» hasta que moderación lo revise.
      await this.prisma.video.updateMany({
        where: { id: video.id, reviewedAt: null, createdAt: { gt: new Date(Date.now() - TRIAL_HOURS * 3_600_000) } },
        data: { limited: true },
      });
    }
    // Misma respuesta siempre: quien denuncia no sabe si el video se ocultó.
    return { message: 'Gracias. Revisaremos la denuncia' };
  }

  // Cola de revisión: lo denunciado primero, luego lo que espera aprobación y al final lo ya publicado
  // que nadie revisó todavía (se aprueba para sacarlo de la cola o se retira).
  async queue() {
    const reported = await this.prisma.report.findMany({ where: { targetType: ReportTargetType.VIDEO, status: { in: OPEN } }, select: { targetId: true }, take: 500 });
    const videos = await this.prisma.video.findMany({
      where: { OR: [
        { deletedAt: null, OR: [{ status: VideoStatus.PENDING_REVIEW }, { status: VideoStatus.READY, reviewedAt: null }] },
        // Borrados por su autor mientras esperaban revisión o con denuncias: igual hay que decidir.
        { deletedAt: { not: null }, OR: [{ status: VideoStatus.PENDING_REVIEW }, { status: VideoStatus.READY, reviewedAt: null, id: { in: reported.map((r) => r.targetId) } }] },
      ] },
      orderBy: [{ status: 'asc' }, { createdAt: 'asc' }], // el enum ordena PENDING_REVIEW antes que READY
      take: 100,
      select: {
        id: true, status: true, caption: true, tags: true, playbackUrl: true, thumbnailUrl: true, durationSeconds: true,
        reviewFlags: true, rightsDeclaredAt: true, reviewedAt: true, createdAt: true,
        owner: { select: { id: true, username: true, displayName: true, createdAt: true } },
      },
    });
    const reports = await this.prisma.report.findMany({
      where: { targetType: ReportTargetType.VIDEO, targetId: { in: videos.map((v) => v.id) }, status: { in: OPEN } },
      select: { id: true, targetId: true, reason: true, details: true, copyrightClaim: true, createdAt: true },
    });
    const strikes = await this.strikesByUser([...new Set(videos.map((v) => v.owner.id))]);
    return videos
      .map((v) => ({ ...v, reports: reports.filter((r) => r.targetId === v.id), ownerStrikes: strikes.get(v.owner.id) ?? 0 }))
      .sort((a, b) => b.reports.length - a.reports.length);
  }

  async approve(actorId: string, id: string, dto: ApproveDto, ip: string) {
    const video = await this.prisma.$transaction(async (tx) => {
      // Condicional: si dos moderadores deciden a la vez, solo gana uno.
      // Incluye los que su autor borró mientras esperaban: aprobar solo cierra las denuncias, no los restaura.
      const unreviewed = { id, OR: [{ status: VideoStatus.PENDING_REVIEW }, { status: VideoStatus.READY, reviewedAt: null }] };
      const before = await tx.video.findFirst({ where: unreviewed, select: { status: true } });
      const { count } = await tx.video.updateMany({
        where: unreviewed,
        data: { status: VideoStatus.READY, limited: dto.limited ?? false, reviewedById: actorId, reviewedAt: new Date(), reviewNote: null },
      });
      if (!before || !count) throw new NotFoundException('El video no está pendiente de revisión');
      await tx.report.updateMany({
        where: { targetType: ReportTargetType.VIDEO, targetId: id, status: { in: OPEN } },
        data: { status: ReportStatus.DISMISSED, resolvedById: actorId, resolvedAt: new Date() },
      });
      const v = await tx.video.findUniqueOrThrow({ where: { id }, select: { id: true, ownerId: true } });
      await tx.auditLog.create({ data: { actorId, action: 'video.approve', entityType: 'video', entityId: id, after: { status: VideoStatus.READY, limited: dto.limited ?? false }, reason: dto.note, ipAddress: ip } });
      // Si ya estaba publicado no hay nada que avisar (salvo que quede limitado).
      if (before.status === VideoStatus.PENDING_REVIEW || dto.limited) {
        await tx.notification.create({ data: { userId: v.ownerId, type: NotificationType.MODERATION, payload: { videoId: id, decision: 'APPROVED', limited: dto.limited ?? false } } });
      }
      return v;
    });
    return { id: video.id, status: VideoStatus.READY, limited: dto.limited ?? false };
  }

  // Rechazar sirve para videos en revisión y para retirar uno ya publicado.
  async reject(actorId: string, id: string, dto: RejectDto, ip: string) {
    const strike = dto.strike ?? true;
    const result = await this.prisma.$transaction(async (tx) => {
      const v = await tx.video.findFirst({
        where: { id, status: { in: [VideoStatus.PENDING_REVIEW, VideoStatus.READY] } }, // aunque su autor ya lo haya borrado
        select: { id: true, ownerId: true, status: true, mediaProviderId: true, thumbnailUrl: true },
      });
      if (!v) throw new NotFoundException('Video no disponible');
      const { count } = await tx.video.updateMany({
        where: { id, status: v.status },
        data: { status: VideoStatus.REJECTED, reviewedById: actorId, reviewedAt: new Date(), reviewNote: dto.note },
      });
      if (!count) throw new NotFoundException('El video cambió de estado, vuelve a cargar la cola');
      await tx.report.updateMany({
        where: { targetType: ReportTargetType.VIDEO, targetId: id, status: { in: OPEN } },
        data: { status: ReportStatus.ACTIONED, resolvedById: actorId, resolvedAt: new Date() },
      });
      const suspended = strike ? await this.strike(tx, actorId, v.ownerId, `${dto.reason}: ${dto.note}`, { videoId: id }) : false;
      await tx.auditLog.create({
        data: {
          actorId, action: 'video.reject', entityType: 'video', entityId: id, before: { status: v.status },
          after: { status: VideoStatus.REJECTED, reason: dto.reason, strike, suspended }, reason: dto.note, ipAddress: ip,
        },
      });
      await tx.notification.create({
        data: { userId: v.ownerId, type: NotificationType.MODERATION, payload: { videoId: id, decision: 'REJECTED', reason: dto.reason, note: dto.note, strike, suspended } },
      });
      return { v, suspended };
    });
    // Se deja de distribuir el archivo; la huella y la metadata quedan en la BD para bloquear resubidas.
    // ponytail: se borra el original. Si legal exige conservar evidencia (p. ej. MINOR_SAFETY para autoridades),
    // moverlo antes a almacenamiento privado (type=private) en vez de destruirlo.
    // Por derechos de autor el archivo se conserva (ya no se muestra): si el autor demuestra que tenía permiso,
    // el short se puede restaurar. ponytail: sin purga automática; borrar los REJECTED por COPYRIGHT de más de 1 año.
    if (dto.reason === ReportReason.COPYRIGHT) return { id, status: VideoStatus.REJECTED, ownerSuspended: result.suspended };
    if (result.v.mediaProviderId) void this.cloudinary.destroy('video', result.v.mediaProviderId);
    const cover = this.cloudinary.publicIdFromUrl(result.v.thumbnailUrl);
    if (cover && cover !== result.v.mediaProviderId && !(await this.prisma.video.count({ where: { id: { not: id }, status: { not: VideoStatus.REMOVED }, thumbnailUrl: { contains: cover } } }))) {
      void this.cloudinary.destroy('image', cover);
    }
    return { id, status: VideoStatus.REJECTED, ownerSuspended: result.suspended };
  }

  // Strike al autor; al llegar a STRIKES_TO_SUSPEND en la ventana se suspende la cuenta y se cierran sus sesiones.
  private async strike(tx: Prisma.TransactionClient, actorId: string, userId: string, reason: string, ref: { videoId?: string; messageId?: string; liveSessionId?: string }) {
    await tx.moderationAction.create({ data: { actorId, targetUserId: userId, ...ref, action: ModerationActionType.WARN, reason } });
    const strikes = await tx.moderationAction.count({ where: this.strikeWhere(userId) });
    if (strikes < STRIKES_TO_SUSPEND) return false;
    await tx.user.update({ where: { id: userId }, data: { status: UserStatus.SUSPENDED } });
    await tx.userSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.moderationAction.create({
      data: { actorId, targetUserId: userId, ...ref, action: ModerationActionType.SUSPEND, reason: `${strikes} strikes en ${STRIKE_WINDOW_DAYS} días` },
    });
    return true;
  }

  // ---------- Mensajes del chat ----------

  // Solo quien recibió el mensaje puede denunciarlo. No se oculta nada: lo decide un moderador.
  private async reportMessage(userId: string, dto: CreateReportDto) {
    if (dto.reason === ReportReason.COPYRIGHT) throw new BadRequestException('Los derechos de autor se denuncian sobre videos');
    const m = await this.prisma.directMessage.findFirst({
      where: { id: dto.targetId, senderId: { not: userId }, conversation: { members: { some: { userId } } } },
      select: { id: true },
    });
    if (!m) throw new NotFoundException('Mensaje no disponible');
    try {
      await this.prisma.report.create({ data: { reporterId: userId, targetType: ReportTargetType.DIRECT_MESSAGE, targetId: m.id, reason: dto.reason, details: dto.details } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new BadRequestException('Ya denunciaste este mensaje');
      throw e;
    }
    return { message: 'Gracias. Revisaremos la denuncia' };
  }

  // Mensajes con denuncia abierta. El moderador ve solo el mensaje denunciado, no la conversación.
  async messageQueue() {
    const reports = await this.prisma.report.findMany({
      where: { targetType: ReportTargetType.DIRECT_MESSAGE, status: { in: OPEN } },
      orderBy: { createdAt: 'asc' },
      take: 200,
      select: { id: true, targetId: true, reason: true, details: true, createdAt: true, reporter: { select: { id: true, username: true } } },
    });
    const messages = await this.prisma.directMessage.findMany({
      where: { id: { in: [...new Set(reports.map((r) => r.targetId))] } },
      select: { id: true, body: true, createdAt: true, sender: { select: { id: true, username: true, displayName: true } } },
    });
    const strikes = await this.strikesByUser([...new Set(messages.map((m) => m.sender.id))]);
    return messages.map((m) => ({ ...m, reports: reports.filter((r) => r.targetId === m.id), senderStrikes: strikes.get(m.sender.id) ?? 0 }));
  }

  // remove = borrar el mensaje y sumar strike al autor; si no, se descartan las denuncias.
  async resolveMessage(actorId: string, id: string, remove: boolean, ip: string) {
    return this.prisma.$transaction(async (tx) => {
      const m = await tx.directMessage.findUnique({ where: { id }, select: { id: true, body: true, senderId: true } });
      if (!m) throw new NotFoundException('Mensaje no disponible');
      const { count } = await tx.report.updateMany({
        where: { targetType: ReportTargetType.DIRECT_MESSAGE, targetId: id, status: { in: OPEN } },
        data: { status: remove ? ReportStatus.ACTIONED : ReportStatus.DISMISSED, resolvedById: actorId, resolvedAt: new Date() },
      });
      if (!count) throw new NotFoundException('El mensaje no tiene denuncias abiertas');
      let suspended = false;
      if (remove) {
        await tx.directMessage.delete({ where: { id } });
        suspended = await this.strike(tx, actorId, m.senderId, 'Mensaje retirado por denuncia', { messageId: id });
      }
      // El texto queda en la auditoría como evidencia aunque el mensaje se borre.
      await tx.auditLog.create({
        data: {
          actorId, action: remove ? 'message.remove' : 'message.dismiss', entityType: 'direct_message', entityId: id,
          before: { body: m.body, senderId: m.senderId }, after: { removed: remove, suspended }, ipAddress: ip,
        },
      });
      return { id, removed: remove, senderSuspended: suspended };
    });
  }

  // Todo WARN es un strike (solo strike() los crea): video, mensaje, LIVE cortado o producto retirado.
  private strikeWhere(userId: string): Prisma.ModerationActionWhereInput {
    return { targetUserId: userId, action: ModerationActionType.WARN, createdAt: { gt: new Date(Date.now() - STRIKE_WINDOW_DAYS * 86_400_000) } };
  }

  // ---------- LIVE y productos ----------

  // No se oculta nada con una denuncia (cortar un LIVE por una sola sería un arma contra la competencia):
  // lo decide un moderador desde la cola.
  private async reportListing(user: AuthUser, dto: CreateReportDto) {
    if (!user.emailVerifiedAt) throw new ForbiddenException({ code: 'EMAIL_NOT_VERIFIED', message: 'Verifica tu correo para denunciar' });
    const live = dto.targetType === ReportTargetType.LIVE;
    const challenge = dto.targetType === ReportTargetType.CHALLENGE;
    const ownerId = challenge
      ? (await this.prisma.challenge.findUnique({ where: { id: dto.targetId }, select: { hostId: true } }))?.hostId
      : live
      ? (await this.prisma.liveSession.findUnique({ where: { id: dto.targetId }, select: { hostId: true } }))?.hostId
      : (await this.prisma.product.findFirst({ where: { id: dto.targetId, status: ProductStatus.ACTIVE }, select: { store: { select: { ownerId: true } } } }))?.store.ownerId;
    if (!ownerId) throw new NotFoundException(challenge ? 'Reto no disponible' : live ? 'LIVE no disponible' : 'Producto no disponible');
    if (ownerId === user.id) throw new BadRequestException('No puedes denunciar tu propio contenido');
    try {
      await this.prisma.report.create({
        data: {
          reporterId: user.id, targetType: dto.targetType, targetId: dto.targetId, reason: dto.reason, details: dto.details,
          ...(dto.copyrightClaim && { copyrightClaim: { ...dto.copyrightClaim, declaredAt: new Date().toISOString() } }),
        },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new BadRequestException('Ya lo denunciaste');
      throw e;
    }
    return { message: 'Gracias. Revisaremos la denuncia' };
  }

  // LIVE o productos con denuncias abiertas, con quién los publicó y sus strikes.
  async listingQueue(type: ListingType) {
    const reports = await this.prisma.report.findMany({
      where: { targetType: type, status: { in: OPEN } },
      orderBy: { createdAt: 'asc' },
      take: 200,
      select: { id: true, targetId: true, reason: true, details: true, copyrightClaim: true, createdAt: true, reporter: { select: { id: true, username: true } } },
    });
    const ids = [...new Set(reports.map((r) => r.targetId))];
    const owner = { select: { id: true, username: true, displayName: true } };
    const targets =
      type === ReportTargetType.LIVE
        ? (await this.prisma.liveSession.findMany({ where: { id: { in: ids } }, select: { id: true, title: true, status: true, startedAt: true, host: owner } }))
            .map(({ host, ...l }) => ({ ...l, image: null as string | null, owner: host }))
        : (await this.prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true, title: true, status: true, images: true, store: { select: { name: true, owner } } } }))
            .map(({ images, store, ...p }) => ({ ...p, image: images[0] ?? null, storeName: store.name, owner: store.owner }));
    const strikes = await this.strikesByUser([...new Set(targets.map((t) => t.owner.id))]);
    return targets.map((t) => ({ ...t, reports: reports.filter((r) => r.targetId === t.id), ownerStrikes: strikes.get(t.owner.id) ?? 0 }));
  }

  // remove: cortar el LIVE o retirar el producto y sumar strike al dueño (con 1 strike no puede hacer LIVE 90 días).
  // Como un portafolio de empresa: si el LIVE de venta lo hacía alguien del equipo, la falta es de la dueña de la tienda.
  async resolveListing(actorId: string, type: ListingType, id: string, dto: ResolveReportDto, ip: string) {
    const live = type === ReportTargetType.LIVE;
    const session = live ? await this.prisma.liveSession.findUnique({ where: { id }, select: { hostId: true, store: { select: { ownerId: true } } } }) : null;
    const ownerId = live
      ? (session?.store?.ownerId ?? session?.hostId)
      : (await this.prisma.product.findUnique({ where: { id }, select: { store: { select: { ownerId: true } } } }))?.store.ownerId;
    if (!ownerId) throw new NotFoundException(live ? 'LIVE no encontrado' : 'Producto no encontrado');
    const suspended = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.report.updateMany({
        where: { targetType: type, targetId: id, status: { in: OPEN } },
        data: { status: dto.remove ? ReportStatus.ACTIONED : ReportStatus.DISMISSED, resolvedById: actorId, resolvedAt: new Date() },
      });
      if (!count) throw new NotFoundException('No tiene denuncias abiertas');
      let suspended = false;
      if (dto.remove) {
        if (!live) await tx.product.update({ where: { id }, data: { status: ProductStatus.ARCHIVED } });
        const what = live ? `LIVE ${id}` : `producto ${id}`;
        suspended = await this.strike(tx, actorId, ownerId, `${dto.reason}: ${dto.note} (${what})`, live ? { liveSessionId: id } : {});
        await tx.notification.create({
          data: {
            userId: ownerId, type: NotificationType.MODERATION,
            payload: { [live ? 'liveId' : 'productId']: id, decision: 'REJECTED', reason: dto.reason, note: dto.note, strike: true, suspended, team: !!session && session.hostId !== ownerId },
          },
        });
        if (session && session.hostId !== ownerId) {
          // Quien presentaba se entera de que cortaron su LIVE; la falta no es suya.
          await tx.notification.create({ data: { userId: session.hostId, type: NotificationType.MODERATION, payload: { liveId: id, decision: 'REJECTED', reason: dto.reason, note: dto.note, teamLive: true } } });
        }
      }
      await tx.auditLog.create({
        data: {
          actorId, action: `${live ? 'live' : 'product'}.${dto.remove ? 'remove' : 'dismiss'}`, entityType: live ? 'live_session' : 'product', entityId: id,
          after: { removed: dto.remove, reason: dto.reason, suspended }, reason: dto.note, ipAddress: ip,
        },
      });
      return suspended;
    });
    if (dto.remove && session) await this.live.end(session.hostId, id, `Cortado por moderación: ${dto.note}`);
    return { id, removed: dto.remove, ownerSuspended: suspended };
  }

  private async strikesByUser(userIds: string[]) {
    const rows = await this.prisma.moderationAction.groupBy({
      by: ['targetUserId'], _count: true,
      where: { ...this.strikeWhere(''), targetUserId: { in: userIds } },
    });
    return new Map(rows.map((r) => [r.targetUserId!, r._count]));
  }
}
