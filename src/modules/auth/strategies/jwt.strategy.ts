import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { UserStatus } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { PUBLIC_USER } from '../auth.service';
import { staleToken } from '../session-cutoff';

export type AuthUser = Awaited<ReturnType<JwtStrategy['validate']>>;

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(config: ConfigService, private prisma: PrismaService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: config.get('JWT_ACCESS_SECRET'),
      ignoreExpiration: false,
    });
  }

  // Roles y estado se leen de la BD en cada petición: un cambio de rol o un baneo aplica de inmediato.
  async validate(payload: { sub: string; mfa?: boolean; iat?: number }) {
    const user = await this.prisma.user.findUnique({ where: { id: payload.sub }, select: { ...PUBLIC_USER, status: true, passwordChangedAt: true } });
    if (!user || user.status === UserStatus.BANNED || user.status === UserStatus.SUSPENDED || user.status === UserStatus.DELETED) {
      throw new UnauthorizedException('User not found or banned');
    }
    const { passwordChangedAt, ...rest } = user;
    if (staleToken(payload.iat, passwordChangedAt)) throw new UnauthorizedException('Session expired');
    return { ...rest, mfa: payload.mfa === true };
  }
}
