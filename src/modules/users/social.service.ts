import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { BlockKind, NotificationType, VideoStatus, Visibility } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { HIDDEN_OWNER } from '../videos/feed.service';

@Injectable()
export class SocialService {
  constructor(private readonly prisma: PrismaService) {}

  // Perfil público. Si el dueño bloqueó a quien consulta, o la cuenta está sancionada, "no existe" (no se revela el bloqueo).
  async profile(viewerId: string | null, username: string) {
    const u = await this.prisma.user.findFirst({
      where: {
        username, deletedAt: null, status: { notIn: HIDDEN_OWNER },
        ...(viewerId && { blocking: { none: { blockedId: viewerId, kind: BlockKind.BLOCK } } }),
      },
      select: {
        id: true, username: true, displayName: true, bio: true, avatarUrl: true, createdAt: true,
        _count: { select: { followers: true, following: true } },
      },
    });
    if (!u) throw new NotFoundException('Perfil no disponible');
    const [videos, follow, block] = await Promise.all([
      this.prisma.video.count({ where: { ownerId: u.id, deletedAt: null, status: VideoStatus.READY, visibility: Visibility.PUBLIC } }),
      viewerId ? this.prisma.follow.findUnique({ where: { followerId_followedId: { followerId: viewerId, followedId: u.id } } }) : null,
      viewerId ? this.prisma.block.findUnique({ where: { blockerId_blockedId: { blockerId: viewerId, blockedId: u.id } } }) : null,
    ]);
    const { _count, ...rest } = u;
    return {
      ...rest, followers: _count.followers, following: _count.following, videos,
      isMe: viewerId === u.id, isFollowing: !!follow, blockedAs: block?.kind ?? null,
    };
  }

  private async target(actorId: string, id: string) {
    if (actorId === id) throw new BadRequestException('No puedes hacer eso con tu propia cuenta');
    const u = await this.prisma.user.findFirst({ where: { id, deletedAt: null, status: { notIn: HIDDEN_OWNER } }, select: { id: true } });
    if (!u) throw new NotFoundException('Perfil no disponible');
  }

  async follow(followerId: string, followedId: string) {
    await this.target(followerId, followedId);
    const blocked = await this.prisma.block.findFirst({
      where: { kind: BlockKind.BLOCK, OR: [{ blockerId: followerId, blockedId: followedId }, { blockerId: followedId, blockedId: followerId }] },
    });
    // Mismo mensaje en ambos sentidos: no revela quién bloqueó a quién.
    if (blocked) throw new BadRequestException({ code: 'BLOCKED', message: 'No puedes seguir a esta cuenta' });
    const { count } = await this.prisma.follow.createMany({ data: [{ followerId, followedId }], skipDuplicates: true });
    if (count) {
      const { username } = await this.prisma.user.findUniqueOrThrow({ where: { id: followerId }, select: { username: true } });
      await this.prisma.notification.create({ data: { userId: followedId, type: NotificationType.NEW_FOLLOWER, payload: { followerId, username } } });
    }
    return { following: true };
  }

  async unfollow(followerId: string, followedId: string) {
    await this.prisma.follow.deleteMany({ where: { followerId, followedId } });
    return { following: false };
  }

  // BLOCK: ninguno ve al otro y se rompen los follows en ambos sentidos. MUTE: solo deja de aparecer en mis feeds.
  async block(blockerId: string, blockedId: string, kind: BlockKind) {
    await this.target(blockerId, blockedId);
    await this.prisma.$transaction([
      this.prisma.block.upsert({
        where: { blockerId_blockedId: { blockerId, blockedId } },
        create: { blockerId, blockedId, kind },
        update: { kind },
      }),
      ...(kind === BlockKind.BLOCK
        ? [this.prisma.follow.deleteMany({ where: { OR: [{ followerId: blockerId, followedId: blockedId }, { followerId: blockedId, followedId: blockerId }] } })]
        : []),
    ]);
    return { blockedAs: kind };
  }

  async unblock(blockerId: string, blockedId: string) {
    await this.prisma.block.deleteMany({ where: { blockerId, blockedId } });
    return { blockedAs: null };
  }

  blocks(blockerId: string) {
    return this.prisma.block.findMany({
      where: { blockerId },
      orderBy: { createdAt: 'desc' },
      select: { kind: true, createdAt: true, blocked: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
    });
  }

  async notifications(userId: string, cursor?: string) {
    const rows = await this.prisma.notification.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 21,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      select: { id: true, type: true, payload: true, readAt: true, createdAt: true },
    });
    const items = rows.slice(0, 20);
    const unread = await this.prisma.notification.count({ where: { userId, readAt: null } });
    return { items, unread, nextCursor: rows.length > 20 ? items.at(-1)!.id : null };
  }

  async readAll(userId: string) {
    await this.prisma.notification.updateMany({ where: { userId, readAt: null }, data: { readAt: new Date() } });
    return { unread: 0 };
  }
}
