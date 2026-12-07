import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { LiveStatus, Prisma, WalletEntryType } from '@prisma/client';
import { randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { LiveService } from './live.service';

// Catálogo de regalos (bosquejo «Monedas y regalos»). 10 monedas = S/ 1.
// Cada moneda regalada es 1 punto para quien transmite, y 1 punto = S/ 0,05: el 50 % de lo pagado.
export const GIFTS = [
  { id: 'rosa', name: 'Rosa', emoji: '🌹', coins: 1 },
  { id: 'corazon', name: 'Corazón', emoji: '❤️', coins: 5 },
  { id: 'estrella', name: 'Estrella', emoji: '⭐', coins: 10 },
  { id: 'regalo', name: 'Regalo', emoji: '🎁', coins: 50 },
  { id: 'corona', name: 'Corona', emoji: '👑', coins: 100 },
  { id: 'rayo', name: 'Rayo', emoji: '⚡', coins: 200 },
  { id: 'escudo', name: 'Escudo', emoji: '🛡️', coins: 300 },
  { id: 'trofeo', name: 'Trofeo', emoji: '🏆', coins: 500 },
] as const;
export const GIFT_COUNTS = [1, 5, 10];
export const POINT_SOLES = 0.05;

const SENDER = { id: true, username: true, displayName: true, avatarUrl: true } satisfies Prisma.UserSelect;

@Injectable()
export class WalletService {
  constructor(private readonly prisma: PrismaService, private readonly live: LiveService) {}

  async balance(userId: string, tx: Prisma.TransactionClient = this.prisma) {
    const s = await tx.walletEntry.aggregate({ where: { userId }, _sum: { coins: true, points: true } });
    return { coins: s._sum.coins ?? 0, points: s._sum.points ?? 0 };
  }

  async me(userId: string) {
    const b = await this.balance(userId);
    return { ...b, pointsSoles: +(b.points * POINT_SOLES).toFixed(2), gifts: GIFTS, counts: GIFT_COUNTS };
  }

  async sendGift(userId: string, liveId: string, giftId: string, count: number) {
    const gift = GIFTS.find((g) => g.id === giftId);
    if (!gift || !GIFT_COUNTS.includes(count)) throw new BadRequestException('Ese regalo no existe');
    const l = await this.prisma.liveSession.findFirst({
      where: { id: liveId, host: { blocking: { none: { blockedId: userId } } } },
      select: { hostId: true, status: true },
    });
    if (!l || !(await this.live.canWatch(userId, liveId))) throw new NotFoundException('LIVE no encontrado');
    if (l.status !== LiveStatus.LIVE) throw new ConflictException('El LIVE no está al aire');
    if (l.hostId === userId) throw new ForbiddenException('No puedes regalarte a ti');
    const cost = gift.coins * count;

    const r = await this.prisma.$transaction(async (tx) => {
      // Un regalo a la vez por persona: sin esto, dos envíos simultáneos podrían gastar el mismo saldo.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
      const { coins } = await this.balance(userId, tx);
      if (coins < cost) throw new ConflictException({ code: 'NO_COINS', message: `Te faltan ${cost - coins} monedas`, missing: cost - coins });
      const g = await tx.liveGift.create({
        data: { liveSessionId: liveId, senderId: userId, hostId: l.hostId, giftId, count, coins: cost },
        select: { id: true, sender: { select: SENDER } },
      });
      await tx.walletEntry.createMany({
        data: [
          { userId, type: WalletEntryType.GIFT, coins: -cost, referenceType: 'live_gift', referenceId: g.id, idempotencyKey: `gift:${g.id}:sent` },
          { userId: l.hostId, type: WalletEntryType.GIFT, points: cost, referenceType: 'live_gift', referenceId: g.id, idempotencyKey: `gift:${g.id}:received` },
        ],
      });
      return { id: g.id, user: g.sender, coins: coins - cost };
    });
    this.live.emit(liveId, 'gift', { id: r.id, user: r.user, giftId, name: gift.name, emoji: gift.emoji, count, coins: cost });
    return { coins: r.coins };
  }

  // Carga manual del administrador mientras no exista la compra en la web (queda auditada).
  async adjust(actorId: string, username: string, coins: number, note: string, ip: string) {
    const user = await this.prisma.user.findFirst({ where: { username: { equals: username.trim().replace(/^@/, ''), mode: 'insensitive' } }, select: { id: true } });
    if (!user) throw new NotFoundException('No existe ese usuario');
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${user.id} FOR UPDATE`;
      if (coins < 0 && (await this.balance(user.id, tx)).coins + coins < 0) throw new ConflictException('No tiene tantas monedas para quitar');
      await tx.walletEntry.create({
        data: { userId: user.id, type: WalletEntryType.ADJUSTMENT, coins, referenceType: 'admin', referenceId: actorId, idempotencyKey: `admin:${randomBytes(12).toString('hex')}`, note, createdById: actorId },
      });
      await tx.auditLog.create({ data: { actorId, action: 'coins.adjust', entityType: 'user', entityId: user.id, after: { coins }, reason: note, ipAddress: ip } });
      return this.balance(user.id, tx);
    });
  }
}
