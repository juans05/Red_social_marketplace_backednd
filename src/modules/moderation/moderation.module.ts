import { Body, Controller, Get, Ip, Module, Param, ParseEnumPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ReportTargetType, UserRole } from '@prisma/client';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { MediaModule } from '../media/media.module';
import { LiveModule } from '../live/live.module';
import { ListingType, ModerationService } from './moderation.service';
import { ApproveDto, CreateReportDto, RejectDto, ResolveReportDto } from './dto';

const LISTING = new ParseEnumPipe({ LIVE: ReportTargetType.LIVE, PRODUCT: ReportTargetType.PRODUCT });

@ApiTags('Reports')
@Controller('reports')
class ReportsController {
  constructor(private readonly moderation: ModerationService) {}

  @Post()
  @Auth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Denunciar un video o un mensaje del chat (COPYRIGHT, solo videos, exige los datos del titular)' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateReportDto) {
    return this.moderation.report(user, dto);
  }
}

// MODERATOR y ADMIN deciden retiros: ambos exigen sesión con MFA (RolesGuard).
@ApiTags('Moderation')
@Controller('moderation/videos')
@Auth(UserRole.MODERATOR, UserRole.ADMIN)
class ModerationController {
  constructor(private readonly moderation: ModerationService) {}

  @Get()
  @ApiOperation({ summary: 'Cola de videos pendientes (denunciados primero), con denuncias y strikes del autor' })
  queue() {
    return this.moderation.queue();
  }

  @Post(':id/approve')
  @ApiOperation({ summary: 'Aprobar y publicar; descarta las denuncias abiertas (auditado)' })
  approve(@CurrentUser('id') actorId: string, @Param('id') id: string, @Body() dto: ApproveDto, @Ip() ip: string) {
    return this.moderation.approve(actorId, id, dto, ip);
  }

  @Post(':id/reject')
  @ApiOperation({ summary: 'Rechazar o retirar; borra el archivo, bloquea su resubida y suma strike (auditado)' })
  reject(@CurrentUser('id') actorId: string, @Param('id') id: string, @Body() dto: RejectDto, @Ip() ip: string) {
    return this.moderation.reject(actorId, id, dto, ip);
  }
}

@ApiTags('Moderation')
@Controller('moderation/messages')
@Auth(UserRole.MODERATOR, UserRole.ADMIN)
class MessageModerationController {
  constructor(private readonly moderation: ModerationService) {}

  @Get()
  @ApiOperation({ summary: 'Mensajes del chat denunciados, con denuncias y strikes del autor' })
  queue() {
    return this.moderation.messageQueue();
  }

  @Post(':id/remove')
  @ApiOperation({ summary: 'Borrar el mensaje y sumar strike al autor (auditado)' })
  remove(@CurrentUser('id') actorId: string, @Param('id') id: string, @Ip() ip: string) {
    return this.moderation.resolveMessage(actorId, id, true, ip);
  }

  @Post(':id/dismiss')
  @ApiOperation({ summary: 'Descartar las denuncias del mensaje (auditado)' })
  dismiss(@CurrentUser('id') actorId: string, @Param('id') id: string, @Ip() ip: string) {
    return this.moderation.resolveMessage(actorId, id, false, ip);
  }
}

@ApiTags('Moderation')
@Controller('moderation/reports')
@Auth(UserRole.MODERATOR, UserRole.ADMIN)
class ListingModerationController {
  constructor(private readonly moderation: ModerationService) {}

  @Get(':type')
  @ApiOperation({ summary: 'LIVE o productos (type = LIVE | PRODUCT) con denuncias abiertas' })
  queue(@Param('type', LISTING) type: ListingType) {
    return this.moderation.listingQueue(type);
  }

  @Post(':type/:id/resolve')
  @ApiOperation({ summary: 'Cortar el LIVE / retirar el producto y sumar strike, o descartar las denuncias (auditado)' })
  resolve(@CurrentUser('id') actorId: string, @Param('type', LISTING) type: ListingType, @Param('id') id: string, @Body() dto: ResolveReportDto, @Ip() ip: string) {
    return this.moderation.resolveListing(actorId, type, id, dto, ip);
  }
}

@Module({
  imports: [MediaModule, LiveModule],
  controllers: [ReportsController, ModerationController, MessageModerationController, ListingModerationController],
  providers: [ModerationService],
})
export class ModerationModule {}
