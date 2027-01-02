import { Body, Controller, Delete, Get, HttpCode, Ip, Logger, Module, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  ConnectedSocket, MessageBody, OnGatewayDisconnect, OnGatewayInit, SubscribeMessage, WebSocketGateway,
} from '@nestjs/websockets';
import { UserRole, UserStatus } from '@prisma/client';
import { Namespace, Socket } from 'socket.io';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthModule } from '../auth/auth.module';
import { closeSocketsOnPasswordChange, staleToken } from '../auth/session-cutoff';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { OptionalAuth } from '../auth/guards/optional-jwt.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { CommerceModule } from '../commerce/commerce.module';
import { CloudinaryService } from '../media/cloudinary.service';
import { MediaModule } from '../media/media.module';
import { ChallengeService } from './challenges.service';
import {
  AcceptDto, AdjustCoinsDto, AnswerDto, CreateLiveDto, FinishDto, GameDto, GiftDto, GrantCreditsDto, LaunchDto, LiveQuery, LiveSettingsDto, OfferDto, PlatformChallengeDto,
  ProductRefDto, ResolveChallengeDto, SellersDto, StakeDto, StartChallengeDto,
} from './dto';
import { LiveService } from './live.service';
import { WalletService } from './wallet.service';

@ApiTags('LIVE')
@Controller()
class LiveController {
  constructor(private readonly live: LiveService, private readonly wallet: WalletService, private readonly cloudinary: CloudinaryService) {}

  @Get('lives') @OptionalAuth()
  @ApiOperation({ summary: 'LIVEs al aire ahora' })
  list(@CurrentUser('id') viewerId: string | undefined, @Query() q: LiveQuery) {
    return this.live.list(viewerId ?? null, q.mode);
  }

  @Post('lives') @Auth()
  @ApiOperation({ summary: 'Preparar un LIVE (social o de venta)' })
  async create(@CurrentUser() user: AuthUser, @Body() dto: CreateLiveDto) {
    const thumbnail = dto.thumbnailPublicId ? this.cloudinary.imageUrl(await this.cloudinary.verifyUpload(user.id, 'cover', dto.thumbnailPublicId), 'c_fill,w_1280,h_720') : undefined;
    return this.live.create(user, dto, thumbnail);
  }

  @Get('lives/mine') @Auth()
  @ApiOperation({ summary: 'Mi LIVE abierto, si quedó uno (p. ej. la app se cerró sin terminarlo)' })
  mine(@CurrentUser('id') userId: string) {
    return this.live.mine(userId);
  }

  @Get('lives/scheduled') @OptionalAuth()
  @ApiOperation({ summary: 'LIVEs programados' })
  scheduled(@CurrentUser('id') viewerId: string | undefined) {
    return this.live.scheduled(viewerId ?? null);
  }

  @Post('lives/:id/open') @Auth() @HttpCode(200)
  @ApiOperation({ summary: 'Abrir un LIVE programado para transmitirlo' })
  open(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.live.open(user, id);
  }

  @Delete('lives/:id/schedule') @Auth()
  cancelScheduled(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.live.cancelScheduled(userId, id);
  }

  @Get('lives/:id') @OptionalAuth()
  detail(@CurrentUser('id') viewerId: string | undefined, @Param('id') id: string) {
    return this.live.detail(viewerId ?? null, id);
  }

  @Post('lives/:id/token') @OptionalAuth() @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Token de LiveKit para ver (o transmitir si eres quien lo creó)' })
  token(@CurrentUser() user: AuthUser | undefined, @Param('id') id: string) {
    return this.live.token(user ?? null, id);
  }

  @Post('lives/:id/start') @Auth() @HttpCode(200)
  start(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.live.start(userId, id);
  }

  @Post('lives/:id/obs') @Auth() @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Servidor y clave para transmitir con OBS (solo quien creó el LIVE)' })
  obs(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.live.obs(userId, id);
  }

  @Post('lives/:id/end') @Auth() @HttpCode(200)
  end(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.live.end(userId, id);
  }

  @Get('lives/:id/chat') @OptionalAuth()
  chat(@CurrentUser('id') viewerId: string | undefined, @Param('id') id: string) {
    return this.live.chat(viewerId ?? null, id);
  }

  @Delete('lives/:id/chat/:messageId') @Auth()
  removeChat(@CurrentUser('id') userId: string, @Param('id') id: string, @Param('messageId') messageId: string) {
    return this.live.removeChat(userId, id, messageId);
  }

  @Get('lives/:id/catalog')
  @ApiOperation({ summary: 'Catálogo de la tienda en este LIVE: en pantalla, oferta, próximo o ya mostrado' })
  catalog(@Param('id') id: string) {
    return this.live.catalog(id);
  }

  @Get('lives/:id/stats') @Auth()
  @ApiOperation({ summary: 'Para quien transmite: espectadores, separados y pedidos (cifras, sin nombres)' })
  stats(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.live.stats(userId, id);
  }

  @Patch('lives/:id/settings') @Auth()
  @ApiOperation({ summary: 'Opciones del LIVE (separar comentando, avisos, comentarios): quien mira las recibe al instante' })
  settings(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: LiveSettingsDto) {
    return this.live.updateSettings(userId, id, dto);
  }

  @Put('lives/:id/sellers') @Auth()
  @ApiOperation({ summary: 'Quién vende en este LIVE (tiendas o sucursales). Se puede cambiar a mitad del LIVE' })
  sellers(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: SellersDto) {
    return this.live.setSellers(userId, id, dto.sellers);
  }

  @Post('lives/:id/pin') @Auth() @HttpCode(200)
  pin(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: ProductRefDto) {
    return this.live.pin(userId, id, dto.productId);
  }

  @Post('lives/:id/unpin') @Auth() @HttpCode(200)
  unpin(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: ProductRefDto) {
    return this.live.unpin(userId, id, dto.productId);
  }

  @Post('lives/:id/offers') @Auth()
  offer(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: OfferDto) {
    return this.live.offer(userId, id, dto);
  }

  @Delete('lives/:id/offers') @Auth()
  endOffer(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.live.endOffer(userId, id);
  }

  @Post('lives/:id/games') @Auth()
  @ApiOperation({ summary: 'Lanzar una trivia de 12 s; quienes aciertan ganan un cupón de la tienda' })
  game(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: GameDto) {
    return this.live.startGame(userId, id, dto);
  }

  @Post('games/:id/answer') @Auth() @HttpCode(200)
  answer(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: AnswerDto) {
    return this.live.answer(userId, id, dto.choice);
  }

  @Post('lives/:id/hold') @Auth()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Separar desde el LIVE (aplica la oferta vigente)' })
  hold(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: ProductRefDto) {
    return this.live.hold(userId, id, dto);
  }

  @Get('credits/me') @Auth()
  async credits(@CurrentUser('id') userId: string) {
    return { balanceSeconds: await this.live.creditBalance(userId) };
  }

  @Post('admin/credits') @Auth(UserRole.ADMIN)
  @ApiOperation({ summary: 'Ajuste manual de minutos de LIVE (auditado), mientras no exista la compra de paquetes' })
  grant(@CurrentUser('id') actorId: string, @Body() dto: GrantCreditsDto, @Ip() ip: string) {
    return this.live.grantCredits(actorId, dto.userId, dto.seconds, dto.note, ip);
  }

  @Get('wallet/me') @Auth()
  @ApiOperation({ summary: 'Mis monedas y puntos, y el catálogo de regalos (sin precios en soles ni dónde comprar: regla de Google Play)' })
  myWallet(@CurrentUser('id') userId: string) {
    return this.wallet.me(userId);
  }

  @Post('lives/:id/gifts') @Auth()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({ summary: 'Mandar un regalo a quien transmite (gasta monedas, suma puntos)' })
  gift(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: GiftDto) {
    return this.wallet.sendGift(userId, id, dto.giftId, dto.count);
  }

  @Post('admin/coins') @Auth(UserRole.ADMIN)
  @ApiOperation({ summary: 'Cargar o quitar monedas a mano (auditado), mientras no exista la compra en la web' })
  adjustCoins(@CurrentUser('id') actorId: string, @Body() dto: AdjustCoinsDto, @Ip() ip: string) {
    return this.wallet.adjust(actorId, dto.username, dto.coins, dto.note, ip);
  }
}

@ApiTags('Retos')
@Controller()
class ChallengesController {
  constructor(private readonly challenges: ChallengeService) {}

  @Post('lives/:id/challenges') @Auth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Lanzar un reto a quien transmite, con monedas en el pozo. Si no lo cumple, vuelven' })
  launch(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: LaunchDto) {
    return this.challenges.launch(userId, id, dto);
  }

  @Post('challenges/:id/stakes') @Auth()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  stake(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: StakeDto) {
    return this.challenges.stake(userId, id, dto.coins);
  }

  @Post('challenges/:id/answer') @Auth() @HttpCode(200)
  answer(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: AcceptDto) {
    return this.challenges.answer(userId, id, dto.accept);
  }

  @Post('challenges/:id/finish') @Auth() @HttpCode(200)
  finish(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: FinishDto) {
    return this.challenges.finish(userId, id, dto.done);
  }

  @Get('challenges/me') @Auth()
  @ApiOperation({ summary: 'Mi nivel: retos cumplidos y seguidores' })
  me(@CurrentUser('id') userId: string) {
    return this.challenges.creator(userId);
  }

  @Get('challenges/ventigo') @Auth()
  @ApiOperation({ summary: 'Retos que publica Ventigo: premio según cuánta gente mire' })
  platforms(@CurrentUser('id') userId: string) {
    return this.challenges.platforms(userId);
  }

  @Post('challenges/ventigo/:id/take') @Auth() @HttpCode(200)
  take(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.challenges.take(userId, id);
  }

  @Post('challenges/:id/start') @Auth() @HttpCode(200)
  start(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: StartChallengeDto) {
    return this.challenges.startPlatform(userId, id, dto.liveId);
  }

  @Post('admin/challenges') @Auth(UserRole.ADMIN)
  create(@CurrentUser('id') actorId: string, @Body() dto: PlatformChallengeDto, @Ip() ip: string) {
    return this.challenges.createPlatform(actorId, dto, ip);
  }

  @Post('admin/challenges/:id/close') @Auth(UserRole.ADMIN) @HttpCode(200)
  close(@CurrentUser('id') actorId: string, @Param('id') id: string, @Ip() ip: string) {
    return this.challenges.closePlatform(actorId, id, ip);
  }

  @Get('moderation/challenges') @Auth(UserRole.MODERATOR, UserRole.ADMIN)
  reported() {
    return this.challenges.reported();
  }

  @Post('moderation/challenges/:id/resolve') @Auth(UserRole.ADMIN) @HttpCode(200)
  @ApiOperation({ summary: 'Anular un reto cumplido (mientras los puntos esperan) o descartar las denuncias. Auditado' })
  resolve(@CurrentUser('id') actorId: string, @Param('id') id: string, @Body() dto: ResolveChallengeDto, @Ip() ip: string) {
    return this.challenges.resolveReport(actorId, id, dto.cancel, dto.note, ip);
  }
}

// Sala en tiempo real por LIVE: chat, producto en pantalla, ofertas, trivia y espectadores.
// Se puede mirar sin sesión; para escribir hace falta el token de acceso.
// ponytail: las salas viven en memoria de cada instancia. Con más de una réplica, añadir @socket.io/redis-adapter (ioredis ya está).
@WebSocketGateway({ namespace: '/live', cors: { origin: process.env.CORS_ORIGIN?.split(',') || true } })
class LiveGateway implements OnGatewayInit, OnGatewayDisconnect {
  private readonly log = new Logger(LiveGateway.name);
  // ponytail: total de corazones por LIVE en memoria de esta instancia; se pierde al reiniciar. A la base si hay que guardarlo.
  private readonly hearts = new Map<string, number>();

  constructor(private readonly live: LiveService, private readonly jwt: JwtService, private readonly prisma: PrismaService) {}

  afterInit(server: Namespace) {
    this.live.server = server;
    closeSocketsOnPasswordChange(server, (s) => s.data.user?.id);
  }

  private async user(socket: Socket) {
    if (socket.data.user !== undefined) return socket.data.user as { id: string } | null;
    const token = socket.handshake.auth?.token as string | undefined;
    let user: { id: string } | null = null;
    try {
      const payload = token ? await this.jwt.verifyAsync<{ sub: string; iat: number }>(token) : null;
      const found = payload && (await this.prisma.user.findFirst({ where: { id: payload.sub, status: { notIn: [UserStatus.BANNED, UserStatus.SUSPENDED, UserStatus.DELETED] } }, select: { id: true, passwordChangedAt: true } }));
      user = found && !staleToken(payload.iat, found.passwordChangedAt) ? { id: found.id } : null;
    } catch {
      user = null;
    }
    return (socket.data.user = user);
  }

  @SubscribeMessage('join')
  async join(@ConnectedSocket() socket: Socket, @MessageBody() body: { liveId?: string }) {
    const id = typeof body?.liveId === 'string' ? body.liveId.slice(0, 40) : '';
    if (!id) return { ok: false };
    const user = await this.user(socket);
    if (!(await this.live.canWatch(user?.id ?? null, id))) return { ok: false };
    for (const room of socket.rooms) if (room !== socket.id) socket.leave(room);
    await socket.join(id);
    socket.data.rooms = [id];
    this.live.updatePeak(id);
    return { ok: true, hearts: this.hearts.get(id) ?? 0 };
  }

  @SubscribeMessage('chat')
  async chat(@ConnectedSocket() socket: Socket, @MessageBody() body: { liveId?: string; body?: string; replyToId?: string }) {
    const user = await this.writer(socket);
    if (!user) return { ok: false, error: 'Inicia sesión para comentar' };
    if (typeof body?.liveId !== 'string' || typeof body.body !== 'string') return { ok: false };
    try {
      const r = await this.live.sendChat(user, body.liveId, body.body, typeof body.replyToId === 'string' ? body.replyToId.slice(0, 40) : undefined);
      if (r?.blocked) return { ok: false, error: r.blocked };
      return { ok: !!r, ...(r?.hold && { hold: r.hold }) };
    } catch (e) {
      this.log.warn(e);
      return { ok: false, error: 'No se pudo separar. Inténtalo de nuevo' };
    }
  }

  // La identidad del socket se fija al entrar: antes de escribir se comprueba que la cuenta siga activa y con
  // alguna sesión abierta (suspendida o con la contraseña cambiada, deja de poder escribir).
  private async writer(socket: Socket) {
    const user = await this.user(socket);
    if (!user) return null;
    const ok = await this.prisma.user.count({
      where: { id: user.id, status: { notIn: [UserStatus.BANNED, UserStatus.SUSPENDED, UserStatus.DELETED] }, sessions: { some: { revokedAt: null } } },
    });
    return ok ? user : null;
  }

  // Corazones al estilo TikTok: solo se reparten a la sala, no se guardan.
  @SubscribeMessage('heart')
  async heart(@ConnectedSocket() socket: Socket, @MessageBody() body: { liveId?: string }) {
    const id = typeof body?.liveId === 'string' ? body.liveId.slice(0, 40) : '';
    if (!(await this.user(socket)) || !socket.rooms.has(id)) return;
    if (Date.now() - (socket.data.lastHeart ?? 0) < 300) return;
    socket.data.lastHeart = Date.now();
    if (this.hearts.size > 500) this.hearts.clear(); // LIVE ya terminados
    const total = (this.hearts.get(id) ?? 0) + 1;
    this.hearts.set(id, total);
    socket.to(id).emit('heart', { total });
  }

  // Talla elegida en el aviso «¿Qué talla?» de «Comenta y es tuyo».
  @SubscribeMessage('hold')
  async hold(@ConnectedSocket() socket: Socket, @MessageBody() body: { liveId?: string; productId?: string; option?: string }) {
    const user = await this.writer(socket);
    if (!user) return { ok: false, error: 'Inicia sesión para separar' };
    if (typeof body?.liveId !== 'string' || typeof body.productId !== 'string') return { ok: false };
    const option = typeof body.option === 'string' ? body.option.slice(0, 70) : undefined;
    try {
      if (!this.live.holdAllowed(user.id)) return { ok: true, hold: { status: 'BUSY' } };
      if (!(await this.live.canWatch(user.id, body.liveId))) return { ok: false };
      return { ok: true, hold: await this.live.quickHold(user.id, body.liveId, body.productId.slice(0, 40), option) };
    } catch (e) {
      this.log.warn(e);
      return { ok: false, error: 'No se pudo separar. Inténtalo de nuevo' };
    }
  }

  // «Deshacer» del aviso «¡Es tuyo!».
  @SubscribeMessage('unhold')
  async unhold(@ConnectedSocket() socket: Socket, @MessageBody() body: { liveId?: string; holdId?: string }) {
    const user = await this.user(socket);
    if (!user || typeof body?.liveId !== 'string' || typeof body.holdId !== 'string') return { ok: false };
    try {
      return await this.live.unhold(user.id, body.liveId, body.holdId.slice(0, 40));
    } catch {
      return { ok: false };
    }
  }

  handleDisconnect(socket: Socket) {
    // Al desconectarse ya salió de sus salas: se avisa el nuevo conteo a las que tenía.
    for (const room of (socket.data.rooms as string[] | undefined) ?? []) this.live.updatePeak(room);
  }
}

@Module({
  imports: [AuthModule, CommerceModule, MediaModule],
  controllers: [LiveController, ChallengesController],
  providers: [LiveService, WalletService, ChallengeService, LiveGateway],
  exports: [LiveService],
})
export class LiveModule {}
