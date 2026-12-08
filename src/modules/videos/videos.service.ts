import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, VideoStatus, Visibility } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CloudinaryService } from '../media/cloudinary.service';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { CreateVideoDto } from './dto/create-video.dto';
import { hideCounts, visibleTo } from './feed.service';

const VIDEO_SELECT = {
  id: true, caption: true, tags: true, playbackUrl: true, thumbnailUrl: true, durationSeconds: true,
  status: true, visibility: true, categoryId: true, likeCount: true, viewCount: true, shareCount: true, createdAt: true,
  commentCount: true, commentsOff: true, hideLikes: true, hideShares: true,
  owner: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
} satisfies Prisma.VideoSelect;

export const DAILY_VIDEO_LIMIT = 10;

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
  constructor(private readonly prisma: PrismaService, private readonly cloudinary: CloudinaryService) {}

  async create(user: AuthUser, dto: CreateVideoDto) {
    if (!user.emailVerifiedAt) throw new ForbiddenException({ code: 'EMAIL_NOT_VERIFIED', message: 'Verifica tu correo para publicar' });
    const recent = await this.prisma.video.count({ where: { ownerId: user.id, createdAt: { gt: new Date(Date.now() - 86_400_000) } } });
    if (recent >= DAILY_VIDEO_LIMIT) {
      throw new HttpException({ code: 'VIDEO_DAILY_LIMIT', message: `Puedes publicar hasta ${DAILY_VIDEO_LIMIT} videos por día` }, HttpStatus.TOO_MANY_REQUESTS);
    }
    if (dto.categoryId && !(await this.prisma.category.findFirst({ where: { id: dto.categoryId, isActive: true } }))) {
      throw new BadRequestException('Categoría inválida');
    }
    const [video, cover] = await Promise.all([
      this.cloudinary.verifyUpload(user.id, 'video', dto.publicId),
      dto.coverPublicId ? this.cloudinary.verifyUpload(user.id, 'cover', dto.coverPublicId) : null,
    ]);
    const fingerprint = fingerprintOf(video);
    // Bloquea el archivo si moderación ya lo rechazó (aunque luego se borrara) o si ya está publicado.
    const prior = await this.prisma.video.findFirst({
      where: { fingerprint, OR: [{ status: VideoStatus.REJECTED }, { deletedAt: null }] },
      select: { status: true, ownerId: true },
    });
    if (prior) {
      void this.cloudinary.destroy('video', video.public_id);
      if (cover) void this.cloudinary.destroy('image', cover.public_id);
      throw new BadRequestException(
        prior.status === VideoStatus.REJECTED ? { code: 'CONTENT_BLOCKED', message: 'Este video fue retirado por infringir las normas y no puede volver a publicarse' }
        : prior.ownerId === user.id ? { code: 'CONTENT_DUPLICATE', message: 'Ya publicaste este video' }
        : { code: 'CONTENT_DUPLICATE', message: 'Este video ya fue publicado por otra cuenta. Solo sube contenido propio' },
      );
    }
    const urls = this.cloudinary.videoUrls(video);
    const reviewFlags = contentFlags(dto.caption, dto.tags);
    try {
      return await this.prisma.video.create({
        data: {
          ownerId: user.id,
          mediaProviderId: video.public_id,
          playbackUrl: urls.playbackUrl,
          thumbnailUrl: cover ? this.cloudinary.imageUrl(cover, 'c_fill,w_720,h_1280') : urls.thumbnailUrl,
          durationSeconds: video.duration ? Math.round(video.duration) : null,
          caption: dto.caption,
          tags: [...new Set((dto.tags ?? []).map((t) => t.toLowerCase()))], // búsqueda por etiqueta exacta
          categoryId: dto.categoryId,
          visibility: dto.visibility ?? Visibility.PUBLIC,
          commentsOff: dto.commentsOff ?? false,
          hideLikes: dto.hideLikes ?? false,
          hideShares: dto.hideShares ?? false,
          fingerprint,
          rightsDeclaredAt: new Date(),
          reviewFlags,
          // Se publica al toque y moderación lo revisa después (puede retirarlo). Solo espera aprobación
          // si el texto tiene pistas de contenido ajeno o enlaces.
          status: reviewFlags.length ? VideoStatus.PENDING_REVIEW : VideoStatus.READY,
        },
        select: VIDEO_SELECT,
      });
    } catch (e) {
      // mediaProviderId es único: el mismo archivo no se publica dos veces (doble toque en "Publicar").
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new BadRequestException('Ese video ya está publicado');
      throw e;
    }
  }

  // Los videos propios en cualquier estado, con el motivo si moderación los rechazó.
  mine(userId: string) {
    return this.prisma.video.findMany({
      where: { ownerId: userId, deletedAt: null },
      select: { ...VIDEO_SELECT, reviewNote: true, limited: true },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  // ponytail: FOLLOWERS/PRIVATE se controlan aquí, pero la URL de Cloudinary es pública (aunque no adivinable).
  // Pasar a entrega autenticada (type=authenticated + URL firmada) antes de prometer privacidad real.
  async findOne(viewerId: string | null, id: string) {
    const v = await this.prisma.video.findFirst({ where: { id, ...visibleTo(viewerId) }, select: VIDEO_SELECT });
    if (!v) throw new NotFoundException('Video no disponible');
    return hideCounts(v, viewerId);
  }

  async remove(user: AuthUser, id: string) {
    const v = await this.prisma.video.findFirst({ where: { id, deletedAt: null } });
    // 404 también para videos ajenos: no revelar que existen (TC-SEC-001).
    if (!v || v.ownerId !== user.id) throw new NotFoundException('Video no disponible');
    // Un video rechazado conserva su estado al borrarse: su huella debe seguir bloqueando resubidas.
    await this.prisma.video.update({
      where: { id },
      data: { deletedAt: new Date(), ...(v.status !== VideoStatus.REJECTED && { status: VideoStatus.REMOVED }) },
    });
    if (v.mediaProviderId) void this.cloudinary.destroy('video', v.mediaProviderId);
    const cover = this.cloudinary.publicIdFromUrl(v.thumbnailUrl);
    if (cover && cover !== v.mediaProviderId) void this.cloudinary.destroy('image', cover);
    return { message: 'Video eliminado' };
  }
}
