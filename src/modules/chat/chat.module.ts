import { BadRequestException, Body, Controller, Get, HttpCode, Injectable, Module, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { OnGatewayConnection, OnGatewayInit, WebSocketGateway } from '@nestjs/websockets';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Namespace, Socket } from 'socket.io';
import { Throttle } from '@nestjs/throttler';
import { BlockKind, StoreStatus, UserStatus } from '@prisma/client';
import { IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthModule } from '../auth/auth.module';
import { closeSocketsOnPasswordChange, staleToken } from '../auth/session-cutoff';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PushModule } from '../push/push.module';
import { PushService } from '../push/push.service';
import { HIDDEN_OWNER } from '../videos/feed.service';

class StartDto {
  @IsString() @MaxLength(40) userId: string;
}
class MessageDto {
  @IsString() @Length(1, 1000) body: string;
}
class MessagesQuery {
  @IsOptional() @IsString() @MaxLength(40) before?: string; // id del mensaje más antiguo ya cargado
}

const USER_CARD = { id: true, username: true, displayName: true, avatarUrl: true } as const;
const PAGE = 30;

// Chat 1 a 1: entre amigos (se siguen mutuamente), a cualquier tienda activa, y y una tienda puede responder a quien le escribió.
// Con bloqueo o sin permiso se puede leer el historial, no escribir.
@Injectable()
export class ChatService {
  server?: Namespace; // lo pone ChatGateway al iniciar
  constructor(private readonly prisma: PrismaService, private readonly push: PushService) {}

  private async canWrite(a: string, b: string) {
    const [block, visible] = await Promise.all([
      this.prisma.block.findFirst({ where: { kind: BlockKind.BLOCK, OR: [{ blockerId: a, blockedId: b }, { blockerId: b, blockedId: a }] }, select: { blockerId: true } }),
      this.prisma.user.count({ where: { id: b, deletedAt: null, status: { notIn: HIDDEN_OWNER } } }), // cuenta suspendida o borrada: no recibe mensajes
    ]);
    if (block || visible !== 1) return false;
    const follows = await this.prisma.follow.count({ where: { OR: [{ followerId: a, followedId: b }, { followerId: b, followedId: a }] } });
    if (follows === 2) return true;
    // Comprador → tienda: una tienda activa recibe mensajes de cualquiera.
    if (await this.prisma.store.count({ where: { ownerId: b, status: StoreStatus.ACTIVE } })) return true;
    // Tienda → comprador: solo para responder a quien ya escribió, así nadie manda publicidad a desconocidos.
    // Sin tienda no hay respuesta: si no, quien te dejó de seguir podría recibir mensajes tuyos para siempre.
    if (!(await this.prisma.store.count({ where: { ownerId: a, status: StoreStatus.ACTIVE } }))) return false;
    return (await this.prisma.directMessage.count({ where: { senderId: b, conversation: { members: { some: { userId: a } } } } })) > 0;
  }

  // Conversación existente o nueva con un amigo. La clave del par evita duplicados.
  async start(me: string, userId: string) {
    if (me === userId) throw new BadRequestException('No puedes chatear contigo');
    const other = await this.prisma.user.findFirst({ where: { id: userId, deletedAt: null, status: { notIn: HIDDEN_OWNER } }, select: USER_CARD });
    if (!other) throw new NotFoundException('Perfil no disponible');
    if (!(await this.canWrite(me, userId))) throw new BadRequestException({ code: 'CHAT_CLOSED', message: 'Solo puedes escribir a tiendas y a personas que se siguen mutuamente contigo' });
    const pairKey = [me, userId].sort().join(':');
    const c = await this.prisma.conversation.upsert({
      where: { pairKey },
      create: { pairKey, members: { create: [{ userId: me }, { userId }] } },
      update: {},
      select: { id: true },
    });
    return { id: c.id, other, canWrite: true };
  }

  private async member(me: string, id: string) {
    const c = await this.prisma.conversation.findFirst({
      where: { id, members: { some: { userId: me } } },
      select: { id: true, members: { where: { userId: { not: me } }, select: { user: { select: USER_CARD } } } },
    });
    if (!c) throw new NotFoundException('Conversación no encontrada');
    return { id: c.id, other: c.members[0].user };
  }

  async list(me: string) {
    const rows = await this.prisma.conversationMember.findMany({
      where: { userId: me, conversation: { lastMessageAt: { not: null } } },
      orderBy: { conversation: { lastMessageAt: 'desc' } },
      take: 100,
      select: {
        lastReadAt: true,
        conversation: {
          select: {
            id: true, lastMessageAt: true,
            members: { where: { userId: { not: me } }, select: { user: { select: USER_CARD } } },
            messages: { orderBy: { createdAt: 'desc' }, take: 1, select: { body: true, senderId: true, createdAt: true } },
          },
        },
      },
    });
    const unread = await this.unreadByConversation(me, rows.map((r) => ({ id: r.conversation.id, lastReadAt: r.lastReadAt })));
    return rows.map(({ conversation: c }) => ({
      id: c.id, other: c.members[0]?.user ?? null, lastMessage: c.messages[0] ?? null, lastMessageAt: c.lastMessageAt, unread: unread.get(c.id) ?? 0,
    }));
  }

  private async unreadByConversation(me: string, convs: { id: string; lastReadAt: Date | null }[]) {
    const counts = await Promise.all(convs.map((c) => this.prisma.directMessage.count({
      where: { conversationId: c.id, senderId: { not: me }, ...(c.lastReadAt && { createdAt: { gt: c.lastReadAt } }) },
    })));
    return new Map(convs.map((c, i) => [c.id, counts[i]]));
  }

  // Total de chats con mensajes sin leer (para el globo de la pestaña).
  async unread(me: string) {
    const mine = await this.prisma.conversationMember.findMany({ where: { userId: me }, select: { conversationId: true, lastReadAt: true }, take: 200 });
    const m = await this.unreadByConversation(me, mine.map((x) => ({ id: x.conversationId, lastReadAt: x.lastReadAt })));
    return { chats: [...m.values()].filter((n) => n > 0).length };
  }

  // Mensajes del más nuevo al más antiguo. Leer marca la conversación como leída.
  async messages(me: string, id: string, before?: string) {
    const c = await this.member(me, id);
    const anchor = before ? await this.prisma.directMessage.findFirst({ where: { id: before, conversationId: id }, select: { createdAt: true } }) : null;
    const items = await this.prisma.directMessage.findMany({
      where: { conversationId: id, ...(anchor && { createdAt: { lt: anchor.createdAt } }) },
      orderBy: { createdAt: 'desc' },
      take: PAGE,
      select: { id: true, body: true, senderId: true, createdAt: true },
    });
    if (!before) await this.prisma.conversationMember.update({ where: { conversationId_userId: { conversationId: id, userId: me } }, data: { lastReadAt: new Date() } });
    return { ...c, canWrite: await this.canWrite(me, c.other.id), items, hasMore: items.length === PAGE };
  }

  async send(me: string, id: string, body: string) {
    const c = await this.member(me, id);
    const text = body.trim();
    if (!text) throw new BadRequestException('Escribe un mensaje');
    if (!(await this.canWrite(me, c.other.id))) throw new BadRequestException({ code: 'CHAT_CLOSED', message: 'Ya no pueden escribirse' });
    const now = new Date();
    const [m] = await this.prisma.$transaction([
      this.prisma.directMessage.create({ data: { conversationId: id, senderId: me, body: text, createdAt: now }, select: { id: true, body: true, senderId: true, createdAt: true } }),
      this.prisma.conversation.update({ where: { id }, data: { lastMessageAt: now } }),
      this.prisma.conversationMember.update({ where: { conversationId_userId: { conversationId: id, userId: me } }, data: { lastReadAt: now } }),
    ]);
    // Aviso en tiempo real a los dos (el emisor puede tener la app abierta en otro teléfono).
    this.server?.to([`u:${c.other.id}`, `u:${me}`]).emit('message', { conversationId: id, message: m });
    // Al celular de quien recibe. Sin esperar: si Firebase falla, el mensaje igual queda enviado.
    void this.pushMessage(me, c.other.id, id, text).catch(() => {});
    return m;
  }

  private async pushMessage(from: string, to: string, conversationId: string, text: string) {
    const sender = await this.prisma.user.findUnique({ where: { id: from }, select: { displayName: true, username: true } });
    await this.push.toUser(to, sender?.displayName || `@${sender?.username}`, text.length > 120 ? `${text.slice(0, 119)}…` : text, { type: 'CHAT', conversationId, senderId: from }, conversationId);
  }
}

@ApiTags('Chat')
@Controller('chats')
@Auth()
class ChatController {
  constructor(private readonly chat: ChatService) {}

  @Get()
  @ApiOperation({ summary: 'Mis chats, del más reciente al más antiguo, con no leídos' })
  list(@CurrentUser('id') me: string) { return this.chat.list(me); }

  @Get('unread')
  unread(@CurrentUser('id') me: string) { return this.chat.unread(me); }

  @Post() @HttpCode(200)
  @ApiOperation({ summary: 'Abrir (o crear) el chat con un amigo o con una tienda' })
  start(@CurrentUser('id') me: string, @Body() dto: StartDto) { return this.chat.start(me, dto.userId); }

  @Get(':id/messages')
  messages(@CurrentUser('id') me: string, @Param('id') id: string, @Query() q: MessagesQuery) { return this.chat.messages(me, id, q.before); }

  @Post(':id/messages')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  send(@CurrentUser('id') me: string, @Param('id') id: string, @Body() dto: MessageDto) { return this.chat.send(me, id, dto.body); }
}

// Avisos de mensajes nuevos. Sin token válido se desconecta; la app reconecta tras renovar la sesión.
// ponytail: salas en memoria de la instancia; con más de una réplica, @socket.io/redis-adapter.
@WebSocketGateway({ namespace: '/chat', cors: { origin: process.env.CORS_ORIGIN?.split(',') || true } })
class ChatGateway implements OnGatewayInit, OnGatewayConnection {
  constructor(private readonly chat: ChatService, private readonly jwt: JwtService, private readonly prisma: PrismaService) {}

  afterInit(server: Namespace) {
    this.chat.server = server;
    closeSocketsOnPasswordChange(server, (s) => s.data.userId);
  }

  async handleConnection(socket: Socket) {
    try {
      const { sub, exp, iat } = await this.jwt.verifyAsync<{ sub: string; exp: number; iat: number }>(String(socket.handshake.auth?.token ?? ''));
      const user = await this.prisma.user.findFirst({ where: { id: sub, deletedAt: null, status: { notIn: [UserStatus.BANNED, UserStatus.SUSPENDED, UserStatus.DELETED] } }, select: { passwordChangedAt: true } });
      if (!user || staleToken(iat, user.passwordChangedAt)) throw new Error('inactive');
      socket.data.userId = sub;
      await socket.join(`u:${sub}`);
      // Al vencer el token se corta: la app renueva la sesión y reconecta. Así una sesión cerrada o una
      // cuenta suspendida deja de recibir mensajes como mucho cuando vence su token de acceso (15 min).
      const timer = setTimeout(() => {
        socket.emit('unauthorized');
        socket.disconnect(true);
      }, Math.max(0, exp * 1000 - Date.now()));
      socket.once('disconnect', () => clearTimeout(timer));
    } catch {
      socket.emit('unauthorized');
      socket.disconnect(true);
    }
  }
}

@Module({ imports: [AuthModule, PushModule], controllers: [ChatController], providers: [ChatService, ChatGateway] })
export class ChatModule {}
