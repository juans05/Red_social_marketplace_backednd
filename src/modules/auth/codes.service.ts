import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { CodePurpose } from '@prisma/client';
import { createHash, randomInt, timingSafeEqual } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';

const TTL_MS = 15 * 60_000;
const MAX_ATTEMPTS = 5;
// Reemitir no debe regalar intentos: 5 códigos/hora × 5 intentos = 25 intentos/hora sobre 10^6.
const MAX_PER_HOUR = 5;
// ponytail: sha256 sin pepper; un volcado de la BD permitiría fuerza bruta offline de 10^6 códigos,
// pero cada código vive 15 min. Usar HMAC con un secreto de servidor si se alarga la vida útil.
const hashOf = (userId: string, purpose: CodePurpose, code: string) =>
  createHash('sha256').update(`${userId}:${purpose}:${code}`).digest();

@Injectable()
export class CodesService {
  constructor(private readonly prisma: PrismaService) {}

  // Emitir un código invalida los anteriores del mismo propósito.
  async issue(userId: string, purpose: CodePurpose): Promise<string> {
    const recent = await this.prisma.verificationCode.count({ where: { userId, purpose, createdAt: { gt: new Date(Date.now() - 3_600_000) } } });
    if (recent >= MAX_PER_HOUR) {
      throw new HttpException({ code: 'CODE_LIMIT', message: 'Pediste demasiados códigos. Intenta en una hora' }, HttpStatus.TOO_MANY_REQUESTS);
    }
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
