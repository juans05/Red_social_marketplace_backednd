import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { BlockKind } from '@prisma/client';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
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
