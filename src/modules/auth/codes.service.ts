import { Injectable } from '@nestjs/common';
import { CodePurpose } from '@prisma/client';
import { createHash, randomInt, timingSafeEqual } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';

const TTL_MS = 15 * 60_000;
const MAX_ATTEMPTS = 5;
// Tope por cuenta sumando todos sus códigos: reemitir no regala intentos (20/hora sobre 10^6).
// No se limita emitir: un extraño que pide códigos con tu correo no te bloquea la recuperación.
const MAX_ATTEMPTS_PER_HOUR = 20;
// ponytail: sha256 sin pepper; un volcado de la BD permitiría fuerza bruta offline de 10^6 códigos,
// pero cada código vive 15 min. Usar HMAC con un secreto de servidor si se alarga la vida útil.
const hashOf = (userId: string, purpose: CodePurpose, code: string) =>
  createHash('sha256').update(`${userId}:${purpose}:${code}`).digest();

@Injectable()
export class CodesService {
  constructor(private readonly prisma: PrismaService) {}

  // Emitir un código invalida los anteriores del mismo propósito.
  async issue(userId: string, purpose: CodePurpose): Promise<string> {
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    await this.prisma.$transaction([
      this.prisma.verificationCode.updateMany({ where: { userId, purpose, usedAt: null }, data: { usedAt: new Date() } }),
      this.prisma.verificationCode.create({
        data: { userId, purpose, codeHash: hashOf(userId, purpose, code).toString('hex'), expiresAt: new Date(Date.now() + TTL_MS) },
      }),
    ]);
    return code;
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
