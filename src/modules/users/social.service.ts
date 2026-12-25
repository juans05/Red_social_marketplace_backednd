import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { BlockKind, ChallengeStatus, NotificationType, StoreStatus, VideoStatus, Visibility } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { creatorLevel } from '../live/challenges';
import { HIDDEN_OWNER } from '../videos/feed.service';

const FOLLOW_PAGE = 30;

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
        id: true, username: true, displayName: true, bio: true, website: true, avatarUrl: true, createdAt: true,
        // Con varias tiendas, el perfil muestra la primera que abrió.
        stores: { where: { status: StoreStatus.ACTIVE }, orderBy: { createdAt: 'asc' }, take: 1, select: { slug: true, name: true, whatsappNumber: true } },
        _count: { select: { followers: true, following: true } },
      },
    });
    if (!u) throw new NotFoundException('Perfil no disponible');
    const [videos, challengesDone, follow, followsMe, block, close] = await Promise.all([
      this.prisma.video.count({ where: { ownerId: u.id, deletedAt: null, status: VideoStatus.READY, visibility: Visibility.PUBLIC } }),
      this.prisma.challenge.count({ where: { hostId: u.id, status: ChallengeStatus.DONE } }),
      viewerId ? this.prisma.follow.findUnique({ where: { followerId_followedId: { followerId: viewerId, followedId: u.id } } }) : null,
      viewerId ? this.prisma.follow.findUnique({ where: { followerId_followedId: { followerId: u.id, followedId: viewerId } } }) : null,
      viewerId ? this.prisma.block.findUnique({ where: { blockerId_blockedId: { blockerId: viewerId, blockedId: u.id } } }) : null,
      viewerId ? this.prisma.closeFriend.findUnique({ where: { ownerId_friendId: { ownerId: viewerId, friendId: u.id } } }) : null,
    ]);
    const { _count, stores, ...rest } = u;
    return {
      ...rest, store: stores[0] ?? null, followers: _count.followers, following: _count.following, videos,
      challengesDone, level: creatorLevel(challengesDone),
      isMe: viewerId === u.id, isFollowing: !!follow, followsMe: !!followsMe, isFriend: !!follow && !!followsMe,
      isCloseFriend: !!close, blockedAs: block?.kind ?? null,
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
    await this.prisma.$transaction([
      this.prisma.follow.deleteMany({ where: { followerId, followedId } }),
      this.prisma.closeFriend.deleteMany({ where: { OR: [{ ownerId: followerId, friendId: followedId }, { ownerId: followedId, friendId: followerId }] } }),
    ]);
    return { following: false };
  }

  // Seguidores o seguidos de un perfil, con buscador y si quien consulta ya sigue a cada uno.
  // ponytail: paginación por desplazamiento (skip); pasar a cursor si las listas crecen a decenas de miles.
  async followList(viewerId: string | null, username: string, kind: 'followers' | 'following', q = '', offset = 0) {
    const owner = await this.profile(viewerId, username); // respeta bloqueos y cuentas sancionadas
    const term = q.trim().replace(/^@/, '');
    const person = {
      deletedAt: null,
      status: { notIn: HIDDEN_OWNER },
      ...(term && { OR: [{ username: { contains: term, mode: 'insensitive' as const } }, { displayName: { contains: term, mode: 'insensitive' as const } }] }),
      ...(viewerId && { blocking: { none: { blockedId: viewerId, kind: BlockKind.BLOCK } } }),
    };
    const card = { select: { id: true, username: true, displayName: true, avatarUrl: true } };
    const page = { orderBy: { createdAt: 'desc' as const }, skip: offset, take: FOLLOW_PAGE + 1 };
    const rows =
      kind === 'followers'
        ? (await this.prisma.follow.findMany({ ...page, where: { followedId: owner.id, follower: person }, select: { follower: card } })).map((r) => r.follower)
        : (await this.prisma.follow.findMany({ ...page, where: { followerId: owner.id, followed: person }, select: { followed: card } })).map((r) => r.followed);
    const people = rows.slice(0, FOLLOW_PAGE);
    const mine = viewerId
      ? new Set((await this.prisma.follow.findMany({ where: { followerId: viewerId, followedId: { in: people.map((p) => p.id) } }, select: { followedId: true } })).map((f) => f.followedId))
      : new Set<string>();
    return {
      items: people.map((p) => ({ ...p, isMe: p.id === viewerId, isFollowing: mine.has(p.id) })),
      nextCursor: rows.length > FOLLOW_PAGE ? String(offset + FOLLOW_PAGE) : null,
    };
  }

  // Quitar a alguien de mis seguidores (no se le avisa). También sale de las listas de mejores amigos.
  removeFollower(me: string, followerId: string) {
    return this.unfollow(followerId, me);
  }

  // Amigos = se siguen mutuamente. Con la marca de si están en mi lista de mejores amigos.
  async friends(me: string) {
    const [rows, close] = await Promise.all([
      this.prisma.follow.findMany({
        where: { followerId: me, followed: { deletedAt: null, status: { notIn: HIDDEN_OWNER }, following: { some: { followedId: me } } } },
        orderBy: { createdAt: 'desc' },
        take: 500,
        select: { followed: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
      }),
      this.prisma.closeFriend.findMany({ where: { ownerId: me }, select: { friendId: true } }),
    ]);
    const set = new Set(close.map((c) => c.friendId));
    return rows.map((r) => ({ ...r.followed, isCloseFriend: set.has(r.followed.id) }));
  }

  async addCloseFriend(me: string, id: string) {
    await this.target(me, id);
    const mutual = await this.prisma.follow.count({ where: { OR: [{ followerId: me, followedId: id }, { followerId: id, followedId: me }] } });
    if (mutual < 2) throw new BadRequestException({ code: 'NOT_FRIENDS', message: 'Solo puedes agregar a amigos: personas que se siguen mutuamente' });
    await this.prisma.closeFriend.createMany({ data: [{ ownerId: me, friendId: id }], skipDuplicates: true });
    return { isCloseFriend: true };
  }

  async removeCloseFriend(me: string, id: string) {
    await this.prisma.closeFriend.deleteMany({ where: { ownerId: me, friendId: id } });
    return { isCloseFriend: false };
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
        ? [
            this.prisma.follow.deleteMany({ where: { OR: [{ followerId: blockerId, followedId: blockedId }, { followerId: blockedId, followedId: blockerId }] } }),
            this.prisma.closeFriend.deleteMany({ where: { OR: [{ ownerId: blockerId, friendId: blockedId }, { ownerId: blockedId, friendId: blockerId }] } }),
          ]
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
