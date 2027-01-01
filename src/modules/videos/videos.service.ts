import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, ProductStatus, StoreRole, StoreStatus, VerificationStatus, VideoStatus, Visibility, ReportStatus, ReportTargetType } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { Cap } from '../../common/cap';
import { CloudinaryService } from '../media/cloudinary.service';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { CreateVideoDto } from './dto/create-video.dto';
import { textFlags } from '../../common/content-filter';
import { AiModerationService, mutedUrl } from './ai-moderation.service';
import { featuredComment, presentVideo, VIDEO_PRODUCTS, visibleTo } from './feed.service';

const VIDEO_SELECT = {
  id: true, caption: true, tags: true, playbackUrl: true, thumbnailUrl: true, durationSeconds: true,
  status: true, visibility: true, categoryId: true, likeCount: true, viewCount: true, shareCount: true, createdAt: true,
  commentCount: true, commentsOff: true, hideLikes: true, hideShares: true,
  owner: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
  products: VIDEO_PRODUCTS,
} satisfies Prisma.VideoSelect;

export const DAILY_VIDEO_LIMIT = 10;
// Cuentas con menos días que esto pasan sus shorts por revisión humana (salvo tiendas ya verificadas).
export const NEW_ACCOUNT_DAYS = 7;

// Pistas para el moderador, no bloqueos: el texto solo prioriza la revisión humana.
const FLAG_RULES: [string, RegExp][] = [
  ['TEXTO_CON_ENLACE', /https?:\/\/|www\.|\b[\w-]+\.(com|pe|net|org|ly|me|tv|io|xyz)\b/i],
  // Frases típicas de quien sube contenido ajeno.
  ['POSIBLE_CONTENIDO_AJENO', /(pel[ií]cula|cap[ií]tulo|partido|serie|concierto|episodio)s?\s+complet|full\s*(movie|episode)|estreno\s+gratis|descargar?\s+gratis|no\s+copyright|sin\s+copyright|copyright\s+free|cr[eé]ditos?\s+al?\s+(sus?\s+)?(autor|due[ñn]o|creador)|no\s+(es|son)\s+m[ií]os?/i],
];

export function contentFlags(caption = '', tags: string[] = []) {
  const text = `${caption} ${tags.join(' ')}`;
  return FLAG_RULES.filter(([, re]) => re.test(text)).map(([flag]) => flag);
}

// Huella del archivo original según Cloudinary: el mismo archivo resubido da la misma huella.
// ponytail: solo detecta copias exactas; un recorte o recodificación la cambia. Para audio/video
// re-editado hace falta fingerprinting de contenido (ACRCloud, Audible Magic), que es de pago.
export const fingerprintOf = (r: { bytes: number; duration?: number; width?: number; height?: number }) =>
  `${r.bytes}:${r.duration ?? ''}:${r.width ?? ''}x${r.height ?? ''}`;

@Injectable()
export class VideosService {
  private readonly songChecks = new Cap(DAILY_VIDEO_LIMIT + 5, 86_400_000);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cloudinary: CloudinaryService,
    private readonly ai: AiModerationService,
  ) {}

  async create(user: AuthUser, dto: CreateVideoDto) {
    if (!user.emailVerifiedAt) throw new ForbiddenException({ code: 'EMAIL_NOT_VERIFIED', message: 'Verifica tu correo para publicar' });
    const recent = await this.prisma.video.count({ where: { ownerId: user.id, createdAt: { gt: new Date(Date.now() - 86_400_000) } } });
    if (recent >= DAILY_VIDEO_LIMIT) {
      throw new HttpException({ code: 'VIDEO_DAILY_LIMIT', message: `Puedes publicar hasta ${DAILY_VIDEO_LIMIT} videos por día` }, HttpStatus.TOO_MANY_REQUESTS);
    }
    if (dto.categoryId && !(await this.prisma.category.findFirst({ where: { id: dto.categoryId, isActive: true } }))) {
      throw new BadRequestException('Categoría inválida');
    }
    // Solo productos a la venta de tiendas donde esta persona vende: las suyas y donde presenta o administra con permiso de LIVE.
    const productIds = [...new Set(dto.productIds ?? [])];
    if (productIds.length) {
      const sells = { userId: user.id, acceptedAt: { not: null }, OR: [{ role: StoreRole.PRESENTER }, { permissions: { has: 'LIVE' } }] };
      const own = await this.prisma.product.count({
        where: { id: { in: productIds }, status: ProductStatus.ACTIVE, store: { status: StoreStatus.ACTIVE, OR: [{ ownerId: user.id }, { members: { some: sells } }] } },
      });
      if (own !== productIds.length) throw new BadRequestException('Solo puedes etiquetar productos activos de tu tienda');
    }
    const [video, cover] = await Promise.all([
      this.cloudinary.verifyUpload(user.id, 'video', dto.publicId),
      dto.coverPublicId ? this.cloudinary.verifyUpload(user.id, 'cover', dto.coverPublicId) : null,
    ]);
    const fingerprint = fingerprintOf(video);
    // Una portada es de un solo video: compartida, borrar uno dejaba al otro sin imagen.
    if (cover && (await this.prisma.video.count({ where: { thumbnailUrl: { contains: cover.public_id } } }))) {
      throw new BadRequestException({ code: 'MEDIA_IN_USE', message: 'Esa portada ya se usa en otro video. Elige la imagen de nuevo' });
    }
    // Bloquea el archivo si moderación ya lo rechazó (aunque luego se borrara) o si ya está publicado.
    const prior = await this.prisma.video.findFirst({
      where: { fingerprint, OR: [{ status: { in: [VideoStatus.REJECTED, VideoStatus.PENDING_REVIEW] } }, { deletedAt: null }] },
      select: { status: true, ownerId: true },
    });
    if (prior) {
      // Nunca borrar un archivo que ya usa un video: reenviar el mismo publicId borraba el publicado.
      if (!(await this.prisma.video.count({ where: { mediaProviderId: video.public_id } }))) void this.cloudinary.destroy('video', video.public_id);
      if (cover) void this.cloudinary.destroy('image', cover.public_id); // arriba ya se vio que ningún video la usa
      throw new BadRequestException(
        prior.status === VideoStatus.REJECTED ? { code: 'CONTENT_BLOCKED', message: 'Este video fue retirado por infringir las normas y no puede volver a publicarse' }
        : prior.ownerId === user.id ? { code: 'CONTENT_DUPLICATE', message: 'Ya publicaste este video' }
        : { code: 'CONTENT_DUPLICATE', message: 'Este video ya fue publicado por otra cuenta. Solo sube contenido propio' },
      );
    }
    // Con música de un autor no se publica. Con «Quitar el sonido» sí: la canción ya no se oye.
    // Cada consulta de música cuesta, también las que terminan en rechazo.
    if (!dto.muteAudio && !this.songChecks.take(user.id)) {
      throw new HttpException({ code: 'VIDEO_DAILY_LIMIT', message: 'Demasiados intentos con sonido hoy. Activa «Quitar el sonido» o prueba mañana' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    const song = dto.muteAudio ? null : await this.ai.findSong(video.public_id, video.duration ?? null);
    if (song) {
      // El archivo no se borra: la app lo subió antes y lo reusa al reintentar sin sonido.
      throw new BadRequestException({ code: 'CONTENT_MUSIC', message: `No se publicó: suena «${song}», música con derechos de autor. Activa «Quitar el sonido» o sube otro video.` });
    }
    const urls = this.cloudinary.videoUrls(video);
    const reviewFlags = [...contentFlags(dto.caption, dto.tags), ...textFlags(`${dto.caption ?? ''} ${(dto.tags ?? []).join(' ')}`)];
    if (user.createdAt > new Date(Date.now() - NEW_ACCOUNT_DAYS * 86_400_000)) {
      const verifiedStore = await this.prisma.store.findFirst({ where: { ownerId: user.id, verificationStatus: VerificationStatus.APPROVED }, select: { id: true } });
      if (!verifiedStore) reviewFlags.push('CUENTA_NUEVA');
    }
    try {
      const created = await this.prisma.video.create({
        data: {
          ownerId: user.id,
          mediaProviderId: video.public_id,
          playbackUrl: dto.muteAudio ? mutedUrl(urls.playbackUrl) : urls.playbackUrl,
          thumbnailUrl: cover ? this.cloudinary.imageUrl(cover, 'c_fill,w_720,h_1280') : urls.thumbnailUrl,
          durationSeconds: video.duration ? Math.round(video.duration) : null,
          caption: dto.caption,
          tags: [...new Set((dto.tags ?? []).map((t) => t.toLowerCase()))], // búsqueda por etiqueta exacta
          categoryId: dto.categoryId,
          visibility: dto.visibility ?? Visibility.PUBLIC,
          commentsOff: dto.commentsOff ?? false,
          hideLikes: dto.hideLikes ?? false,
          hideShares: dto.hideShares ?? false,
          products: { create: productIds.map((productId, position) => ({ productId, position })) },
          fingerprint,
          rightsDeclaredAt: new Date(),
          reviewFlags,
          // Si el texto tiene pistas (contenido ajeno, enlaces) espera a una persona. Si no, la IA lo revisa
          // en segundos (PROCESSING) antes de publicarlo; sin IA configurada se publica al toque.
          // Moderación humana puede retirarlo después igual.
          status: reviewFlags.length ? VideoStatus.PENDING_REVIEW : this.ai.enabled ? VideoStatus.PROCESSING : VideoStatus.READY,
        },
        select: VIDEO_SELECT,
      });
      if (created.status === VideoStatus.PROCESSING) void this.ai.review(created.id);
      return presentVideo(created, user.id);
    } catch (e) {
      // mediaProviderId es único: el mismo archivo no se publica dos veces (doble toque en "Publicar").
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new BadRequestException('Ese video ya está publicado');
      throw e;
    }
  }

  // Los videos propios en cualquier estado, con el motivo si moderación los rechazó.
  async mine(userId: string) {
    const rows = await this.prisma.video.findMany({
      where: { ownerId: userId, deletedAt: null },
      select: { ...VIDEO_SELECT, reviewNote: true, limited: true },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return rows.map((v) => presentVideo(v, userId));
  }

  // ponytail: FOLLOWERS/PRIVATE se controlan aquí, pero la URL de Cloudinary es pública (aunque no adivinable).
  // Pasar a entrega autenticada (type=authenticated + URL firmada) antes de prometer privacidad real.
  async findOne(viewerId: string | null, id: string) {
    const v = await this.prisma.video.findFirst({ where: { id, ...visibleTo(viewerId) }, select: { ...VIDEO_SELECT, comments: featuredComment(viewerId) } });
    if (!v) throw new NotFoundException('Video no disponible');
    return presentVideo(v, viewerId);
  }

  async remove(user: AuthUser, id: string) {
    const v = await this.prisma.video.findFirst({ where: { id, deletedAt: null } });
    // 404 también para videos ajenos: no revelar que existen (TC-SEC-001).
    if (!v || v.ownerId !== user.id) throw new NotFoundException('Video no disponible');
    // En revisión o denunciado: se oculta, pero queda para moderación (borrar antes no evita la falta).
    const underReview = v.status === VideoStatus.PENDING_REVIEW || v.status === VideoStatus.PROCESSING
      || (await this.prisma.report.count({ where: { targetType: ReportTargetType.VIDEO, targetId: id, status: { in: [ReportStatus.OPEN, ReportStatus.IN_REVIEW] } } })) > 0;
    if (underReview) {
      await this.prisma.video.update({ where: { id }, data: { deletedAt: new Date() } });
      return { message: 'Video eliminado' };
    }
    // Un video rechazado conserva su estado al borrarse: su huella debe seguir bloqueando resubidas.
    await this.prisma.video.update({
      where: { id },
      data: { deletedAt: new Date(), ...(v.status !== VideoStatus.REJECTED && { status: VideoStatus.REMOVED }) },
    });
    if (v.mediaProviderId) void this.cloudinary.destroy('video', v.mediaProviderId);
    const cover = this.cloudinary.publicIdFromUrl(v.thumbnailUrl);
    // Videos anteriores podían compartir portada: solo se borra si nadie más la usa.
    if (cover && cover !== v.mediaProviderId && !(await this.prisma.video.count({ where: { id: { not: id }, status: { not: VideoStatus.REMOVED }, thumbnailUrl: { contains: cover } } }))) {
      void this.cloudinary.destroy('image', cover);
    }
    return { message: 'Video eliminado' };
  }
}
