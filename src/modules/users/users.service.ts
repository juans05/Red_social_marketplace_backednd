import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { LiveStatus, OrderStatus, Prisma, StoreStatus, UserRole, UserStatus } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { CloudinaryService } from '../media/cloudinary.service';
import { PayoutsService } from '../payouts/payouts.service';
import { UpdateUserDto } from './dto/update-user.dto';
import { SetRolesDto } from './dto/set-roles.dto';

// Excluye BigInt/Decimal (no serializables a JSON) y secretos.
const PROFILE_SELECT = {
  id: true,
  email: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  bio: true,
  website: true,
  phone: true,
  roles: true,
  emailVerifiedAt: true,
  createdAt: true,
} satisfies Prisma.UserSelect;

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService, private readonly cloudinary: CloudinaryService, private readonly payouts: PayoutsService) {}

  async getMe(id: string) {
    const user = await this.prisma.user.findUnique({ where: { id }, select: PROFILE_SELECT });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    return user;
  }

  async updateMe(id: string, dto: UpdateUserDto) {
    try {
      return await this.prisma.user.update({ where: { id }, data: { ...dto, website: dto.website === '' ? null : dto.website }, select: PROFILE_SELECT });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException(`${(e.meta?.target as string[])?.join(', ')} ya está en uso`);
      }
      throw e;
    }
  }

  async setAvatar(id: string, publicId: string) {
    const media = await this.cloudinary.verifyUpload(id, 'avatar', publicId);
    const { avatarUrl: previous } = await this.prisma.user.findUniqueOrThrow({ where: { id }, select: { avatarUrl: true } });
    const user = await this.prisma.user.update({
      where: { id },
      data: { avatarUrl: this.cloudinary.imageUrl(media, 'c_fill,g_face,w_400,h_400') },
      select: PROFILE_SELECT,
    });
    const old = this.cloudinary.publicIdFromUrl(previous);
    if (old && old !== publicId) void this.cloudinary.destroy('image', old);
    return user;
  }

  // Eliminar cuenta (lo exige Google Play): se anonimiza en vez de borrar filas, porque pedidos, pagos y
  // monedas deben conservarse por ley. Con status DELETED su contenido ya no se muestra (HIDDEN_OWNER).
  async deleteMe(id: string, password: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id }, select: { passwordHash: true } });
    if (!(await bcrypt.compare(password, user.passwordHash))) throw new BadRequestException('Contraseña incorrecta') // no 401: la app lo leería como sesión vencida;
    const [openOrders, live] = await Promise.all([
      this.prisma.order.count({
        where: { store: { ownerId: id }, status: { in: [OrderStatus.PAYMENT_UNDER_REVIEW, OrderStatus.PAID, OrderStatus.PROCESSING, OrderStatus.SHIPPED] } },
      }),
      this.prisma.liveSession.count({ where: { hostId: id, status: { notIn: [LiveStatus.DRAFT, LiveStatus.ENDED, LiveStatus.FAILED, LiveStatus.CANCELLED] } } }),
    ]);
    if (openOrders) throw new ConflictException(`Tu tienda tiene ${openOrders} pedido(s) por completar. Entrégalos o cancélalos antes de eliminar la cuenta.`);
    if (live) throw new ConflictException('Termina tu LIVE antes de eliminar la cuenta.');
    // Retiro final: si registró su cuenta bancaria, se le pagan todos sus puntos aunque no lleguen al mínimo.
    await this.payouts.closeAccount(id);
    const now = new Date();
    const stores = await this.prisma.store.findMany({ where: { ownerId: id }, select: { selfieDocId: true, businessPhotoIds: true } });
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id },
        data: {
          status: UserStatus.DELETED, deletedAt: now,
          email: `eliminado-${randomUUID()}@liveza.invalid` /* no adivinable: nadie lo ocupa antes para bloquear el borrado */, username: `eliminado_${id}`, displayName: 'Cuenta eliminada',
          phone: null, bio: null, website: null, avatarUrl: null, mfaSecret: null, mfaEnabledAt: null,
          passwordHash: await bcrypt.hash(randomUUID(), 4), // nadie vuelve a entrar con la contraseña anterior
        },
      }),
      this.prisma.userSession.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: now } }),
      this.prisma.pushToken.deleteMany({ where: { userId: id } }),
      // La selfie con DNI y las fotos de verificación se borran: ya no hacen falta y son lo más sensible que guardamos.
      this.prisma.store.updateMany({ where: { ownerId: id }, data: { status: StoreStatus.CLOSED, selfieDocId: null, businessPhotoIds: [] } }),
      this.prisma.community.updateMany({ where: { ownerId: id, deletedAt: null }, data: { deletedAt: now } }),
      this.prisma.storeMember.deleteMany({ where: { userId: id } }), // deja de ayudar en tiendas de otras personas
      // Quienes hacen LIVE que esta persona configuraba pasan a la dueña de cada tienda.
      this.prisma.$executeRaw`UPDATE "store_members" m SET "configuredById" = s."ownerId" FROM "stores" s WHERE m."storeId" = s."id" AND m."configuredById" = ${id}`,
    ]);
    for (const doc of stores.flatMap((s) => [s.selfieDocId, ...s.businessPhotoIds])) if (doc) void this.cloudinary.destroy('image', doc, 'authenticated');
  }

  async setRoles(actorId: string, id: string, dto: SetRolesDto, ip: string) {
    if (actorId === id) throw new BadRequestException('No puedes cambiar tus propios roles');
    const roles = [...new Set([UserRole.VIEWER, ...dto.roles])];
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.user.findUnique({ where: { id }, select: { roles: true } });
      if (!before) throw new NotFoundException('Usuario no encontrado');
      const user = await tx.user.update({ where: { id }, data: { roles }, select: PROFILE_SELECT });
      await tx.auditLog.create({
        data: { actorId, action: 'user.roles.set', entityType: 'user', entityId: id, before, after: { roles }, reason: dto.reason, ipAddress: ip },
      });
      return user;
    });
  }
}
