import { Controller, Delete, Get, Injectable, NotFoundException, Param, ParseEnumPipe, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { LiveStatus, ProductStatus, StoreStatus } from '@prisma/client';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { OptionalAuth } from '../auth/guards/optional-jwt.guard';
import { PrismaService } from '../../prisma/prisma.service';
import { canWatchLive } from '../live/live.service';
import { FeedService, VIDEO_PRODUCTS, presentVideo, visibleTo } from './feed.service';

export enum MarkTarget { video = 'video', product = 'product', live = 'live' }
export enum MarkKind { like = 'like', dislike = 'dislike', save = 'save' }

@Injectable()
export class MarksService {
  constructor(private readonly prisma: PrismaService, private readonly feed: FeedService) {}

  /** Un LIVE privado solo existe para su público, igual que al verlo. */
  private async assertLive(userId: string | null, id: string) {
    if (!(await canWatchLive(this.prisma, userId, id))) throw new NotFoundException('Este LIVE no está al aire');
  }

  // La marca no guarda de qué tipo es: pedir como «producto» el id de un LIVE privado no debe mostrar su conteo.
  private async likes(target: MarkTarget, id: string) {
    if (target === MarkTarget.product && !(await this.prisma.product.count({ where: { id } }))) return 0;
    return this.prisma.mark.count({ where: { targetId: id, kind: 'LIKE' } });
  }

  /** Lo que marcó quien consulta. `likes` es el total público en productos y LIVE; en videos ya viene con el video. */
  async get(userId: string | null, target: MarkTarget, id: string) {
    if (target === MarkTarget.live) await this.assertLive(userId, id);
    const [mine, liked, likes] = await Promise.all([
      this.prisma.mark.findMany({ where: { userId: userId ?? '', targetId: id }, select: { kind: true } }),
      userId && target === MarkTarget.video ? this.prisma.videoLike.count({ where: { userId, videoId: id } }) : 0,
      target !== MarkTarget.video ? this.likes(target, id) : null,
    ]);
    const has = (k: string) => mine.some((m) => m.kind === k);
    return { liked: target === MarkTarget.video ? liked > 0 : has('LIKE'), disliked: has('DISLIKE'), saved: has('SAVE'), likes };
  }

  /** Lo guardado, lo último primero. Lo borrado o que ya no puede ver no aparece. */
  async saved(userId: string) {
    const marks = await this.prisma.mark.findMany({ where: { userId, kind: 'SAVE' }, orderBy: { createdAt: 'desc' }, take: 100, select: { targetId: true } });
    const ids = marks.map((m) => m.targetId);
    const [videos, products] = await Promise.all([
      this.prisma.video.findMany({
        where: { AND: [visibleTo(userId), { id: { in: ids } }] },
        select: {
          id: true, caption: true, playbackUrl: true, thumbnailUrl: true, viewCount: true, likeCount: true, shareCount: true, hideLikes: true, hideShares: true,
          owner: { select: { id: true, username: true, displayName: true, avatarUrl: true } }, products: VIDEO_PRODUCTS,
        },
      }),
      this.prisma.product.findMany({
        where: { id: { in: ids }, status: ProductStatus.ACTIVE, store: { status: StoreStatus.ACTIVE } },
        select: { id: true, title: true, price: true, currency: true, stock: true, images: true, store: { select: { name: true, slug: true } } },
      }),
    ]);
    const inOrder = <T extends { id: string }>(rows: T[]) => ids.flatMap((id) => rows.filter((r) => r.id === id));
    return { videos: inOrder(videos).map((v) => presentVideo(v, userId)), products: inOrder(products) };
  }

  async set(userId: string, target: MarkTarget, id: string, kind: MarkKind, on: boolean) {
    // El me gusta de un video tiene su tabla y su contador.
    if (target === MarkTarget.video && kind === MarkKind.like) {
      await this.feed.like(userId, id, on);
      return this.get(userId, target, id);
    }
    const k = kind.toUpperCase();
    if (on) {
      const found = target === MarkTarget.video
        ? (await this.feed.assertVisible(userId, id), true)
        : target === MarkTarget.live
          ? (await this.assertLive(userId, id), await this.prisma.liveSession.findFirst({ where: { id, status: LiveStatus.LIVE }, select: { id: true } }))
          : await this.prisma.product.findFirst({ where: { id, status: ProductStatus.ACTIVE }, select: { id: true } });
      if (!found) throw new NotFoundException(target === MarkTarget.live ? 'Este LIVE no está al aire' : 'Producto no disponible');
      // Me gusta y No me gusta se excluyen.
      if (kind === MarkKind.dislike && target === MarkTarget.video) await this.feed.like(userId, id, false);
      if (kind !== MarkKind.save) await this.prisma.mark.deleteMany({ where: { userId, targetId: id, kind: k === 'LIKE' ? 'DISLIKE' : 'LIKE' } });
      await this.prisma.mark.createMany({ data: [{ userId, targetId: id, kind: k }], skipDuplicates: true });
    } else {
      await this.prisma.mark.deleteMany({ where: { userId, targetId: id, kind: k } });
    }
    return this.get(userId, target, id);
  }
}

const Target = () => Param('target', new ParseEnumPipe(MarkTarget));
const Kind = () => Param('kind', new ParseEnumPipe(MarkKind));

@ApiTags('Videos')
@Controller('marks')
export class SavedController {
  constructor(private readonly marks: MarksService) {}

  @Get('saved')
  @Auth()
  @ApiOperation({ summary: 'Mis videos y productos guardados' })
  saved(@CurrentUser('id') userId: string) {
    return this.marks.saved(userId);
  }
}

@ApiTags('Videos')
@Controller('marks/:target/:id')
export class MarksController {
  constructor(private readonly marks: MarksService) {}

  @Get()
  @OptionalAuth()
  @ApiOperation({ summary: 'Mis marcas sobre un video, producto o LIVE' })
  get(@CurrentUser('id') userId: string | undefined, @Target() target: MarkTarget, @Param('id') id: string) {
    return this.marks.get(userId ?? null, target, id);
  }

  @Put(':kind')
  @Auth()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  add(@CurrentUser('id') userId: string, @Target() target: MarkTarget, @Param('id') id: string, @Kind() kind: MarkKind) {
    return this.marks.set(userId, target, id, kind, true);
  }

  @Delete(':kind')
  @Auth()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  remove(@CurrentUser('id') userId: string, @Target() target: MarkTarget, @Param('id') id: string, @Kind() kind: MarkKind) {
    return this.marks.set(userId, target, id, kind, false);
  }
}
