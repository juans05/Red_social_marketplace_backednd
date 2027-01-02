import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ThrottlerGuard } from '@nestjs/throttler';

const jwt = new JwtService();

/** El límite se cuenta por cuenta cuando hay sesión válida: muchos celulares de una operadora salen con la misma IP. */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    const token: string | undefined = req.headers?.authorization?.replace(/^Bearer /, '');
    // /auth siempre por IP: si no, con varias cuentas se multiplicarían los intentos de entrar.
    if (token && !/\/auth(\/|$)/i.test(req.path)) {
      try {
        return 'u:' + jwt.verify<{ sub: string }>(token, { secret: process.env.JWT_ACCESS_SECRET }).sub;
      } catch {
        // token falso o vencido: cuenta por IP
      }
    }
    return req.ip;
  }
}
