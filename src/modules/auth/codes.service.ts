import { Injectable } from '@nestjs/common';
import { CodePurpose } from '@prisma/client';
import { createHash, randomInt, timingSafeEqual } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';

const TTL_MS = 15 * 60_000;
const MAX_ATTEMPTS = 5;
// Tope por cuenta sumando todos sus códigos: reemitir no regala intentos (20/hora sobre 10^6).
const MAX_ATTEMPTS_PER_HOUR = 20;
// Contra el bombardeo de correos: pausa entre envíos y tope por hora. Al llegar al tope solo se deja de
// enviar mientras el último código siga sirviendo; como llega al correo del dueño, nadie lo bloquea.
const COOLDOWN_MS = 60_000;
const MAX_PER_HOUR = 10;
// Recuperar contraseña: tras 3 pedidos seguidos (dentro de 2 horas) hay que esperar 2 horas desde el tercero.
const RESET_MAX = 3;
const RESET_WAIT_MS = 2 * 3_600_000;
// ponytail: sha256 sin pepper; un volcado de la BD permitiría fuerza bruta offline de 10^6 códigos,
// pero cada código vive 15 min. Usar HMAC con un secreto de servidor si se alarga la vida útil.
const hashOf = (userId: string, purpose: CodePurpose, code: string) =>
  createHash('sha256').update(`${userId}:${purpose}:${code}`).digest();

@Injectable()
export class CodesService {
  constructor(private readonly prisma: PrismaService) {}

  // Emitir un código invalida los anteriores del mismo propósito. null = no se emite (ya hay uno reciente).
  async issue(userId: string, purpose: CodePurpose): Promise<string | null> {
    return this.prisma.$transaction(async (tx) => {
      // Bloquea la fila del usuario hasta el commit: dos pedidos simultáneos no pasan juntos la pausa ni el tope.
      await tx.user.updateMany({ where: { id: userId }, data: { updatedAt: new Date() } });
      const now = Date.now();
      const last = await tx.verificationCode.findFirst({ where: { userId, purpose }, orderBy: { createdAt: 'desc' } });
      if (last && now - last.createdAt.getTime() < COOLDOWN_MS) return null;
      if (purpose === CodePurpose.PASSWORD_RESET) {
        const latest = await tx.verificationCode.findMany({ where: { userId, purpose }, orderBy: { createdAt: 'desc' }, take: RESET_MAX, select: { createdAt: true } });
        const third = latest[RESET_MAX - 1];
        if (third && now - latest[0].createdAt.getTime() < RESET_WAIT_MS && latest[0].createdAt.getTime() - third.createdAt.getTime() < RESET_WAIT_MS) return null;
      }
      const stillGood = last && !last.usedAt && last.expiresAt.getTime() > now && last.attempts < MAX_ATTEMPTS;
      if (stillGood) {
        const recent = await tx.verificationCode.count({ where: { userId, purpose, createdAt: { gt: new Date(now - 3_600_000) } } });
        if (recent >= MAX_PER_HOUR) return null;
      }
      const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
      await tx.verificationCode.updateMany({ where: { userId, purpose, usedAt: null }, data: { usedAt: new Date() } });
      await tx.verificationCode.create({
        data: { userId, purpose, codeHash: hashOf(userId, purpose, code).toString('hex'), expiresAt: new Date(now + TTL_MS) },
      });
      return code;
    });
  }

  // true solo una vez por código válido; cada fallo cuenta como intento.
  async consume(userId: string, purpose: CodePurpose, code: string): Promise<boolean> {
    const row = await this.prisma.verificationCode.findFirst({
      where: { userId, purpose, usedAt: null, expiresAt: { gt: new Date() }, attempts: { lt: MAX_ATTEMPTS } },
      orderBy: { createdAt: 'desc' },
    });
    if (!row) return false;
    // ponytail: suma y gasto no son atómicos entre códigos; el exceso queda acotado por el throttle por IP.
    const hour = await this.prisma.verificationCode.aggregate({
      _sum: { attempts: true },
      where: { userId, purpose, createdAt: { gt: new Date(Date.now() - 3_600_000) } },
    });
    if ((hour._sum.attempts ?? 0) >= MAX_ATTEMPTS_PER_HOUR) return false;
    // Primero se gasta el intento de forma atómica: peticiones simultáneas no pueden pasar del límite.
    const spent = await this.prisma.verificationCode.updateMany({
      where: { id: row.id, usedAt: null, attempts: { lt: MAX_ATTEMPTS } },
      data: { attempts: { increment: 1 } },
    });
    if (spent.count !== 1) return false;
    const ok = /^\d{6}$/.test(code) && timingSafeEqual(Buffer.from(row.codeHash, 'hex'), hashOf(userId, purpose, code));
    if (!ok) return false;
    // Condicional sobre usedAt: dos peticiones simultáneas con el código correcto no lo usan dos veces.
    const used = await this.prisma.verificationCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    return used.count === 1;
  }
}
