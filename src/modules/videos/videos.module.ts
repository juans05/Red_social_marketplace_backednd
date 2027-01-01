import { Body, Controller, Delete, Get, Header, HttpCode, Ip, Module, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { Response } from 'express';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Length, Matches, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { OptionalAuth } from '../auth/guards/optional-jwt.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { cache } from '../../common/cache';
import { MediaModule } from '../media/media.module';
import { AiModerationService } from './ai-moderation.service';
import { PrismaService } from '../../prisma/prisma.service';
import { VideosService } from './videos.service';
import { CommentSort, FeedService, FeedTab } from './feed.service';
import { MarksController, MarksService, SavedController } from './marks';
import { CreateVideoDto } from './dto/create-video.dto';

class FeedQuery {
  @IsOptional() @IsIn(['for_you', 'following']) tab?: FeedTab;
  @IsOptional() @IsString() @MaxLength(40) cursor?: string;
}
class ExploreQuery {
  @IsOptional() @IsString() @MaxLength(40) categoryId?: string;
  @IsOptional() @IsString() @MaxLength(40) cursor?: string;
}
class SearchQuery {
  @IsString() @Length(2, 50) q: string;
}
class CursorQuery {
  @IsOptional() @IsString() @MaxLength(40) cursor?: string;
}

class CommentsQuery extends CursorQuery {
  @IsOptional() @IsString() @MaxLength(40) focus?: string; // comentario al que lleva un aviso
  @IsOptional() @IsIn(['recent', 'top']) sort?: CommentSort;
  @IsOptional() @IsIn(['1']) buyers?: string;
}
class CommentDto {
  @IsString() @Length(1, 500) body: string;
  @IsOptional() @IsString() @MaxLength(40) replyToId?: string;
  @IsOptional() @IsIn(['PRODUCT', 'SERVICE', 'SHIPPING']) topic?: string;
}
class CategoryDto {
  @Matches(/^[a-z0-9-]{2,40}$/) slug: string;
  @IsString() @Length(2, 40) name: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) sortOrder?: number;
}
class UpdateCategoryDto {
  @IsOptional() @IsString() @Length(2, 40) name?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsInt() @Min(0) sortOrder?: number;
}

@ApiTags('Videos')
@Controller('videos')
class VideosController {
  constructor(private readonly videos: VideosService, private readonly feed: FeedService) {}

  // Cualquier cuenta con correo verificado publica (red social, no solo vendedores); moderación revisa antes de publicar.
  @Post()
  @Auth()
  @ApiOperation({ summary: 'Publicar un video ya subido a Cloudinary, con público y opciones (requiere correo verificado y declarar derechos)' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateVideoDto) {
    return this.videos.create(user, dto);
  }

  @Get('mine')
  @Auth()
  @ApiOperation({ summary: 'Mis videos en cualquier estado (en revisión, publicados, limitados, rechazados con motivo)' })
  mine(@CurrentUser() user: AuthUser) {
    return this.videos.mine(user.id);
  }

  @Get(':id')
  @OptionalAuth()
  @ApiOperation({ summary: 'Detalle de un video visible para quien consulta' })
  findOne(@CurrentUser('id') viewerId: string | undefined, @Param('id') id: string) {
    return this.videos.findOne(viewerId ?? null, id);
  }

  @Delete(':id')
  @Auth()
  @ApiOperation({ summary: 'Eliminar un video propio (también lo borra de Cloudinary)' })
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.videos.remove(user, id);
  }

  @Post(':id/like')
  @Auth()
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  like(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.feed.like(userId, id, true);
  }

  @Delete(':id/like')
  @Auth()
  unlike(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.feed.like(userId, id, false);
  }

  @Get(':id/comments')
  @OptionalAuth()
  comments(@CurrentUser('id') viewerId: string | undefined, @Param('id') id: string, @Query() q: CommentsQuery) {
    return this.feed.comments(viewerId ?? null, id, q.cursor, q.focus, q.sort, q.buyers === '1');
  }

  @Post(':id/comments')
  @Auth()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  comment(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: CommentDto) {
    return this.feed.comment(userId, id, dto.body, dto.replyToId, dto.topic);
  }

  @Post('comments/:commentId/like')
  @Auth()
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  likeComment(@CurrentUser('id') userId: string, @Param('commentId') commentId: string) {
    return this.feed.likeComment(userId, commentId, true);
  }

  @Delete('comments/:commentId/like')
  @Auth()
  unlikeComment(@CurrentUser('id') userId: string, @Param('commentId') commentId: string) {
    return this.feed.likeComment(userId, commentId, false);
  }

  @Delete('comments/:commentId')
  @Auth()
  @ApiOperation({ summary: 'Borrar un comentario propio, o cualquiera de mi video' })
  removeComment(@CurrentUser('id') userId: string, @Param('commentId') commentId: string) {
    return this.feed.removeComment(userId, commentId);
  }

  @Post(':id/share')
  @OptionalAuth()
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Sumar una vez compartido (al tocar Compartir)' })
  share(@CurrentUser('id') viewerId: string | undefined, @Param('id') id: string) {
    return this.feed.share(viewerId ?? null, id);
  }

  @Post(':id/view')
  @Auth()
  @HttpCode(200)
  @ApiOperation({ summary: 'Registrar una reproducción (cuenta una vez por usuario y día)' })
  view(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.feed.view(userId, id);
  }
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Página pública de un short: es lo que abre el enlace compartido. El botón abre el short en la app.
@ApiTags('Videos')
@Controller('v')
class VideoPageController {
  constructor(private readonly videos: VideosService) {}

  @Get(':id')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src https:; frame-ancestors 'none'")
  async page(@Param('id') id: string, @Res() res: Response) {
    const v = await this.videos.findOne(null, id).catch(() => null);
    const user = v ? `@${esc(v.owner.username)}` : '';
    const body = v
      ? `${v.thumbnailUrl ? `<img src="${esc(v.thumbnailUrl)}" alt="" width="270" height="480">` : ''}
<p class="u">${user}</p>${v.caption ? `<p>${esc(v.caption)}</p>` : ''}
<a class="b" href="tapza://open/v/${encodeURIComponent(v.id)}">Ver en Ventigo</a>`
      : '<h1>Short no disponible</h1><p>Puede ser privado o haber sido eliminado.</p>';
    res.status(v ? 200 : 404).send(`<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${v ? `Short de ${user}` : 'Short no disponible'} en Ventigo</title>
<meta property="og:title" content="${v ? `Short de ${user} en Ventigo` : 'Ventigo'}"><meta property="og:description" content="${esc(v?.caption || 'Mira este short en Ventigo')}">
${v?.thumbnailUrl ? `<meta property="og:image" content="${esc(v.thumbnailUrl)}">` : ''}
<style>body{margin:0;font-family:system-ui,sans-serif;color:#17121C;text-align:center;padding:32px 24px}img{border-radius:16px;object-fit:cover;max-width:100%;height:auto}
.u{font-weight:700;margin:16px 0 4px}.b{display:inline-block;margin-top:20px;background:#D6006A;color:#fff;
text-decoration:none;font-weight:700;padding:14px 28px;border-radius:999px}</style></head><body>${body}</body></html>`);
  }
}

@ApiTags('Feed')
@Controller()
@OptionalAuth()
class FeedController {
  constructor(private readonly feed: FeedService) {}

  @Get('feed')
  @ApiOperation({ summary: 'Feed vertical por cursor: Para ti (público) o Siguiendo (requiere sesión)' })
  @ApiQuery({ name: 'tab', required: false, enum: ['for_you', 'following'] })
  getFeed(@CurrentUser('id') viewerId: string | undefined, @Query() q: FeedQuery) {
    return this.feed.feed(viewerId ?? null, q.tab ?? 'for_you', q.cursor);
  }

  @Get('explore')
  @ApiOperation({ summary: 'Tendencias de los últimos 30 días, opcionalmente por categoría' })
  explore(@CurrentUser('id') viewerId: string | undefined, @Query() q: ExploreQuery) {
    return this.feed.explore(viewerId ?? null, q.categoryId, q.cursor);
  }

  @Get('search')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Buscar personas (usuario o nombre) y videos (descripción o #etiqueta)' })
  search(@CurrentUser('id') viewerId: string | undefined, @Query() q: SearchQuery) {
    return this.feed.search(viewerId ?? null, q.q);
  }

  @Get('categories')
  categories() {
    return cache().get('categories', 300, () => this.feed.categories());
  }
}

// §4: el administrador gestiona categorías (auditado).
@ApiTags('Admin')
@Controller('admin/categories')
@Auth(UserRole.ADMIN)
class AdminCategoriesController {
  constructor(private readonly prisma: PrismaService) {}

  @Post()
  async create(@CurrentUser('id') actorId: string, @Body() dto: CategoryDto, @Ip() ip: string) {
    const created = await this.prisma.$transaction(async (tx) => {
      const c = await tx.category.create({ data: dto });
      await tx.auditLog.create({ data: { actorId, action: 'category.create', entityType: 'category', entityId: c.id, after: dto as object, ipAddress: ip } });
      return c;
    });
    await cache().drop('categories');
    return created;
  }

  @Patch(':id')
  async update(@CurrentUser('id') actorId: string, @Param('id') id: string, @Body() dto: UpdateCategoryDto, @Ip() ip: string) {
    const updated = await this.prisma.$transaction(async (tx) => {
      const before = await tx.category.findUniqueOrThrow({ where: { id } });
      const c = await tx.category.update({ where: { id }, data: dto });
      await tx.auditLog.create({ data: { actorId, action: 'category.update', entityType: 'category', entityId: id, before, after: c, ipAddress: ip } });
      return c;
    });
    await cache().drop('categories');
    return updated;
  }
}

@Module({
  imports: [MediaModule],
  controllers: [SavedController, MarksController, VideosController, VideoPageController, FeedController, AdminCategoriesController],
  providers: [MarksService, VideosService, FeedService, AiModerationService],
  exports: [FeedService],
})
export class VideosModule {}
