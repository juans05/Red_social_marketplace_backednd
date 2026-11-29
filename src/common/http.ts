import { ArgumentsHost, Catch, ConflictException, ExceptionFilter, HttpException, HttpStatus, Logger, LoggerService, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import type { NextFunction, Request, Response } from 'express';

type Req = Request & { id?: string; user?: { id?: string } };

// Logs JSON de una línea (sección 15.3). Sin tokens ni cuerpos: solo metadatos.
export class JsonLogger implements LoggerService {
  private write(level: string, message: unknown, params: unknown[]) {
    const context = typeof params.at(-1) === 'string' ? (params.pop() as string) : undefined;
    const stack = level === 'error' && typeof params[0] === 'string' ? params[0] : undefined;
    const body = message && typeof message === 'object' ? message : { msg: String(message) };
    process.stdout.write(
      JSON.stringify({ ts: new Date().toISOString(), level, service: 'liveza-api', env: process.env.NODE_ENV ?? 'development', context, ...body, stack }) + '\n',
    );
  }
  log(m: unknown, ...p: unknown[]) { this.write('info', m, p); }
  error(m: unknown, ...p: unknown[]) { this.write('error', m, p); }
  warn(m: unknown, ...p: unknown[]) { this.write('warn', m, p); }
  debug(m: unknown, ...p: unknown[]) { this.write('debug', m, p); }
  verbose(m: unknown, ...p: unknown[]) { this.write('verbose', m, p); }
}

const accessLog = new Logger('HTTP');

// requestId propagado (X-Request-Id), cabeceras de seguridad y una línea de log por petición.
export function httpBasics(req: Req, res: Response, next: NextFunction) {
  const incoming = req.header('x-request-id');
  req.id = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
  res.setHeader('X-Request-Id', req.id);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  // API JSON pura: nada que cargar. /docs (Swagger UI) necesita scripts propios.
  if (!req.path.startsWith('/docs')) res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    accessLog.log({
      msg: 'request', requestId: req.id, method: req.method, path: req.path, status: res.statusCode,
      ms: Number((process.hrtime.bigint() - start) / 1_000_000n), userId: req.user?.id,
    });
  });
  next();
}

const PRISMA_HTTP: Record<string, () => HttpException> = {
  P2025: () => new NotFoundException('No encontrado'),
  P2002: () => new ConflictException('Ya existe'),
};

// Errores con forma estable: { statusCode, code, message, correlationId } (sección 11.1).
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly log = new Logger('Exceptions');

  catch(e: unknown, host: ArgumentsHost) {
    // Errores de Prisma conocidos: un registro inexistente o un único repetido no son fallos del servidor.
    if (e instanceof Prisma.PrismaClientKnownRequestError && PRISMA_HTTP[e.code]) e = PRISMA_HTTP[e.code]();
    const req = host.switchToHttp().getRequest<Req>();
    const res = host.switchToHttp().getResponse<Response>();
    const status = e instanceof HttpException ? e.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const raw = e instanceof HttpException ? e.getResponse() : undefined;
    const body = (raw && typeof raw === 'object' ? raw : { message: raw }) as { code?: string; message?: unknown };
    // Un 5xx lanzado a propósito con código (p. ej. LIVE_NOT_CONFIGURED) trae un mensaje pensado para la persona.
    const intended = e instanceof HttpException && !!body.code;
    if (status >= 500 && !intended) {
      // El detalle va al log, nunca al cliente.
      this.log.error({ msg: 'unhandled', requestId: req.id, path: req.path, err: (e as Error)?.message }, (e as Error)?.stack);
    }
    res.status(status).json({
      statusCode: status,
      code: body.code ?? HttpStatus[status] ?? 'ERROR',
      message: status >= 500 && !intended ? 'Error interno. Usa el correlationId para reportarlo.' : body.message ?? 'Error',
      correlationId: req.id,
    });
  }
}
