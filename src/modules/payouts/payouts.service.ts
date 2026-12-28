import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { ChallengeStatus, NotificationType, Prisma, UserStatus, WalletEntryType, WithdrawalStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CloudinaryService } from '../media/cloudinary.service';
import { MailService } from '../mail/mail.service';
import { POINT_SOLES } from '../live/wallet.service';

// Reglas de «Monedas y regalos» §4: retiro en soles desde S/ 380, regalos 14 días en espera.
export const MIN_WITHDRAW_SOLES = 380;
export const MIN_WITHDRAW_POINTS = Math.round(MIN_WITHDRAW_SOLES / POINT_SOLES); // 7.600
export const HOLD_DAYS = 14;
/** Tras registrar o cambiar la cuenta bancaria: si la sesión fue robada, la persona tiene 48 h para enterarse por correo y frenarlo. */
export const ACCOUNT_COOLDOWN_HOURS = 48;
const DAY = 86_400_000;

export const BANKS = [
  'BCP', 'BBVA', 'Interbank', 'Scotiabank', 'BanBif', 'Banco Pichincha', 'Banco de la Nación', 'Mibanco', 'Banco Falabella',
  'Banco Ripley', 'Banco GNB', 'Caja Arequipa', 'Caja Huancayo', 'Caja Piura', 'Caja Cusco', 'Caja Trujillo', 'Caja Sullana', 'Otro',
] as const;

/** Soles de unos puntos, como texto con 2 decimales (5 céntimos por punto: cuenta exacta en enteros). */
export const soles = (points: number) => ((points * 5) / 100).toFixed(2);

export type PayoutAccountInput = { fullName: string; dni: string; bank: string; accountNumber: string; selfiePublicId?: string; password: string };

@Injectable()
export class PayoutsService {
  private readonly log = new Logger(PayoutsService.name);
  constructor(private readonly prisma: PrismaService, private readonly cloudinary: CloudinaryService, private readonly mail: MailService) {}

  /** Desde cuándo se puede retirar con esta cuenta (48 h después de registrarla o cambiarla). */
  private readyAt(account: { updatedAt: Date }) {
    return new Date(account.updatedAt.getTime() + ACCOUNT_COOLDOWN_HOURS * 3_600_000);
  }

  /** Aviso al correo de la cuenta: si alguien entró con su sesión, se entera aunque no tenga la app abierta. */
  private async notifyByEmail(userId: string, subject: string, line: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (!user?.email) return;
    const help = 'Si no fuiste tú, cambia tu contraseña ahora y escríbenos a consulta@wuarikes.com: no pagamos hasta revisarlo.';
    await this.mail
      .send(user.email, subject, `<div style="font-family:Inter,Arial,sans-serif;max-width:480px;margin:auto;color:#171722"><h2 style="color:#D6006A">Ventigo</h2><p>${line}</p><p style="color:#666">${help}</p></div>`, `${line}\n\n${help}`)
      .catch((e) => this.log.warn(`No se pudo enviar el aviso de cobro: ${e}`));
  }

  /** Puntos totales, en espera (regalos y retos cumplidos en los últimos 14 días) y disponibles para retirar. */
  async points(userId: string, tx: Prisma.TransactionClient = this.prisma, now = new Date()) {
    const since = new Date(now.getTime() - HOLD_DAYS * DAY);
    const [all, recent, prizes, voided] = await Promise.all([
      tx.walletEntry.aggregate({ where: { userId }, _sum: { points: true } }),
      tx.walletEntry.aggregate({
        where: { userId, type: { in: [WalletEntryType.GIFT, WalletEntryType.AD_PAYMENT] }, points: { gt: 0 }, createdAt: { gt: since } },
        _sum: { points: true }, _min: { createdAt: true }, _max: { createdAt: true },
      }),
      tx.walletEntry.aggregate({
        where: { userId, type: WalletEntryType.CHALLENGE_PRIZE, points: { gt: 0 }, createdAt: { gt: since } },
        _sum: { points: true }, _min: { createdAt: true }, _max: { createdAt: true },
      }),
      // Un reto anulado ya restó sus puntos del total: tampoco cuenta como «en espera».
      tx.challenge.aggregate({ where: { hostId: userId, status: ChallengeStatus.VOIDED, resolvedAt: { gt: since } }, _sum: { prizePoints: true } }),
    ]);
    const waiting = (recent._sum.points ?? 0) + Math.max(0, (prizes._sum.points ?? 0) - (voided._sum.prizePoints ?? 0));
    const edge = (a: Date | null, b: Date | null, pick: (...n: number[]) => number) => (a && b ? new Date(pick(a.getTime(), b.getTime())) : a ?? b);
    const total = all._sum.points ?? 0;
    const pending = Math.max(0, Math.min(waiting, total));
    const release = (d: Date | null) => (d ? new Date(d.getTime() + HOLD_DAYS * DAY) : null);
    return { total, pending, available: total - pending, nextReleaseAt: release(edge(recent._min.createdAt, prizes._min.createdAt, Math.min)), allReleasedAt: release(edge(recent._max.createdAt, prizes._max.createdAt, Math.max)) };
  }

  async me(userId: string) {
    const [p, account, withdrawals] = await Promise.all([
      this.points(userId),
      this.prisma.payoutAccount.findUnique({ where: { userId }, select: { fullName: true, dni: true, bank: true, accountNumber: true, updatedAt: true } }),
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
      account: account && { fullName: account.fullName, bank: account.bank, accountLast4: account.accountNumber.slice(-4), dniLast4: account.dni.slice(-4), readyAt: this.readyAt(account) },
      withdrawals,
    };
  }

  async saveAccount(userId: string, dto: PayoutAccountInput) {
    // Con la contraseña: una sesión robada (teléfono prestado, token filtrado) no basta para desviar los pagos.
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { passwordHash: true } });
    if (!(await bcrypt.compare(dto.password, user.passwordHash))) throw new BadRequestException('Contraseña incorrecta');
    const before = await this.prisma.payoutAccount.findUnique({ where: { userId }, select: { selfieDocId: true, fullName: true, dni: true } });
    if (!before && !dto.selfiePublicId) throw new BadRequestException('Falta tu selfie con el DNI');
    // Otro titular exige otra selfie: si no, la selfie vieja respaldaría a una persona distinta.
    const sameHolder = before && before.dni === dto.dni && before.fullName.toLowerCase() === dto.fullName.trim().toLowerCase();
    if (before && !sameHolder && !dto.selfiePublicId) throw new BadRequestException('Cambiaste el nombre o el DNI: toma una selfie nueva con ese DNI');
    if (dto.selfiePublicId) await this.cloudinary.verifyUpload(userId, 'kyc', dto.selfiePublicId);
    const data = { fullName: dto.fullName.trim(), dni: dto.dni, bank: dto.bank, accountNumber: dto.accountNumber, ...(dto.selfiePublicId && { selfieDocId: dto.selfiePublicId }) };
    await this.prisma.payoutAccount.upsert({ where: { userId }, create: { userId, ...data, selfieDocId: dto.selfiePublicId! }, update: data });
    if (before && dto.selfiePublicId && before.selfieDocId !== dto.selfiePublicId) await this.purgeSelfie(before.selfieDocId);
    await this.notifyByEmail(
      userId,
      before ? 'Cambiaste tu cuenta para cobrar en Ventigo' : 'Registraste tu cuenta para cobrar en Ventigo',
      `Tu cuenta para cobrar ahora es ${dto.bank} terminada en ${dto.accountNumber.slice(-4)}. Por seguridad, podrás retirar en ${ACCOUNT_COOLDOWN_HOURS} horas.`,
    );
    return this.me(userId);
  }

  /**
   * Pide el retiro de todos los puntos disponibles. [final]: al eliminar la cuenta, sin mínimo y con los
   * puntos en espera (se paga cuando cumplan sus 14 días). Solo deleteMe lo usa: nadie se salta el mínimo sin irse.
   */
  async request(userId: string, final = false) {
    const w = await this.reserve(userId, final);
    // También el final: deleteMe lo crea antes de anonimizar, así que el correo todavía existe.
    await this.notifyByEmail(userId, final ? 'Retiro final al eliminar tu cuenta de Ventigo' : 'Pediste un retiro en Ventigo', `Pediste retirar S/ ${soles(w.points)} a tu cuenta ${w.bank} terminada en ${w.accountNumber.slice(-4)}.`);
    const { bank: _b, accountNumber: _a, ...out } = w;
    return out;
  }

  private async reserve(userId: string, final: boolean) {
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
      const ready = this.readyAt(account);
      if (!final && ready > now) {
        throw new BadRequestException(`Por seguridad, podrás retirar ${ACCOUNT_COOLDOWN_HOURS} horas después de registrar o cambiar tu cuenta: desde el ${ready.toLocaleString('es-PE', { timeZone: 'America/Lima', dateStyle: 'short', timeStyle: 'short' })}`);
      }
      const points = final ? p.total : p.available;
      if (points <= 0) throw new BadRequestException('No tienes puntos para retirar');
      if (!final && points < MIN_WITHDRAW_POINTS) {
        throw new BadRequestException(`El mínimo para retirar es S/ ${MIN_WITHDRAW_SOLES}. Tienes S/ ${soles(points)} disponibles`);
      }
      const copy = { fullName: account.fullName, dni: account.dni, bank: account.bank, accountNumber: account.accountNumber, selfieDocId: account.selfieDocId };
      const w = await tx.withdrawal.create({
        // El final tampoco se salta las 48 h tras cambiar la cuenta, ni la espera de los regalos.
        data: { userId, points, amount: soles(points), final, payableFrom: new Date(Math.max(now.getTime(), ready.getTime(), final && p.allReleasedAt ? p.allReleasedAt.getTime() : 0)), ...copy },
        select: { id: true, points: true, amount: true, status: true, final: true, payableFrom: true, createdAt: true, bank: true, accountNumber: true },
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
        const [bySender, others] = await Promise.all([
          this.prisma.liveGift.groupBy({ by: ['senderId'], where: { hostId: w.user.id }, _sum: { coins: true } }),
          // Mismo CCI o DNI cobrando para otras cuentas: señal de una red de cuentas falsas.
          this.prisma.withdrawal.findMany({
            where: { userId: { not: w.user.id }, OR: [{ accountNumber: w.accountNumber }, { dni: w.dni }] },
            distinct: ['userId'], select: { user: { select: { username: true } } }, take: 10,
          }),
        ]);
        const total = bySender.reduce((n, s) => n + (s._sum.coins ?? 0), 0);
        const top = Math.max(0, ...bySender.map((s) => s._sum.coins ?? 0));
        return { gifts: { senders: bySender.length, topSenderPercent: total ? Math.round((top / total) * 100) : 0 }, sameBankOrDni: others.map((o) => o.user.username) };
      }),
    );
    return list.map((w, i) => ({ ...w, ...stats[i] }));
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
      // Se anuló un premio o regalo que ya estaba dentro de este retiro: rechazarlo devuelve los puntos.
      if (paid && (await this.points(w.userId, tx, now)).total < 0) throw new ConflictException('El saldo quedó en negativo porque se anuló un premio de este retiro. Recházalo para que pueda pedirlo de nuevo');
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
