import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@prisma/client';
import { ROLES_KEY } from '../decorators/roles.decorator';

// Roles que deciden sobre otros usuarios o su contenido: exigen MFA.
const PRIVILEGED: UserRole[] = [UserRole.ADMIN, UserRole.MODERATOR];

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [context.getHandler(), context.getClass()]);
    if (!required?.length) return true;
    const user = context.switchToHttp().getRequest().user;
    const held = required.filter((r) => user?.roles?.includes(r));
    if (!held.length) return false;
    // Sección 4: ADMIN y MODERATOR con sesión MFA. Apagado por decisión del dueño (2026-12-07) mientras se prueba;
    // ADMIN_MFA=required en el entorno lo vuelve a exigir. Activarlo antes del lanzamiento.
    if (process.env.ADMIN_MFA === 'required' && held.every((r) => PRIVILEGED.includes(r)) && !user.mfa) {
      throw new ForbiddenException({
        code: user.mfaEnabledAt ? 'MFA_SESSION_REQUIRED' : 'MFA_ENROLLMENT_REQUIRED',
        message: user.mfaEnabledAt ? 'Inicia sesión con tu código MFA' : 'Activa MFA para usar permisos de administración o moderación',
      });
    }
    return true;
  }
}
