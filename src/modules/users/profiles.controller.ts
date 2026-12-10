import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import { Response } from 'express';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { BlockKind } from '@prisma/client';
import { IsEnum, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { OptionalAuth } from '../auth/guards/optional-jwt.guard';
import { FeedService } from '../videos/feed.service';
import { SocialService } from './social.service';

class BlockDto {
  @IsOptional() @IsEnum(BlockKind) kind?: BlockKind;
}
class CursorQuery {
  @IsOptional() @IsString() @MaxLength(40) cursor?: string;
}
class FollowListQuery {
  @IsOptional() @Matches(/^\d{1,6}$/) cursor?: string;
  @IsOptional() @IsString() @MaxLength(50) q?: string;
}

// Rutas sobre "mí" (lista de bloqueos, notificaciones). Van antes que /users/:username.
@ApiTags('Users')
@Controller('users/me')
@Auth()
export class MeSocialController {
  constructor(private readonly social: SocialService) {}

  @Get('blocks')
  @ApiOperation({ summary: 'Cuentas que bloqueé o silencié' })
  blocks(@CurrentUser('id') me: string) {
    return this.social.blocks(me);
  }

  @Get('friends')
  @ApiOperation({ summary: 'Amigos (se siguen mutuamente) y si están en mis mejores amigos' })
  friends(@CurrentUser('id') me: string) {
    return this.social.friends(me);
  }

  @Put('close-friends/:id')
  @ApiOperation({ summary: 'Agregar un amigo a mis mejores amigos (no se le avisa)' })
  addCloseFriend(@CurrentUser('id') me: string, @Param('id') id: string) {
    return this.social.addCloseFriend(me, id);
  }

  @Delete('close-friends/:id')
  removeCloseFriend(@CurrentUser('id') me: string, @Param('id') id: string) {
    return this.social.removeCloseFriend(me, id);
  }

  @Delete('followers/:id')
  @ApiOperation({ summary: 'Quitar a alguien de mis seguidores (no se le avisa)' })
  removeFollower(@CurrentUser('id') me: string, @Param('id') id: string) {
    return this.social.removeFollower(me, id);
  }

  @Get('notifications')
  notifications(@CurrentUser('id') me: string, @Query() q: CursorQuery) {
    return this.social.notifications(me, q.cursor);
  }

  @Post('notifications/read')
  @HttpCode(200)
  readAll(@CurrentUser('id') me: string) {
    return this.social.readAll(me);
  }
}

@ApiTags('Users')
@Controller('users')
export class ProfilesController {
  constructor(private readonly social: SocialService, private readonly feed: FeedService) {}

  @Get(':username')
  @OptionalAuth()
  @ApiOperation({ summary: 'Perfil público con contadores y relación con quien consulta' })
  profile(@CurrentUser('id') viewerId: string | undefined, @Param('username') username: string) {
    return this.social.profile(viewerId ?? null, username);
  }

  @Get(':username/videos')
  @OptionalAuth()
  async videos(@CurrentUser('id') viewerId: string | undefined, @Param('username') username: string, @Query() q: CursorQuery) {
    const p = await this.social.profile(viewerId ?? null, username);
    return this.feed.profileVideos(viewerId ?? null, p.id, q.cursor);
  }

  @Get(':username/followers')
  @OptionalAuth()
  @ApiOperation({ summary: 'Seguidores de un perfil (buscador q, página con cursor)' })
  followers(@CurrentUser('id') viewerId: string | undefined, @Param('username') username: string, @Query() q: FollowListQuery) {
    return this.social.followList(viewerId ?? null, username, 'followers', q.q, Number(q.cursor) || 0);
  }

  @Get(':username/following')
  @OptionalAuth()
  @ApiOperation({ summary: 'Cuentas que sigue un perfil (buscador q, página con cursor)' })
  following(@CurrentUser('id') viewerId: string | undefined, @Param('username') username: string, @Query() q: FollowListQuery) {
    return this.social.followList(viewerId ?? null, username, 'following', q.q, Number(q.cursor) || 0);
  }

  @Post(':id/follow')
  @Auth()
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } }) // freno a bots de follow masivo
  follow(@CurrentUser('id') me: string, @Param('id') id: string) {
    return this.social.follow(me, id);
  }

  @Delete(':id/follow')
  @Auth()
  unfollow(@CurrentUser('id') me: string, @Param('id') id: string) {
    return this.social.unfollow(me, id);
  }

  @Post(':id/block')
  @Auth()
  @HttpCode(200)
  @ApiOperation({ summary: 'Bloquear (BLOCK, por defecto) o silenciar (MUTE) una cuenta' })
  block(@CurrentUser('id') me: string, @Param('id') id: string, @Body() dto: BlockDto) {
    return this.social.block(me, id, dto.kind ?? BlockKind.BLOCK);
  }

  @Delete(':id/block')
  @Auth()
  unblock(@CurrentUser('id') me: string, @Param('id') id: string) {
    return this.social.unblock(me, id);
  }
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Página pública del perfil: es lo que abre el QR o el enlace compartido. El botón abre la app.
@ApiTags('Users')
@Controller('u')
export class ProfilePageController {
  constructor(private readonly social: SocialService) {}

  @Get(':username')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src https:; frame-ancestors 'none'")
  async page(@Param('username') username: string, @Res() res: Response) {
    const p = await this.social.profile(null, username).catch(() => null);
    const name = esc(p?.displayName ?? 'Perfil no disponible');
    const body = p
      ? `${p.avatarUrl ? `<img src="${esc(p.avatarUrl)}" alt="" width="96" height="96">` : ''}
<h1>${name}</h1><p class="u">@${esc(p.username)}</p>${p.bio ? `<p>${esc(p.bio)}</p>` : ''}
<a class="b" href="tapza://open/u/${encodeURIComponent(p.username)}">Abrir en Ventigo</a>`
      : '<h1>Perfil no disponible</h1>';
    res.status(p ? 200 : 404).send(`<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${name} en Ventigo</title>
<meta property="og:title" content="${name} (@${esc(p?.username)}) en Ventigo"><meta property="og:description" content="${esc(p?.bio ?? 'Sígueme en Ventigo')}">
${p?.avatarUrl ? `<meta property="og:image" content="${esc(p.avatarUrl)}">` : ''}
<style>body{margin:0;font-family:system-ui,sans-serif;color:#17121C;text-align:center;padding:48px 24px}img{border-radius:50%;object-fit:cover}
h1{margin:16px 0 4px;font-size:24px}.u{color:#6A6170;margin:0 0 12px}.b{display:inline-block;margin-top:20px;background:#D6006A;color:#fff;
text-decoration:none;font-weight:700;padding:14px 28px;border-radius:999px}</style></head><body>${body}</body></html>`);
  }
}
