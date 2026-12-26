import { Prisma, PrismaClient, UserStatus, WalletEntryType } from '@prisma/client';
import { PROMO_HOST_EVERY, promoCents, promoMaxViews } from './ads.rules';

type Db = Pick<PrismaClient, 'user' | '$transaction'>;

/**
 * Una vista pagada de una promoción: solo cuentas verificadas, una por persona y día, sin pasar del tope.
 * Si salió en el LIVE de alguien, esa persona gana la mitad, en puntos.
 */
export async function countPromoView(prisma: Db, promo: { id: string; budget: number }, userId: string, live?: { id: string; hostId: string }) {
  if (!(await prisma.user.count({ where: { id: userId, emailVerifiedAt: { not: null }, status: UserStatus.ACTIVE } }))) return;
  const day = new Date(new Date().toISOString().slice(0, 10));
  const max = promoMaxViews(promo.budget);
  try {
    await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const { count } = await tx.adPromo.updateMany({ where: { id: promo.id, active: true, views: { lt: max } }, data: { views: { increment: 1 } } });
      if (!count) return;
      await tx.adPromoView.create({ data: { promoId: promo.id, userId, day, liveId: live?.id, hostId: live?.hostId } });
      await tx.adPromo.updateMany({ where: { id: promo.id, views: { gte: max } }, data: { active: false } });
      if (!live) return;
      const n = await tx.adPromoView.count({ where: { liveId: live.id, hostId: live.hostId } });
      const points = Math.floor(n / PROMO_HOST_EVERY) - Math.floor((n - 1) / PROMO_HOST_EVERY);
      if (points) {
        await tx.walletEntry.create({
          data: { userId: live.hostId, type: WalletEntryType.AD_PAYMENT, points, referenceType: 'ad_live', referenceId: live.id, idempotencyKey: `adlive:${promo.id}:${userId}:${day.getTime()}` },
        });
      }
    });
  } catch (e) {
    // Ya la vio hoy: la transacción se deshace entera y no se cobra.
    if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
  }
}

export { promoCents };
