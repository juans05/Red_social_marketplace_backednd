import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CloudinaryService } from '../media/cloudinary.service';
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
  constructor(private readonly prisma: PrismaService, private readonly cloudinary: CloudinaryService) {}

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
