import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import {
  ModerationActionType, NotificationType, Prisma, ReportReason, ReportStatus, ReportTargetType, UserStatus, VideoStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CloudinaryService } from '../media/cloudinary.service';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { ApproveDto, CreateReportDto, RejectDto } from './dto';

export const STRIKES_TO_SUSPEND = 3;
export const STRIKE_WINDOW_DAYS = 90;
export const REPORTS_TO_HIDE = 3; // denuncias distintas que ocultan un video hasta revisarlo
export const COPYRIGHT_CLAIMS_PER_DAY = 5; // freno a denuncias falsas en masa
// Motivos graves: basta una denuncia para ocultar el video mientras se revisa.
const HIDE_ON_FIRST_REPORT: ReportReason[] = [ReportReason.COPYRIGHT, ReportReason.MINOR_SAFETY, ReportReason.SEXUAL_CONTENT];
const OPEN = [ReportStatus.OPEN, ReportStatus.IN_REVIEW];

@Injectable()
export class ModerationService {
  constructor(private readonly prisma: PrismaService, private readonly cloudinary: CloudinaryService) {}

  async report(user: AuthUser, dto: CreateReportDto) {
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
    if (HIDE_ON_FIRST_REPORT.includes(dto.reason) || open >= REPORTS_TO_HIDE) {
      await this.prisma.video.updateMany({ where: { id: video.id, status: VideoStatus.READY }, data: { status: VideoStatus.PENDING_REVIEW } });
    }
    // Misma respuesta siempre: quien denuncia no sabe si el video se ocultó.
    return { message: 'Gracias. Revisaremos la denuncia' };
  }

  // Cola de revisión: primero lo denunciado (lo que más daño puede hacer), luego por antigüedad.
  async queue() {
    const videos = await this.prisma.video.findMany({
      where: { status: VideoStatus.PENDING_REVIEW, deletedAt: null },
      orderBy: { createdAt: 'asc' },
      take: 100,
      select: {
        id: true, caption: true, tags: true, playbackUrl: true, thumbnailUrl: true, durationSeconds: true,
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
      const { count } = await tx.video.updateMany({
        where: { id, status: VideoStatus.PENDING_REVIEW, deletedAt: null },
        data: { status: VideoStatus.READY, limited: dto.limited ?? false, reviewedById: actorId, reviewedAt: new Date(), reviewNote: null },
      });
      if (!count) throw new NotFoundException('El video no está pendiente de revisión');
      await tx.report.updateMany({
        where: { targetType: ReportTargetType.VIDEO, targetId: id, status: { in: OPEN } },
        data: { status: ReportStatus.DISMISSED, resolvedById: actorId, resolvedAt: new Date() },
      });
      const v = await tx.video.findUniqueOrThrow({ where: { id }, select: { id: true, ownerId: true } });
      await tx.auditLog.create({ data: { actorId, action: 'video.approve', entityType: 'video', entityId: id, after: { status: VideoStatus.READY, limited: dto.limited ?? false }, reason: dto.note, ipAddress: ip } });
      await tx.notification.create({ data: { userId: v.ownerId, type: NotificationType.MODERATION, payload: { videoId: id, decision: 'APPROVED', limited: dto.limited ?? false } } });
      return v;
    });
    return { id: video.id, status: VideoStatus.READY, limited: dto.limited ?? false };
  }

  // Rechazar sirve para videos en revisión y para retirar uno ya publicado.
  async reject(actorId: string, id: string, dto: RejectDto, ip: string) {
    const strike = dto.strike ?? true;
    const result = await this.prisma.$transaction(async (tx) => {
      const v = await tx.video.findFirst({
        where: { id, deletedAt: null, status: { in: [VideoStatus.PENDING_REVIEW, VideoStatus.READY] } },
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
      let suspended = false;
      if (strike) {
        await tx.moderationAction.create({
          data: { actorId, targetUserId: v.ownerId, videoId: id, action: ModerationActionType.WARN, reason: `${dto.reason}: ${dto.note}` },
        });
        const strikes = await tx.moderationAction.count({ where: this.strikeWhere(v.ownerId) });
        if (strikes >= STRIKES_TO_SUSPEND) {
          suspended = true;
          await tx.user.update({ where: { id: v.ownerId }, data: { status: UserStatus.SUSPENDED } });
          await tx.userSession.updateMany({ where: { userId: v.ownerId, revokedAt: null }, data: { revokedAt: new Date() } });
          await tx.moderationAction.create({
            data: { actorId, targetUserId: v.ownerId, videoId: id, action: ModerationActionType.SUSPEND, reason: `${strikes} strikes en ${STRIKE_WINDOW_DAYS} días` },
          });
        }
      }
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
    if (result.v.mediaProviderId) void this.cloudinary.destroy('video', result.v.mediaProviderId);
    const cover = this.cloudinary.publicIdFromUrl(result.v.thumbnailUrl);
    if (cover && cover !== result.v.mediaProviderId) void this.cloudinary.destroy('image', cover);
    return { id, status: VideoStatus.REJECTED, ownerSuspended: result.suspended };
  }

  private strikeWhere(userId: string): Prisma.ModerationActionWhereInput {
    return {
      targetUserId: userId, action: ModerationActionType.WARN, videoId: { not: null },
      createdAt: { gt: new Date(Date.now() - STRIKE_WINDOW_DAYS * 86_400_000) },
    };
  }

  private async strikesByUser(userIds: string[]) {
    const rows = await this.prisma.moderationAction.groupBy({
      by: ['targetUserId'], _count: true,
      where: { ...this.strikeWhere(''), targetUserId: { in: userIds } },
    });
    return new Map(rows.map((r) => [r.targetUserId!, r._count]));
  }
}
