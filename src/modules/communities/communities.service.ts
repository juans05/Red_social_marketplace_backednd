import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { CommunityPaymentStatus, CommunityRole, NotificationType, PaymentMethod, PostCategory, Prisma, VideoStatus } from '@prisma/client';
import { randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { slugify } from '../commerce/commerce.service';
import { CloudinaryService } from '../media/cloudinary.service';
import { CommunityDto, CommunityPaymentDto, CourseDto, EventDto, LessonDto, MembershipDto, PostDto } from './dto';

// Niveles por puntos (me gusta recibidos dentro de la comunidad). Cada nivel cuesta más que el anterior.
export const LEVELS = [0, 5, 20, 65, 155, 515, 2015, 8015, 33015];
export const levelOf = (points: number) => LEVELS.filter((t) => points >= t).length;

const USER_CARD = { id: true, username: true, displayName: true, avatarUrl: true } satisfies Prisma.UserSelect;
const COMMUNITY_CARD = { id: true, slug: true, name: true, description: true, coverUrl: true, memberCount: true, price: true, owner: { select: USER_CARD } } satisfies Prisma.CommunitySelect;
export const PERIOD_DAYS = 30; // un pago = 30 días de acceso

// Acceso vigente: comunidad gratis, miembro sin vencimiento (dueño o de antes del cobro) o pago al día.
export const hasAccess = (price: unknown, paidUntil: Date | null, now = new Date()) => price == null || paidUntil == null || paidUntil > now;
const PAGE = 20;
const STAFF: CommunityRole[] = [CommunityRole.OWNER, CommunityRole.MODERATOR];

@Injectable()
export class CommunitiesService {
  constructor(private readonly prisma: PrismaService, private readonly cloudinary: CloudinaryService) {}

  list(q?: string) {
    return this.prisma.community.findMany({
      where: { deletedAt: null, ...(q && { OR: [{ name: { contains: q, mode: 'insensitive' } }, { description: { contains: q, mode: 'insensitive' } }] }) },
      orderBy: [{ memberCount: 'desc' }, { createdAt: 'desc' }],
      take: 30,
      select: COMMUNITY_CARD,
    });
  }

  async mine(userId: string) {
    const rows = await this.prisma.communityMember.findMany({
      where: { userId, community: { deletedAt: null } }, orderBy: { joinedAt: 'desc' },
      select: { role: true, points: true, paidUntil: true, community: { select: COMMUNITY_CARD } },
    });
    return rows.map((r) => ({ ...r.community, role: r.role, level: levelOf(r.points), active: hasAccess(r.community.price, r.paidUntil) }));
  }

  async create(user: AuthUser, dto: CommunityDto) {
    if (!user.emailVerifiedAt) throw new ForbiddenException({ code: 'EMAIL_NOT_VERIFIED', message: 'Verifica tu correo para crear una comunidad' });
    if ((await this.prisma.community.count({ where: { ownerId: user.id, deletedAt: null } })) >= 3) {
      throw new BadRequestException('Puedes crear hasta 3 comunidades');
    }
    const coverUrl = dto.coverPublicId ? this.cloudinary.imageUrl(await this.cloudinary.verifyUpload(user.id, 'cover', dto.coverPublicId), 'c_fill,w_1200,h_600') : undefined;
    return this.prisma.community.create({
      data: {
        ownerId: user.id, name: dto.name, description: dto.description, coverUrl, memberCount: 1,
        slug: `${slugify(dto.name)}-${randomBytes(3).toString('hex')}`,
        members: { create: { userId: user.id, role: CommunityRole.OWNER } },
      },
      select: COMMUNITY_CARD,
    });
  }

  private async member(communityId: string, userId: string) {
    const m = await this.prisma.communityMember.findUnique({
      where: { communityId_userId: { communityId, userId } },
      select: { role: true, points: true, paidUntil: true, community: { select: { price: true } } },
    });
    return m && { role: m.role, points: m.points, paidUntil: m.paidUntil, active: hasAccess(m.community.price, m.paidUntil) };
  }

  private async requireMember(communityId: string, userId: string, staff = false) {
    const m = await this.member(communityId, userId);
    if (!m) throw new ForbiddenException({ code: 'NOT_MEMBER', message: 'Únete a la comunidad para participar' });
    if (!m.active) throw new ForbiddenException({ code: 'MEMBERSHIP_EXPIRED', message: 'Tu membresía venció. Renuévala para seguir participando' });
    if (staff && !STAFF.includes(m.role)) throw new ForbiddenException('Solo el dueño o los moderadores');
    return m;
  }

  async detail(viewerId: string | null, slugOrId: string) {
    const c = await this.prisma.community.findFirst({
      where: { OR: [{ slug: slugOrId }, { id: slugOrId }], deletedAt: null },
      select: {
        ...COMMUNITY_CARD, yapeNumber: true, plinNumber: true, culqiPublicKey: true, createdAt: true,
        _count: { select: { courses: true, posts: { where: { deletedAt: null } }, payments: { where: { status: CommunityPaymentStatus.UNDER_REVIEW } } } },
      },
    });
    if (!c) throw new NotFoundException('Comunidad no encontrada');
    const m = viewerId ? await this.member(c.id, viewerId) : null;
    const pending = viewerId
      ? await this.prisma.communityPayment.findFirst({ where: { communityId: c.id, userId: viewerId, status: CommunityPaymentStatus.UNDER_REVIEW }, select: { id: true, method: true, amount: true, createdAt: true } })
      : null;
    const { _count, yapeNumber, plinNumber, culqiPublicKey, ...rest } = c;
    return {
      ...rest, courses: _count.courses, posts: _count.posts,
      culqi: culqiPublicKey != null, // se puede pagar con tarjeta o Yape dentro de la app
      // Los números de pago se muestran solo con sesión (para pagar hay que estar dentro).
      ...(viewerId && rest.price != null && { yapeNumber, plinNumber }),
      me: m && {
        role: m.role, points: m.points, level: levelOf(m.points), nextLevelAt: LEVELS[levelOf(m.points)] ?? null, paidUntil: m.paidUntil, active: m.active,
        ...(m.role === CommunityRole.OWNER && { pendingPayments: _count.payments }),
      },
      pendingPayment: pending,
    };
  }

  // Gratis: unirse es un toque. De pago: se entra al aprobarse el primer pago (ver pay / activate).
  async join(userId: string, id: string) {
    const c = await this.prisma.community.findFirst({ where: { id, deletedAt: null }, select: { id: true, price: true } });
    if (!c) throw new NotFoundException('Comunidad no encontrada');
    if (c.price != null) throw new BadRequestException({ code: 'PAYMENT_REQUIRED', message: 'Esta comunidad es de pago: envía tu pago para entrar' });
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.communityMember.createMany({ data: [{ communityId: id, userId }], skipDuplicates: true });
      if (count) await tx.community.update({ where: { id }, data: { memberCount: { increment: 1 } } });
    });
    return this.detail(userId, id);
  }

  async leave(userId: string, id: string) {
    const m = await this.member(id, userId);
    if (m?.role === CommunityRole.OWNER) throw new BadRequestException('El dueño no puede salir de su comunidad');
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.communityMember.deleteMany({ where: { communityId: id, userId } });
      if (count) await tx.community.update({ where: { id }, data: { memberCount: { decrement: 1 } } });
    });
    return { ok: true };
  }

  // ---------- Membresía de pago ----------

  async setMembership(userId: string, id: string, dto: MembershipDto) {
    const m = await this.member(id, userId);
    if (m?.role !== CommunityRole.OWNER) throw new ForbiddenException('Solo el dueño define el precio');
    const price = dto.price ?? null;
    const { culqiPublicKey } = await this.prisma.community.findUniqueOrThrow({ where: { id }, select: { culqiPublicKey: true } });
    if (price != null && !dto.yapeNumber && !dto.plinNumber && !culqiPublicKey) throw new BadRequestException('Agrega tu Yape o Plin, o conecta Culqi, para recibir los pagos');
    if (price != null && culqiPublicKey && price < 3) throw new BadRequestException('Con pago por tarjeta el precio mínimo es S/ 3');
    await this.prisma.community.update({ where: { id }, data: { price, yapeNumber: dto.yapeNumber ?? null, plinNumber: dto.plinNumber ?? null } });
    return this.detail(userId, id);
  }

  // El miembro paga al Yape/Plin del dueño y sube el comprobante; el dueño lo revisa.
  async pay(userId: string, id: string, dto: CommunityPaymentDto) {
    const c = await this.prisma.community.findFirst({ where: { id, deletedAt: null }, select: { id: true, ownerId: true, price: true, yapeNumber: true, plinNumber: true } });
    if (!c) throw new NotFoundException('Comunidad no encontrada');
    if (c.price == null) throw new BadRequestException('Esta comunidad es gratis');
    if (c.ownerId === userId) throw new BadRequestException('Eres el dueño de esta comunidad');
    if ((dto.method === 'YAPE' && !c.yapeNumber) || (dto.method === 'PLIN' && !c.plinNumber)) throw new BadRequestException('La comunidad no recibe pagos por ese medio');
    if (await this.prisma.communityPayment.count({ where: { communityId: id, userId, status: CommunityPaymentStatus.UNDER_REVIEW } })) {
      throw new ConflictException({ code: 'PAYMENT_PENDING', message: 'Ya enviaste un pago que el dueño está revisando' });
    }
    const file = await this.cloudinary.verifyUpload(userId, 'receipt', dto.receiptPublicId);
    try {
      await this.prisma.communityPayment.create({
        data: {
          communityId: id, userId, amount: c.price, method: dto.method as PaymentMethod, evidenceUrl: this.cloudinary.imageUrl(file, 'c_limit,w_1200'),
          providerRef: dto.operationCode ? `manual:${id}:${dto.operationCode}` : null,
        },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Ese código de operación ya se usó');
      throw e;
    }
    await this.notify(c.ownerId, { kind: 'COMMUNITY_PAYMENT_PENDING', communityId: id });
    return this.detail(userId, id);
  }

  // Pagos por revisar (solo el dueño: el dinero llega a su Yape/Plin).
  async payments(userId: string, id: string) {
    const m = await this.member(id, userId);
    if (m?.role !== CommunityRole.OWNER) throw new ForbiddenException('Solo el dueño revisa los pagos');
    return this.prisma.communityPayment.findMany({
      where: { communityId: id, status: CommunityPaymentStatus.UNDER_REVIEW },
      orderBy: { createdAt: 'asc' },
      take: 100,
      select: { id: true, amount: true, currency: true, method: true, evidenceUrl: true, providerRef: true, createdAt: true, user: { select: USER_CARD } },
    });
  }

  async reviewPayment(userId: string, paymentId: string, approve: boolean, reason?: string) {
    const p = await this.prisma.communityPayment.findFirst({
      where: { id: paymentId, community: { ownerId: userId } },
      select: { id: true, communityId: true, userId: true },
    });
    if (!p) throw new NotFoundException('Pago no encontrado');
    const periodEnd = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.communityPayment.updateMany({
        where: { id: p.id, status: CommunityPaymentStatus.UNDER_REVIEW },
        data: { status: approve ? CommunityPaymentStatus.APPROVED : CommunityPaymentStatus.REJECTED, reviewedAt: new Date(), reason },
      });
      if (!count) throw new ConflictException('Este pago ya fue revisado');
      if (!approve) return null;
      const end = await this.activate(tx, p.communityId, p.userId);
      await tx.communityPayment.update({ where: { id: p.id }, data: { periodEnd: end } });
      return end;
    });
    await this.notify(p.userId, { kind: approve ? 'COMMUNITY_PAYMENT_APPROVED' : 'COMMUNITY_PAYMENT_REJECTED', communityId: p.communityId, ...(periodEnd && { paidUntil: periodEnd.toISOString() }), ...(reason && { reason }) });
    return { id: p.id, approved: approve, paidUntil: periodEnd };
  }

  // Suma PERIOD_DAYS al acceso (desde hoy o desde donde vencía, si renovó antes). Es lo que llamará una pasarela.
  async activate(tx: Prisma.TransactionClient, communityId: string, userId: string, now = new Date()) {
    const m = await tx.communityMember.findUnique({ where: { communityId_userId: { communityId, userId } }, select: { paidUntil: true } });
    const from = m?.paidUntil && m.paidUntil > now ? m.paidUntil : now;
    const paidUntil = new Date(from.getTime() + PERIOD_DAYS * 86_400_000);
    if (m) await tx.communityMember.update({ where: { communityId_userId: { communityId, userId } }, data: { paidUntil } });
    else {
      await tx.communityMember.create({ data: { communityId, userId, paidUntil } });
      await tx.community.update({ where: { id: communityId }, data: { memberCount: { increment: 1 } } });
    }
    return paidUntil;
  }

  private async notify(userId: string, payload: Prisma.InputJsonObject & { communityId: string }) {
    const c = await this.prisma.community.findUnique({ where: { id: payload.communityId }, select: { slug: true } }); // para abrirla desde el aviso
    return this.prisma.notification.create({ data: { userId, type: NotificationType.SYSTEM, payload: { ...payload, ...(c && { slug: c.slug }) } } }).catch(() => undefined);
  }

  // ---------- Publicaciones ----------

  async posts(userId: string, id: string, category?: PostCategory, cursor?: string) {
    await this.requireMember(id, userId);
    const rows = await this.prisma.communityPost.findMany({
      where: { communityId: id, deletedAt: null, ...(category && { category }) },
      orderBy: [{ pinnedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'desc' }],
      take: PAGE + 1,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      select: {
        id: true, category: true, title: true, body: true, imageUrl: true, pinnedAt: true, likeCount: true, commentCount: true, createdAt: true,
        author: { select: { ...USER_CARD, memberships: { where: { communityId: id }, select: { points: true } } } },
        likes: { where: { userId }, select: { userId: true } },
      },
    });
    const items = rows.slice(0, PAGE).map(({ likes, author: { memberships, ...author }, ...p }) => ({
      ...p, author: { ...author, level: levelOf(memberships[0]?.points ?? 0) }, likedByMe: likes.length > 0,
    }));
    return { items, nextCursor: rows.length > PAGE ? items.at(-1)!.id : null };
  }

  async createPost(userId: string, id: string, dto: PostDto) {
    const m = await this.requireMember(id, userId);
    if (dto.category === PostCategory.ANNOUNCEMENT && !STAFF.includes(m.role)) throw new ForbiddenException('Solo el dueño o los moderadores publican anuncios');
    const imageUrl = dto.imagePublicId ? this.cloudinary.imageUrl(await this.cloudinary.verifyUpload(userId, 'cover', dto.imagePublicId), 'c_limit,w_1200') : undefined;
    return this.prisma.communityPost.create({
      data: { communityId: id, authorId: userId, category: dto.category ?? PostCategory.GENERAL, title: dto.title, body: dto.body, imageUrl },
      select: { id: true, category: true, title: true, body: true, imageUrl: true, createdAt: true },
    });
  }

  private async post(postId: string) {
    const p = await this.prisma.communityPost.findFirst({ where: { id: postId, deletedAt: null }, select: { id: true, communityId: true, authorId: true, pinnedAt: true } });
    if (!p) throw new NotFoundException('Publicación no encontrada');
    return p;
  }

  async removePost(userId: string, postId: string) {
    const p = await this.post(postId);
    if (p.authorId !== userId) await this.requireMember(p.communityId, userId, true);
    await this.prisma.communityPost.update({ where: { id: postId }, data: { deletedAt: new Date() } });
    return { ok: true };
  }

  async pin(userId: string, postId: string) {
    const p = await this.post(postId);
    await this.requireMember(p.communityId, userId, true);
    return this.prisma.communityPost.update({ where: { id: postId }, data: { pinnedAt: p.pinnedAt ? null : new Date() }, select: { id: true, pinnedAt: true } });
  }

  // Cada me gusta suma un punto al autor en esa comunidad (el propio no cuenta). Idempotente.
  async like(userId: string, postId: string, on: boolean) {
    const p = await this.post(postId);
    await this.requireMember(p.communityId, userId);
    return this.prisma.$transaction(async (tx) => {
      const { count } = on
        ? await tx.communityPostLike.createMany({ data: [{ postId, userId }], skipDuplicates: true })
        : await tx.communityPostLike.deleteMany({ where: { postId, userId } });
      if (count) {
        await tx.communityPost.update({ where: { id: postId }, data: { likeCount: { increment: on ? 1 : -1 } } });
        if (p.authorId !== userId) {
          await tx.communityMember.updateMany({
            where: { communityId: p.communityId, userId: p.authorId, ...(!on && { points: { gt: 0 } }) },
            data: { points: { increment: on ? 1 : -1 } },
          });
        }
      }
      const { likeCount } = await tx.communityPost.findUniqueOrThrow({ where: { id: postId }, select: { likeCount: true } });
      return { liked: on, likeCount };
    });
  }

  async comments(userId: string, postId: string) {
    const p = await this.post(postId);
    await this.requireMember(p.communityId, userId);
    return this.prisma.communityComment.findMany({
      where: { postId, deletedAt: null }, orderBy: { createdAt: 'asc' }, take: 200,
      select: { id: true, body: true, createdAt: true, author: { select: USER_CARD } },
    });
  }

  async comment(userId: string, postId: string, body: string) {
    const p = await this.post(postId);
    await this.requireMember(p.communityId, userId);
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.communityComment.create({ data: { postId, authorId: userId, body }, select: { id: true, body: true, createdAt: true, author: { select: USER_CARD } } });
      await tx.communityPost.update({ where: { id: postId }, data: { commentCount: { increment: 1 } } });
      return c;
    });
  }

  // ---------- Ranking ----------

  async ranking(userId: string, id: string) {
    await this.requireMember(id, userId);
    const rows = await this.prisma.communityMember.findMany({
      where: { communityId: id }, orderBy: [{ points: 'desc' }, { joinedAt: 'asc' }], take: 20,
      select: { points: true, role: true, user: { select: USER_CARD } },
    });
    return rows.map((r, i) => ({ rank: i + 1, ...r.user, role: r.role, points: r.points, level: levelOf(r.points) }));
  }

  // ---------- Clases ----------

  async courses(userId: string, id: string) {
    const m = await this.requireMember(id, userId);
    const level = levelOf(m.points);
    const rows = await this.prisma.course.findMany({
      where: { communityId: id }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true, title: true, description: true, coverUrl: true, minLevel: true,
        lessons: { select: { id: true, progress: { where: { userId }, select: { lessonId: true } } } },
      },
    });
    return rows.map(({ lessons, ...c }) => ({
      ...c, lessons: lessons.length, completed: lessons.filter((l) => l.progress.length).length, locked: !STAFF.includes(m.role) && level < c.minLevel,
    }));
  }

  async createCourse(userId: string, id: string, dto: CourseDto) {
    await this.requireMember(id, userId, true);
    const coverUrl = dto.coverPublicId ? this.cloudinary.imageUrl(await this.cloudinary.verifyUpload(userId, 'cover', dto.coverPublicId), 'c_fill,w_1200,h_675') : undefined;
    return this.prisma.course.create({ data: { communityId: id, title: dto.title, description: dto.description, minLevel: dto.minLevel ?? 1, coverUrl }, select: { id: true, title: true, minLevel: true } });
  }

  async course(userId: string, courseId: string) {
    const c = await this.prisma.course.findUnique({
      where: { id: courseId },
      select: {
        id: true, communityId: true, title: true, description: true, coverUrl: true, minLevel: true,
        lessons: {
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
          select: {
            id: true, title: true, body: true,
            video: { select: { id: true, playbackUrl: true, thumbnailUrl: true, durationSeconds: true, status: true, deletedAt: true } },
            progress: { where: { userId }, select: { completedAt: true } },
          },
        },
      },
    });
    if (!c) throw new NotFoundException('Clase no encontrada');
    const m = await this.requireMember(c.communityId, userId);
    if (!STAFF.includes(m.role) && levelOf(m.points) < c.minLevel) {
      throw new ForbiddenException({ code: 'LEVEL_LOCKED', message: `Se abre al llegar al nivel ${c.minLevel}` });
    }
    return {
      ...c,
      lessons: c.lessons.map(({ progress, video, ...l }) => ({
        ...l, completed: progress.length > 0, video: video && video.status === VideoStatus.READY && !video.deletedAt ? video : null,
      })),
    };
  }

  // El video de la lección es uno del dueño ya publicado (pasó moderación como cualquier otro).
  async addLesson(userId: string, courseId: string, dto: LessonDto) {
    const c = await this.prisma.course.findUnique({ where: { id: courseId }, select: { communityId: true, _count: { select: { lessons: true } } } });
    if (!c) throw new NotFoundException('Clase no encontrada');
    await this.requireMember(c.communityId, userId, true);
    if (dto.videoId && !(await this.prisma.video.findFirst({ where: { id: dto.videoId, ownerId: userId, status: VideoStatus.READY, deletedAt: null } }))) {
      throw new BadRequestException('Elige uno de tus videos ya publicados');
    }
    return this.prisma.lesson.create({ data: { courseId, title: dto.title, body: dto.body, videoId: dto.videoId, sortOrder: c._count.lessons }, select: { id: true, title: true } });
  }

  async complete(userId: string, lessonId: string, done: boolean) {
    const l = await this.prisma.lesson.findUnique({ where: { id: lessonId }, select: { courseId: true } });
    if (!l) throw new NotFoundException('Lección no encontrada');
    await this.course(userId, l.courseId); // misma regla de acceso (miembro y nivel)
    if (done) await this.prisma.lessonProgress.createMany({ data: [{ lessonId, userId }], skipDuplicates: true });
    else await this.prisma.lessonProgress.deleteMany({ where: { lessonId, userId } });
    return { completed: done };
  }

  // ---------- Calendario ----------

  async events(userId: string, id: string) {
    await this.requireMember(id, userId);
    const rows = await this.prisma.communityEvent.findMany({
      where: { communityId: id, startsAt: { gt: new Date(Date.now() - 6 * 3600_000) } }, orderBy: { startsAt: 'asc' }, take: 50,
      select: { id: true, title: true, description: true, kind: true, startsAt: true, durationMinutes: true, rsvpCount: true, liveSessionId: true, rsvps: { where: { userId }, select: { userId: true } } },
    });
    return rows.map(({ rsvps, ...e }) => ({ ...e, going: rsvps.length > 0 }));
  }

  async createEvent(userId: string, id: string, dto: EventDto) {
    await this.requireMember(id, userId, true);
    const startsAt = new Date(dto.startsAt);
    if (startsAt.getTime() < Date.now()) throw new BadRequestException('La fecha debe ser futura');
    return this.prisma.communityEvent.create({
      data: { communityId: id, title: dto.title, description: dto.description, kind: dto.kind, startsAt, durationMinutes: dto.durationMinutes ?? 60 },
      select: { id: true, title: true, startsAt: true, kind: true },
    });
  }

  async rsvp(userId: string, eventId: string, on: boolean) {
    const e = await this.prisma.communityEvent.findUnique({ where: { id: eventId }, select: { communityId: true } });
    if (!e) throw new NotFoundException('Evento no encontrado');
    await this.requireMember(e.communityId, userId);
    return this.prisma.$transaction(async (tx) => {
      const { count } = on
        ? await tx.eventRsvp.createMany({ data: [{ eventId, userId }], skipDuplicates: true })
        : await tx.eventRsvp.deleteMany({ where: { eventId, userId } });
      const ev = count
        ? await tx.communityEvent.update({ where: { id: eventId }, data: { rsvpCount: { increment: on ? 1 : -1 } }, select: { rsvpCount: true } })
        : await tx.communityEvent.findUniqueOrThrow({ where: { id: eventId }, select: { rsvpCount: true } });
      return { going: on, rsvpCount: ev.rsvpCount };
    });
  }
}
