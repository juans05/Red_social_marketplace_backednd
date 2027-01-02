import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { BlockKind, NotificationType, OrderStatus, Prisma, ProductStatus, StoreStatus, UserStatus, VideoStatus, Visibility } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { BLOCKED_COMMENT_MESSAGE, blockedComment } from '../../common/content-filter';
import { countPromoView } from '../ads/promo';
import { cache } from '../../common/cache';
import { Taste, noTaste, rank } from './ranking';

export const PAGE_SIZE = 12;
export const HIDDEN_OWNER = [UserStatus.SUSPENDED, UserStatus.BANNED, UserStatus.DELETED];

const CARD_SELECT = {
  id: true, caption: true, tags: true, playbackUrl: true, thumbnailUrl: true, durationSeconds: true,
  categoryId: true, likeCount: true, commentCount: true, viewCount: true, shareCount: true, createdAt: true,
  commentsOff: true, hideLikes: true, hideShares: true, adLabel: true,
  owner: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
} satisfies Prisma.VideoSelect;

/** Productos etiquetados que siguen a la venta, con lo que necesita la hoja "Separar". */
export const VIDEO_PRODUCTS = {
  where: { product: { status: ProductStatus.ACTIVE, store: { status: StoreStatus.ACTIVE } } },
  orderBy: { position: 'asc' },
  select: {
    product: {
      select: {
        id: true, title: true, price: true, currency: true, stock: true, images: true, options: true, variantGroups: true,
        variants: { select: { label: true, stock: true } },
        store: { select: { id: true, name: true } },
      },
    },
  },
} satisfies Prisma.Video$productsArgs;

/** Quien comenta se puede ver: no sancionado y sin bloqueo en ningún sentido. */
const commentAuthor = (viewerId?: string | null): Prisma.UserWhereInput => ({
  status: { notIn: HIDDEN_OWNER },
  ...(viewerId && { blockedBy: { none: { blockerId: viewerId } }, blocking: { none: { blockedId: viewerId } } }),
});

/** La opinión más apoyada (con al menos un me gusta) para mostrar bajo el video. */
export const featuredComment = (viewerId?: string | null) => ({
  // Sin filtrar al autor en la consulta: Prisma recorría toda la tabla de usuarios. Se descarta en featured().
  where: { parentId: null, deletedAt: null, likeCount: { gt: 0 } },
  orderBy: [{ likeCount: 'desc' as const }, { createdAt: 'desc' as const }],
  take: 5,
  select: {
    id: true, body: true,
    user: { select: { username: true, status: true,
      blockedBy: { where: { blockerId: viewerId ?? '' }, select: { blockerId: true } },
      blocking: { where: { blockedId: viewerId ?? '' }, select: { blockedId: true } } } },
  },
});

type Featurable = { id: string; body: string; user: { username: string; status: UserStatus; blockedBy: unknown[]; blocking: unknown[] } };

/** La primera cuyo autor se puede ver (la misma regla que commentAuthor). */
function featured(comments: unknown[] = []) {
  const c = (comments as Featurable[]).find((x) => !(HIDDEN_OWNER as UserStatus[]).includes(x.user.status) && !x.user.blockedBy.length && !x.user.blocking.length);
  return c ? { id: c.id, body: c.body, user: { username: c.user.username } } : null;
}

/** Lo que recibe la app: contadores ocultos respetados y productos como lista simple. */
export function presentVideo<T extends Parameters<typeof hideCounts>[0] & { products?: { product: unknown }[]; comments?: unknown[]; commentsOff?: boolean }>(v: T, viewerId?: string | null) {
  const { products, comments, ...rest } = hideCounts(v, viewerId);
  return { ...rest, products: (products ?? []).map((p) => p.product), featured: v.commentsOff ? null : featured(comments) };
}

/** El autor puede ocultar sus contadores: a los demás les llegan en null. */
export function hideCounts<T extends { owner: { id: string }; hideLikes: boolean; hideShares: boolean; likeCount: number; shareCount: number }>(
  v: T,
  viewerId?: string | null,
) {
  const mine = v.owner.id === viewerId;
  return { ...v, likeCount: v.hideLikes && !mine ? null : v.likeCount, shareCount: v.hideShares && !mine ? null : v.shareCount };
}

export type FeedTab = 'for_you' | 'following';

// Regla única de quién puede ver un video: publicado, autor no sancionado, sin bloqueo en ningún sentido,
// y visibilidad respetada (FOLLOWERS solo a seguidores; CLOSE_FRIENDS solo a su lista; PRIVATE solo al autor).
export function visibleTo(viewerId?: string | null): Prisma.VideoWhereInput {
  return {
    deletedAt: null,
    status: VideoStatus.READY,
    owner: {
      status: { notIn: HIDDEN_OWNER },
      ...(viewerId && {
        blockedBy: { none: { blockerId: viewerId, kind: BlockKind.BLOCK } },
        blocking: { none: { blockedId: viewerId, kind: BlockKind.BLOCK } },
      }),
    },
    OR: [
      { visibility: Visibility.PUBLIC },
      ...(viewerId
        ? [
            { ownerId: viewerId },
            { visibility: Visibility.FOLLOWERS, owner: { followers: { some: { followerId: viewerId } } } },
            { visibility: Visibility.CLOSE_FRIENDS, owner: { closeFriends: { some: { friendId: viewerId } } } },
          ]
        : []),
    ],
  };
}

// Lo que se recomienda a desconocidos: público y no limitado por moderación. Silenciados fuera.
// Un short nuevo se ve primero en el perfil y en «Siguiendo»; entra a «Para ti» y Explorar tras este tiempo
// (o antes, si una persona de moderación ya lo aprobó). Si lo denuncian en ese lapso queda limitado hasta revisarlo.
export const TRIAL_HOURS = 2;

const recommendable = (viewerId?: string | null): Prisma.VideoWhereInput => ({
  visibility: Visibility.PUBLIC,
  limited: false,
  OR: [{ createdAt: { lt: new Date(Date.now() - TRIAL_HOURS * 3_600_000) } }, { reviewedAt: { not: null } }],
  ...(viewerId && { owner: { blockedBy: { none: { blockerId: viewerId } } } }),
});

const commentSelect = (viewerId?: string | null) => ({
  id: true, parentId: true, replyTo: true, body: true, topic: true, likeCount: true, createdAt: true,
  likes: { where: { userId: viewerId ?? '' }, select: { userId: true } },
  user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
} satisfies Prisma.VideoCommentSelect);

// «COMPRÓ»: tiene un pedido pagado de algún producto del video. Reembolsado o sin pagar no cuenta.
const BOUGHT = [OrderStatus.PAID, OrderStatus.PROCESSING, OrderStatus.SHIPPED, OrderStatus.FULFILLED];
const boughtFrom = (videoId: string): Prisma.OrderWhereInput => ({ status: { in: BOUGHT }, items: { some: { product: { videos: { some: { videoId } } } } } });

export type CommentSort = 'recent' | 'top';
type CommentRow = { user: { id: string }; likes: unknown[] };
type Tagged<C> = Omit<C, 'likes' | 'replies'> & { likedByMe: boolean; seller: boolean; bought: boolean };

@Injectable()
export class FeedService {
  constructor(private readonly prisma: PrismaService) {}

  private async page(viewerId: string | null | undefined, where: Prisma.VideoWhereInput, orderBy: Prisma.VideoOrderByWithRelationInput[], cursor?: string) {
    const rows = await this.prisma.video.findMany({
      where,
      orderBy: [...orderBy, { id: 'desc' }],
      take: PAGE_SIZE + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      select: { ...CARD_SELECT, products: VIDEO_PRODUCTS, comments: featuredComment(viewerId), ...(viewerId && { likes: { where: { userId: viewerId }, select: { userId: true } } }) },
    });
    const items = rows.slice(0, PAGE_SIZE).map((row) => this.present(row, viewerId));
    return { items, nextCursor: rows.length > PAGE_SIZE ? items.at(-1)!.id : null };
  }

  private present<T extends Parameters<typeof presentVideo>[0]>(row: T, viewerId?: string | null) {
    const { likes, ...v } = row as T & { likes?: unknown[] };
    return { ...presentVideo(v as unknown as T, viewerId), likedByMe: !!likes?.length };
  }

  /** Lo que le gusta (y lo que no) a esta persona: a quién sigue, qué miró y qué marcó en videos, productos y LIVE. */
  private async taste(userId: string): Promise<Taste> {
    const about = { select: { id: true, categoryId: true, tags: true, ownerId: true } };
    const [follows, likes, marks, views] = await Promise.all([
      this.prisma.follow.findMany({ where: { followerId: userId }, select: { followedId: true }, take: 2000 }),
      this.prisma.videoLike.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 200, select: { video: about } }),
      this.prisma.mark.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 300, select: { targetId: true, kind: true } }),
      this.prisma.videoView.findMany({ where: { viewerId: userId }, orderBy: { day: 'desc' }, take: 300, select: { video: about } }),
    ]);
    // La marca no dice de qué es: se busca el id en las tres tablas.
    const where = { id: { in: marks.map((m) => m.targetId) } };
    const [videos, products, lives] = await Promise.all([
      this.prisma.video.findMany({ where, ...about }),
      this.prisma.product.findMany({ where, select: { id: true, categoryId: true, store: { select: { ownerId: true } } } }),
      this.prisma.liveSession.findMany({ where, select: { id: true, categoryId: true, hostId: true } }),
    ]);
    type Liked = { categoryId: string | null; tags: string[]; ownerId: string };
    const marked = new Map<string, Liked>([
      ...videos.map((v) => [v.id, v] as const),
      ...products.map((p) => [p.id, { categoryId: p.categoryId, tags: [] as string[], ownerId: p.store.ownerId }] as const),
      ...lives.map((l) => [l.id, { categoryId: l.categoryId, tags: [] as string[], ownerId: l.hostId }] as const),
    ]);
    const t: Taste = {
      ...noTaste(), me: userId, follows: new Set(follows.map((f) => f.followedId)), seen: new Set(views.map((x) => x.video.id)),
      disliked: new Set(marks.filter((m) => m.kind === 'DISLIKE').map((m) => m.targetId)),
    };
    const add = (map: Map<string, number>, key: string | null, weight: number) => key && map.set(key, (map.get(key) ?? 0) + weight);
    // Haberlo visto pasar dice poco: solo suma a la categoría.
    for (const x of views) add(t.categories, x.video.categoryId, 1);
    const chosen = [
      ...likes.map((x) => [x.video as Liked, 3] as const),
      ...marks.flatMap((m) => (marked.has(m.targetId) ? [[marked.get(m.targetId)!, m.kind === 'DISLIKE' ? -3 : 3] as const] : [])),
    ];
    for (const [v, weight] of chosen) {
      add(t.categories, v.categoryId, weight);
      add(t.owners, v.ownerId, weight);
      v.tags.forEach((x) => add(t.tags, x, weight));
    }
    return t;
  }

  // El cursor es «desde.momento»: el orden se calcula una vez y las páginas siguientes lo recorren (Redis, 10 min).
  private async forYou(viewerId: string | null, cursor?: string) {
    const [, at, stamp] = cursor?.match(/^(\d{1,4})\.(\d{13})$/) ?? [];
    const offset = Number(at ?? 0);
    // El orden se reutiliza un minuto por persona: un me gusta o un video nuevo tardan hasta eso en influir.
    const now = Number(stamp ?? Math.floor(Date.now() / 60_000) * 60_000);
    const where = { AND: [visibleTo(viewerId), recommendable(viewerId)] };
    const order = await cache().get(`foryou:${viewerId ?? 'anon'}:${now}`, 600, async () => {
      // Los candidatos son públicos: la misma lista sirve a todos (los bloqueos se filtran abajo).
      const shared = await cache().get('foryou:candidates', 60, () => this.prisma.video.findMany({
        where: { AND: [visibleTo(null), recommendable(null)] }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 300,
        select: { id: true, ownerId: true, categoryId: true, tags: true, createdAt: true, likeCount: true, commentCount: true, shareCount: true, viewCount: true },
      }));
      // De la caché las fechas vuelven como texto.
      const videos = shared.map((v) => ({ ...v, createdAt: new Date(v.createdAt) }));
      return rank(videos, viewerId ? await this.taste(viewerId) : noTaste(), now);
    });
    const ids = order.slice(offset, offset + PAGE_SIZE);
    // Se vuelve a filtrar: entre página y página pudieron borrarlo o bloquear.
    const rows = await this.prisma.video.findMany({
      where: { AND: [...where.AND, { id: { in: ids } }] },
      select: { ...CARD_SELECT, products: VIDEO_PRODUCTS, comments: featuredComment(viewerId), ...(viewerId && { likes: { where: { userId: viewerId }, select: { userId: true } } }) },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const items = ids.flatMap((id) => (byId.has(id) ? [this.present(byId.get(id)!, viewerId)] : []));
    return { items, nextCursor: offset + PAGE_SIZE < order.length ? `${offset + PAGE_SIZE}.${now}` : null };
  }

  // RF-003 "Para ti": ver ranking.ts. Siguiendo: todo lo visible de quienes sigo, por fecha.
  feed(viewerId: string | null, tab: FeedTab, cursor?: string) {
    if (tab === 'following') {
      if (!viewerId) return { items: [], nextCursor: null };
      return this.page(viewerId, {
        AND: [visibleTo(viewerId), { owner: { followers: { some: { followerId: viewerId } }, blockedBy: { none: { blockerId: viewerId } } } }],
      }, [{ createdAt: 'desc' }], cursor);
    }
    const forYou = this.forYou(viewerId, cursor);
    return viewerId && !cursor ? forYou.then((r) => this.promoted(viewerId, r)) : forYou;
  }

  /** Un short promocionado en la primera página, en tercer lugar. Solo se cobra si de verdad se envía. */
  private async promoted<T extends { items: { id: string }[] }>(viewerId: string, result: T): Promise<T> {
    const promo = await this.prisma.adPromo?.findFirst({ where: { active: true, inShorts: true, videoId: { not: null } }, orderBy: { views: 'asc' } });
    if (!promo) return result;
    const ad = await this.page(viewerId, { AND: [visibleTo(viewerId), { id: promo.videoId! }] }, [{ createdAt: 'desc' }]);
    if (!ad.items.length) return result;
    await countPromoView(this.prisma, promo, viewerId);
    const items = result.items.filter((v) => v.id !== promo.videoId);
    items.splice(2, 0, { ...ad.items[0], adLabel: 'Promocionado' } as (typeof items)[number]);
    return { ...result, items };
  }

  // Tendencias de los últimos 30 días, opcionalmente por categoría.
  explore(viewerId: string | null, categoryId?: string, cursor?: string) {
    const load = () => this.page(viewerId, {
      AND: [visibleTo(viewerId), recommendable(viewerId), { createdAt: { gt: new Date(Date.now() - 30 * 86_400_000) } }, categoryId ? { categoryId } : {}],
    }, [{ likeCount: 'desc' }, { viewCount: 'desc' }, { createdAt: 'desc' }], cursor);
    // Sin sesión todos ven lo mismo.
    return viewerId ? load() : cache().get(`explore:${categoryId ?? ''}:${cursor ?? ''}`, 60, load);
  }

  // ponytail: ILIKE recorre la tabla; añadir índice pg_trgm en caption/username cuando la búsqueda se sienta lenta.
  async search(viewerId: string | null, q: string) {
    const term = q.trim();
    const [users, videos] = await Promise.all([
      this.prisma.user.findMany({
        where: {
          deletedAt: null,
          status: { notIn: HIDDEN_OWNER },
          OR: [{ username: { contains: term, mode: 'insensitive' } }, { displayName: { contains: term, mode: 'insensitive' } }],
          ...(viewerId && { blocking: { none: { blockedId: viewerId, kind: BlockKind.BLOCK } } }),
        },
        select: { id: true, username: true, displayName: true, avatarUrl: true },
        take: 10,
      }),
      this.page(viewerId, {
        AND: [visibleTo(viewerId), recommendable(viewerId), {
          OR: [{ caption: { contains: term, mode: 'insensitive' } }, { tags: { has: term.toLowerCase().replace(/^#/, '') } }],
        }],
      }, [{ createdAt: 'desc' }]),
    ]);
    // Promocionados de la búsqueda: el producto sale primero y marcado.
    const promos = (await this.prisma.adPromo?.findMany({ where: { active: true, inSearch: true }, orderBy: { views: 'asc' }, take: 20 })) ?? [];
    const found = promos.length
      ? await this.prisma.product.findMany({
          where: { id: { in: promos.map((p) => p.productId) }, status: ProductStatus.ACTIVE, store: { status: StoreStatus.ACTIVE }, title: { contains: term, mode: 'insensitive' } },
          take: 3, select: { id: true, title: true, price: true, images: true, store: { select: { name: true } } },
        })
      : [];
    if (viewerId) for (const p of found) await countPromoView(this.prisma, promos.find((x) => x.productId === p.id)!, viewerId);
    return { users, videos: videos.items, promoted: found };
  }

  // Videos de un perfil: incluye los limitados (el perfil no es recomendación).
  profileVideos(viewerId: string | null, ownerId: string, cursor?: string) {
    return this.page(viewerId, { AND: [visibleTo(viewerId), { ownerId }] }, [{ createdAt: 'desc' }], cursor);
  }

  async assertVisible(viewerId: string, id: string) {
    if (!(await this.prisma.video.findFirst({ where: { id, ...visibleTo(viewerId) }, select: { id: true } }))) {
      throw new NotFoundException('Video no disponible');
    }
  }

  // Me gusta idempotente: la fila única evita dobles conteos aunque el usuario toque dos veces.
  async like(userId: string, id: string, on: boolean) {
    if (on) await this.assertVisible(userId, id);
    return this.prisma.$transaction(async (tx) => {
      const { count } = on
        ? await tx.videoLike.createMany({ data: [{ userId, videoId: id }], skipDuplicates: true })
        : await tx.videoLike.deleteMany({ where: { userId, videoId: id } });
      // Me gusta y No me gusta se excluyen.
      if (on) await tx.mark.deleteMany({ where: { userId, targetId: id, kind: 'DISLIKE' } });
      const select = { likeCount: true, hideLikes: true, ownerId: true };
      const v = count
        ? await tx.video.update({ where: { id }, data: { likeCount: { increment: on ? 1 : -1 } }, select })
        : await tx.video.findUniqueOrThrow({ where: { id }, select });
      return { liked: on, likeCount: v.hideLikes && v.ownerId !== userId ? null : v.likeCount };
    });
  }

  // ponytail: cuenta cada toque en Compartir, sin deduplicar; agrupar por persona y día si se infla.
  async share(viewerId: string | null, id: string) {
    if (!(await this.prisma.video.findFirst({ where: { id, ...visibleTo(viewerId) }, select: { id: true } }))) throw new NotFoundException('Video no disponible');
    const v = await this.prisma.video.update({
      where: { id },
      data: { shareCount: { increment: 1 } },
      select: { shareCount: true, hideShares: true, ownerId: true },
    });
    return { shareCount: v.hideShares && v.ownerId !== viewerId ? null : v.shareCount };
  }

  // Una vista por usuario, video y día (UTC). ponytail: los anónimos no cuentan; sumar con un id de dispositivo si hace falta.
  async view(userId: string, id: string) {
    await this.assertVisible(userId, id);
    const day = new Date(new Date().toISOString().slice(0, 10));
    const { count } = await this.prisma.videoView.createMany({ data: [{ videoId: id, viewerId: userId, day }], skipDuplicates: true });
    if (count) await this.prisma.video.update({ where: { id }, data: { viewCount: { increment: 1 } } });
    return { counted: count > 0 };
  }

  // Comentarios: los ve quien puede ver el video. El autor del video puede borrar cualquiera; cada quien, los suyos.
  // sort=top: más apoyados primero. buyers: solo quienes compraron algo del video.
  async comments(viewerId: string | null, id: string, cursor?: string, focus?: string, sort: CommentSort = 'recent', buyers = false) {
    if (!(await this.prisma.video.findFirst({ where: { id, ...visibleTo(viewerId) }, select: { id: true } }))) throw new NotFoundException('Video no disponible');
    const where = { deletedAt: null, user: commentAuthor(viewerId) };
    const select = { ...commentSelect(viewerId), replies: { where, orderBy: { createdAt: 'asc' as const }, take: 50, select: commentSelect(viewerId) } };
    // ponytail: hasta 50 respuestas por hilo; paginarlas si algún hilo las supera.
    const rows = await this.prisma.videoComment.findMany({
      where: { videoId: id, parentId: null, ...where, ...(buyers && { user: { ...where.user, orders: { some: boughtFrom(id) } } }) },
      orderBy: [...(sort === 'top' ? [{ likeCount: 'desc' as const }] : []), { createdAt: 'desc' }, { id: 'desc' }],
      take: PAGE_SIZE * 2 + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      select,
    });
    const items = rows.slice(0, PAGE_SIZE * 2);
    const nextCursor = rows.length > PAGE_SIZE * 2 ? items.at(-1)!.id : null;
    // Desde un aviso: el hilo de ese comentario va primero, aunque sea antiguo.
    const hit = focus && !cursor ? await this.prisma.videoComment.findFirst({ where: { id: focus, videoId: id, ...where }, select: { id: true, parentId: true } }) : null;
    const thread = hit && (await this.prisma.videoComment.findFirst({ where: { id: hit.parentId ?? hit.id, videoId: id, ...where }, select }));
    return { items: await this.tagged(id, thread ? [thread, ...items.filter((c) => c.id !== thread.id)] : items), nextCursor };
  }

  /** Marca cada comentario: bought («COMPRÓ»), seller («VENDEDORA») y likedByMe. */
  private async tagged<C extends CommentRow>(videoId: string, rows: (C & { replies?: C[] })[]): Promise<(Tagged<C> & { replies: Tagged<C>[] })[]> {
    const ids = [...new Set(rows.flatMap((c) => [c.user.id, ...(c.replies ?? []).map((r) => r.user.id)]))];
    if (!ids.length) return [];
    const [products, orders] = await Promise.all([
      this.prisma.videoProduct.findMany({
        where: { videoId },
        select: { product: { select: { store: { select: { ownerId: true, members: { where: { acceptedAt: { not: null } }, select: { userId: true } } } } } } },
      }),
      this.prisma.order.findMany({ where: { buyerId: { in: ids }, ...boughtFrom(videoId) }, select: { buyerId: true }, distinct: ['buyerId'] }),
    ]);
    const sellers = new Set(products.flatMap(({ product: { store } }) => [store.ownerId, ...store.members.map((m) => m.userId)]));
    const buyers = new Set(orders.map((o) => o.buyerId));
    const mark = ({ likes, ...c }: C) => ({ ...c, likedByMe: !!likes?.length, seller: sellers.has(c.user.id), bought: buyers.has(c.user.id) });
    return rows.map(({ replies, ...c }) => ({ ...mark(c as unknown as C), ...(replies && { replies: replies.map(mark) }) }) as unknown as Tagged<C> & { replies: Tagged<C>[] });
  }

  // Me gusta de un comentario, idempotente igual que el del video.
  async likeComment(userId: string, commentId: string, on: boolean) {
    const c = await this.prisma.videoComment.findFirst({ where: { id: commentId, deletedAt: null }, select: { videoId: true } });
    if (!c) throw new NotFoundException('Ese comentario ya no está');
    await this.assertVisible(userId, c.videoId);
    return this.prisma.$transaction(async (tx) => {
      const { count } = on
        ? await tx.videoCommentLike.createMany({ data: [{ userId, commentId }], skipDuplicates: true })
        : await tx.videoCommentLike.deleteMany({ where: { userId, commentId } });
      const v = count
        ? await tx.videoComment.update({ where: { id: commentId }, data: { likeCount: { increment: on ? 1 : -1 } }, select: { likeCount: true } })
        : await tx.videoComment.findUniqueOrThrow({ where: { id: commentId }, select: { likeCount: true } });
      return { liked: on, likeCount: v.likeCount };
    });
  }

  async comment(userId: string, id: string, body: string, replyToId?: string, topic?: string) {
    await this.assertVisible(userId, id);
    const video = await this.prisma.video.findUniqueOrThrow({ where: { id }, select: { ownerId: true, commentsOff: true } });
    if (video.commentsOff) throw new ForbiddenException('El autor desactivó los comentarios de este video');
    if (blockedComment(body)) throw new BadRequestException({ code: 'TEXT_BLOCKED', message: BLOCKED_COMMENT_MESSAGE });
    // Responder: se cuelga del comentario principal. No se responde a quien te bloqueó (o bloqueaste).
    const to = replyToId
      ? await this.prisma.videoComment.findFirst({
          where: { id: replyToId, videoId: id, deletedAt: null, user: { blockedBy: { none: { blockerId: userId } }, blocking: { none: { blockedId: userId } } } },
          select: { id: true, parentId: true, userId: true, user: { select: { username: true } } },
        })
      : null;
    if (replyToId && !to) throw new NotFoundException('Ese comentario ya no está');
    const c = await this.prisma.$transaction(async (tx) => {
      const c = await tx.videoComment.create({
        data: { videoId: id, userId, body: body.trim(), ...(to ? { parentId: to.parentId ?? to.id, replyTo: to.user.username } : { topic }) },
        select: commentSelect(userId),
      });
      await tx.video.update({ where: { id }, data: { commentCount: { increment: 1 } } });
      return c;
    });
    const notify = (target: string, reply: boolean) =>
      this.prisma.notification.create({ data: { userId: target, type: NotificationType.COMMENT, payload: { videoId: id, commentId: c.id, username: c.user.username, ...(reply && { reply }) } } });
    if (to && to.userId !== userId) await notify(to.userId, true);
    if (video.ownerId !== userId && video.ownerId !== to?.userId) await notify(video.ownerId, false);
    return (await this.tagged(id, [c]))[0];
  }

  async removeComment(userId: string, commentId: string) {
    const c = await this.prisma.videoComment.findFirst({ where: { id: commentId, deletedAt: null, OR: [{ userId }, { video: { ownerId: userId } }] }, select: { videoId: true } });
    if (!c) throw new NotFoundException('Comentario no encontrado');
    // Al borrar un comentario principal se van también sus respuestas.
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.videoComment.updateMany({ where: { OR: [{ id: commentId }, { parentId: commentId }], deletedAt: null }, data: { deletedAt: new Date() } });
      await tx.video.update({ where: { id: c.videoId }, data: { commentCount: { decrement: count } } });
    });
    return { ok: true };
  }

  categories() {
    return this.prisma.category.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, slug: true, name: true } });
  }
}
