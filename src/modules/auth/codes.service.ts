import { Injectable } from '@nestjs/common';
import { CodePurpose } from '@prisma/client';
import { createHash, randomInt, timingSafeEqual } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';

const TTL_MS = 15 * 60_000;
const MAX_ATTEMPTS = 5;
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
    const ok = /^\d{6}$/.test(code) && timingSafeEqual(Buffer.from(row.codeHash, 'hex'), hashOf(userId, purpose, code));
    // Condicional sobre usedAt: dos peticiones simultáneas con el código correcto no lo usan dos veces.
    const { count } = await this.prisma.verificationCode.updateMany({
      where: { id: row.id, usedAt: null },
      data: ok ? { usedAt: new Date() } : { attempts: { increment: 1 } },
    });
    return ok && count === 1;
  }
}
