import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { NotificationType, Prisma, UserStatus, WalletEntryType, WithdrawalStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CloudinaryService } from '../media/cloudinary.service';
import { POINT_SOLES } from '../live/wallet.service';

// Reglas de «Monedas y regalos» §4: retiro en soles desde S/ 380, regalos 14 días en espera.
export const MIN_WITHDRAW_SOLES = 380;
export const MIN_WITHDRAW_POINTS = Math.round(MIN_WITHDRAW_SOLES / POINT_SOLES); // 7.600
export const HOLD_DAYS = 14;
const DAY = 86_400_000;

export const BANKS = [
  'BCP', 'BBVA', 'Interbank', 'Scotiabank', 'BanBif', 'Banco Pichincha', 'Banco de la Nación', 'Mibanco', 'Banco Falabella',
  'Banco Ripley', 'Banco GNB', 'Caja Arequipa', 'Caja Huancayo', 'Caja Piura', 'Caja Cusco', 'Caja Trujillo', 'Caja Sullana', 'Otro',
] as const;

/** Soles de unos puntos, como texto con 2 decimales (5 céntimos por punto: cuenta exacta en enteros). */
export const soles = (points: number) => ((points * 5) / 100).toFixed(2);

export type PayoutAccountInput = { fullName: string; dni: string; bank: string; accountNumber: string; selfiePublicId?: string };

@Injectable()
export class PayoutsService {
  constructor(private readonly prisma: PrismaService, private readonly cloudinary: CloudinaryService) {}

  /** Puntos totales, en espera (regalos de los últimos 14 días) y disponibles para retirar. */
  async points(userId: string, tx: Prisma.TransactionClient = this.prisma, now = new Date()) {
    const since = new Date(now.getTime() - HOLD_DAYS * DAY);
    const [all, recent] = await Promise.all([
      tx.walletEntry.aggregate({ where: { userId }, _sum: { points: true } }),
      tx.walletEntry.aggregate({
        where: { userId, type: WalletEntryType.GIFT, points: { gt: 0 }, createdAt: { gt: since } },
        _sum: { points: true }, _min: { createdAt: true }, _max: { createdAt: true },
      }),
    ]);
    const total = all._sum.points ?? 0;
    const pending = Math.max(0, Math.min(recent._sum.points ?? 0, total));
    const release = (d: Date | null) => (d ? new Date(d.getTime() + HOLD_DAYS * DAY) : null);
    return { total, pending, available: total - pending, nextReleaseAt: release(recent._min.createdAt), allReleasedAt: release(recent._max.createdAt) };
  }

  async me(userId: string) {
    const [p, account, withdrawals] = await Promise.all([
      this.points(userId),
      this.prisma.payoutAccount.findUnique({ where: { userId }, select: { fullName: true, dni: true, bank: true, accountNumber: true } }),
      this.prisma.withdrawal.findMany({
        where: { userId }, orderBy: { createdAt: 'desc' }, take: 20,
        select: { id: true, points: true, amount: true, status: true, final: true, operationNumber: true, note: true, createdAt: true, reviewedAt: true },
      }),
    ]);
    return {
      ...p,
      availableSoles: soles(Math.max(p.available, 0)),
      pendingSoles: soles(p.pending),
      minSoles: MIN_WITHDRAW_SOLES,
      minPoints: MIN_WITHDRAW_POINTS,
      banks: BANKS,
      // Solo los últimos 4 dígitos de la cuenta y del DNI: la pantalla no necesita más.
      account: account && { fullName: account.fullName, bank: account.bank, accountLast4: account.accountNumber.slice(-4), dniLast4: account.dni.slice(-4) },
      withdrawals,
    };
  }

  async saveAccount(userId: string, dto: PayoutAccountInput) {
    const before = await this.prisma.payoutAccount.findUnique({ where: { userId }, select: { selfieDocId: true } });
    if (!before && !dto.selfiePublicId) throw new BadRequestException('Falta tu selfie con el DNI');
    if (dto.selfiePublicId) await this.cloudinary.verifyUpload(userId, 'kyc', dto.selfiePublicId);
    const data = { fullName: dto.fullName.trim(), dni: dto.dni, bank: dto.bank, accountNumber: dto.accountNumber, ...(dto.selfiePublicId && { selfieDocId: dto.selfiePublicId }) };
    await this.prisma.payoutAccount.upsert({ where: { userId }, create: { userId, ...data, selfieDocId: dto.selfiePublicId! }, update: data });
    if (before && dto.selfiePublicId && before.selfieDocId !== dto.selfiePublicId) await this.purgeSelfie(before.selfieDocId);
    return this.me(userId);
  }

  /**
   * Pide el retiro de todos los puntos disponibles. [final]: al eliminar la cuenta, sin mínimo y con los
   * puntos en espera (se paga cuando cumplan sus 14 días). Solo deleteMe lo usa: nadie se salta el mínimo sin irse.
   */
  async request(userId: string, final = false) {
    const account = await this.prisma.payoutAccount.findUnique({ where: { userId } });
    if (!account) throw new BadRequestException({ code: 'NO_PAYOUT_ACCOUNT', message: 'Primero registra tu cuenta bancaria' });
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      // Un retiro a la vez por persona: sin esto, dos pedidos simultáneos apartarían los mismos puntos.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
      if (await tx.withdrawal.findFirst({ where: { userId, status: WithdrawalStatus.REQUESTED }, select: { id: true } })) {
        throw new ConflictException('Ya tienes un retiro en proceso');
      }
      const p = await this.points(userId, tx, now);
      const points = final ? p.total : p.available;
      if (points <= 0) throw new BadRequestException('No tienes puntos para retirar');
      if (!final && points < MIN_WITHDRAW_POINTS) {
        throw new BadRequestException(`El mínimo para retirar es S/ ${MIN_WITHDRAW_SOLES}. Tienes S/ ${soles(points)} disponibles`);
      }
      const copy = { fullName: account.fullName, dni: account.dni, bank: account.bank, accountNumber: account.accountNumber, selfieDocId: account.selfieDocId };
      const w = await tx.withdrawal.create({
        data: { userId, points, amount: soles(points), final, payableFrom: final && p.pending > 0 ? p.allReleasedAt! : now, ...copy },
        select: { id: true, points: true, amount: true, status: true, final: true, payableFrom: true, createdAt: true },
      });
      await tx.walletEntry.create({
        data: { userId, type: WalletEntryType.WITHDRAWAL, points: -points, referenceType: 'withdrawal', referenceId: w.id, idempotencyKey: `withdrawal:${w.id}` },
      });
      return w;
    });
  }

  /** Al eliminar la cuenta: retiro final de todo (si registró su cuenta bancaria) y se borran sus datos de cobro. */
  async closeAccount(userId: string) {
    const account = await this.prisma.payoutAccount.findUnique({ where: { userId }, select: { selfieDocId: true } });
    if (!account) return null;
    const { total } = await this.points(userId);
    const open = await this.prisma.withdrawal.findFirst({ where: { userId, status: WithdrawalStatus.REQUESTED }, select: { id: true } });
    const w = total > 0 && !open ? await this.request(userId, true) : null;
    await this.prisma.payoutAccount.delete({ where: { userId } });
    await this.purgeSelfie(account.selfieDocId);
    return w;
  }

  async adminList(status: WithdrawalStatus = WithdrawalStatus.REQUESTED) {
    const list = await this.prisma.withdrawal.findMany({
      where: { status },
      orderBy: { createdAt: status === WithdrawalStatus.REQUESTED ? 'asc' : 'desc' },
      take: 100,
      select: {
        id: true, points: true, amount: true, status: true, final: true, payableFrom: true, fullName: true, dni: true, bank: true,
        accountNumber: true, operationNumber: true, note: true, createdAt: true, reviewedAt: true,
        user: { select: { id: true, username: true, status: true, createdAt: true } },
      },
    });
    // Para detectar fraude: de cuántas personas vienen los regalos y cuánto pesa la que más regaló.
    const stats = await Promise.all(
      list.map(async (w) => {
        const bySender = await this.prisma.liveGift.groupBy({ by: ['senderId'], where: { hostId: w.user.id }, _sum: { coins: true } });
        const total = bySender.reduce((n, s) => n + (s._sum.coins ?? 0), 0);
        const top = Math.max(0, ...bySender.map((s) => s._sum.coins ?? 0));
        return { senders: bySender.length, topSenderPercent: total ? Math.round((top / total) * 100) : 0 };
      }),
    );
    return list.map((w, i) => ({ ...w, gifts: stats[i] }));
  }

  async selfie(actorId: string, id: string, ip: string) {
    const w = await this.prisma.withdrawal.findUnique({ where: { id }, select: { selfieDocId: true } });
    if (!w) throw new NotFoundException('Retiro no encontrado');
    const res = await fetch(this.cloudinary.privateImageUrl(w.selfieDocId));
    if (!res.ok) throw new NotFoundException('No se pudo cargar la selfie');
    await this.prisma.auditLog.create({ data: { actorId, action: 'withdrawal.selfie.view', entityType: 'withdrawal', entityId: id, ipAddress: ip } });
    return Buffer.from(await res.arrayBuffer());
  }

  /** Pagado (con el número de operación de la transferencia) o rechazado (los puntos vuelven). Auditado. */
  async resolve(actorId: string, id: string, paid: boolean, detail: string, ip: string) {
    const now = new Date();
    const w = await this.prisma.$transaction(async (tx) => {
      const w = await tx.withdrawal.findUnique({ where: { id }, select: { id: true, userId: true, points: true, amount: true, final: true, payableFrom: true, selfieDocId: true, user: { select: { status: true } } } });
      if (!w) throw new NotFoundException('Retiro no encontrado');
      if (paid && w.payableFrom > now) throw new BadRequestException(`Aún no: los regalos de este retiro terminan su espera el ${w.payableFrom.toLocaleDateString('es-PE')}`);
      if (paid && w.final && w.user.status !== UserStatus.DELETED) throw new BadRequestException('Es un retiro final: se paga cuando la cuenta ya está eliminada');
      const { count } = await tx.withdrawal.updateMany({
        where: { id, status: WithdrawalStatus.REQUESTED },
        data: { status: paid ? WithdrawalStatus.PAID : WithdrawalStatus.REJECTED, reviewedById: actorId, reviewedAt: now, ...(paid ? { operationNumber: detail } : { note: detail }) },
      });
      if (!count) throw new ConflictException('Este retiro ya fue resuelto');
      if (!paid) {
        await tx.walletEntry.create({
          data: { userId: w.userId, type: WalletEntryType.WITHDRAWAL_REFUND, points: w.points, referenceType: 'withdrawal', referenceId: id, idempotencyKey: `withdrawal:${id}:refund`, createdById: actorId },
        });
      }
      await tx.notification.create({
        data: { userId: w.userId, type: NotificationType.SYSTEM, payload: { kind: 'WITHDRAWAL', status: paid ? 'PAID' : 'REJECTED', amount: w.amount.toFixed(2), ...(!paid && { reason: detail }) } },
      });
      await tx.auditLog.create({
        data: { actorId, action: paid ? 'withdrawal.pay' : 'withdrawal.reject', entityType: 'withdrawal', entityId: id, after: { amount: w.amount.toFixed(2), points: w.points }, reason: detail, ipAddress: ip },
      });
      return w;
    });
    // Cuenta eliminada: ya no hace falta su selfie con DNI.
    if (w.user.status === UserStatus.DELETED) await this.purgeSelfie(w.selfieDocId);
    return { id, status: paid ? WithdrawalStatus.PAID : WithdrawalStatus.REJECTED };
  }

  /** Borra una selfie con DNI de Cloudinary si ya no la usa ninguna cuenta de cobro ni un retiro abierto. */
  private async purgeSelfie(publicId: string) {
    const [account, open] = await Promise.all([
      this.prisma.payoutAccount.findFirst({ where: { selfieDocId: publicId }, select: { userId: true } }),
      this.prisma.withdrawal.findFirst({ where: { selfieDocId: publicId, status: WithdrawalStatus.REQUESTED }, select: { id: true } }),
    ]);
    if (!account && !open) void this.cloudinary.destroy('image', publicId, 'authenticated');
  }
}
