import { Injectable, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

// Rutas públicas que personalizan la respuesta si hay sesión (feed, perfil).
// Token ausente o inválido = visitante anónimo, nunca 401.
@Injectable()
export class OptionalJwtGuard extends AuthGuard('jwt') {
  handleRequest<T>(_err: unknown, user: T) {
    return user || null;
  }
}

export const OptionalAuth = () => UseGuards(OptionalJwtGuard);
