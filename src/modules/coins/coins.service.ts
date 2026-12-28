import { BadRequestException, ForbiddenException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CoinPurchaseStatus, NotificationType, WalletEntryType } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { isAdult } from '../auth/auth.service';
import { MailService } from '../mail/mail.service';
import { culqiBody, culqiCharge, keyMode, payPage, paySession, readSession } from '../communities/culqi';
import { CulqiChargeDto } from '../communities/dto';

/** Paquetes aprobados (2026-12-07), con IGV. La app nunca los muestra: solo se compran en la web (regla de Google Play). */
export const PACKS = [
  { coins: 70, cents: 700 },
  { coins: 350, cents: 3300 },
  { coins: 1400, cents: 12_500 },
  { coins: 7000, cents: 60_000 },
];
const WEB = 'https://ventigo.live/monedas/';
const money = (cents: number) => `S/ ${(cents / 100).toFixed(2)}`;

@Injectable()
export class CoinsService {
  private readonly log = new Logger(CoinsService.name);
  private readonly keys: { pk: string; sk: string; secret: string } | null;

  constructor(private readonly prisma: PrismaService, config: ConfigService, private readonly mail: MailService) {
    const pk = config.get<string>('CULQI_PUBLIC_KEY')?.trim() ?? '';
    const sk = config.get<string>('CULQI_SECRET_KEY')?.trim() ?? '';
    const secret = config.get<string>('CULQI_KEYS_SECRET') ?? '';
    const mode = keyMode(pk);
    // En producción solo llaves reales: con las de prueba, una tarjeta de mentira daría monedas que alguien podría retirar.
    const ok = !!secret && !!mode && mode === keyMode(sk) && (mode === 'live' || config.get('NODE_ENV') !== 'production');
    this.keys = ok ? { pk, sk, secret } : null;
    if (!ok && (pk || sk)) this.log.warn('Compra de monedas apagada: revisa CULQI_PUBLIC_KEY, CULQI_SECRET_KEY (mismo ambiente; en producción, las «live») y CULQI_KEYS_SECRET');
  }

  private need() {
    if (!this.keys) throw new ServiceUnavailableException('El pago en línea aún no está activado');
    return this.keys;
  }

  async mine(userId: string) {
    const history = await this.prisma.coinPurchase.findMany({
      where: { userId, status: CoinPurchaseStatus.PAID }, orderBy: { paidAt: 'desc' }, take: 50, select: { id: true, coins: true, amountCents: true, paidAt: true },
    });
    return { active: !!this.keys, packs: PACKS, history };
  }

  /** La compra se guarda antes de cobrar: el enlace firmado dice cuál es, y se paga una sola vez. */
  async checkout(userId: string, coins: number, base: string) {
    const { secret } = this.need();
    const pack = PACKS.find((p) => p.coins === coins);
    if (!pack) throw new BadRequestException('Ese paquete no existe');
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { birthDate: true } });
    // Cuentas antiguas sin fecha: entraron aceptando los Términos (solo mayores de 18); el DNI se pide al retirar.
    if (u.birthDate && !isAdult(u.birthDate.toISOString().slice(0, 10))) throw new ForbiddenException('Para comprar monedas debes tener 18 años');
    const p = await this.prisma.coinPurchase.create({ data: { userId, coins: pack.coins, amountCents: pack.cents }, select: { id: true } });
    return { url: `${base}/pay/coins/${paySession(secret, userId, p.id, pack.cents)}` };
  }

  private async purchase(token: string) {
    const s = readSession(this.need().secret, token);
    const p = s && (await this.prisma.coinPurchase.findFirst({
      where: { id: s.c, userId: s.u }, include: { user: { select: { email: true, displayName: true, phone: true } } },
    }));
    if (!p) throw new BadRequestException('Este enlace de pago venció. Vuelve a elegir tu paquete');
    return p;
  }

  async page(token: string, url: string) {
    const p = await this.purchase(token);
    const done = { title: `¡Listo! Ya tienes ${p.coins.toLocaleString('es-PE')} monedas más`, text: 'Abre Ventigo en tu celular: tu saldo ya está actualizado.', url: WEB };
    return payPage({ pk: this.need().pk, title: `${p.coins} monedas`, amount: p.amountCents, email: p.user.email, chargeUrl: `${url}/charge`, returnUrl: url, done, paid: p.status === CoinPurchaseStatus.PAID });
  }

  async charge(token: string, dto: CulqiChargeDto) {
    const p = await this.purchase(token);
    if (p.status === CoinPurchaseStatus.PAID) return { status: 'PAID' as const };
    // Un cobro a la vez por compra (doble toque, dos pestañas). Si no se sabe cómo terminó, queda tomada: mejor
    // revisar a mano que cobrar dos veces.
    const { count } = await this.prisma.coinPurchase.updateMany({ where: { id: p.id, status: CoinPurchaseStatus.PENDING, chargingAt: null }, data: { chargingAt: new Date() } });
    if (!count) return { status: 'ERROR' as const, message: `Este pago se está procesando. Si tus monedas no llegan en unos minutos, escríbenos con este código: ${p.id}` };
    let r: Awaited<ReturnType<typeof culqiCharge>>;
    try {
      r = await culqiCharge(this.need().sk, {
        amount: p.amountCents, description: `${p.coins} monedas Ventigo`, metadata: { purchaseId: p.id, userId: p.userId }, ...culqiBody(dto, p.user),
      });
    } catch (e) {
      this.log.error(`Compra ${p.id}: no se supo si Culqi cobró: ${(e as Error).message}`);
      return { status: 'ERROR' as const, message: `No pudimos confirmar el pago. No vuelvas a pagar: revisa tu banco y escríbenos con este código: ${p.id}` };
    }
    if (r.status !== 'PAID') {
      await this.prisma.coinPurchase.update({ where: { id: p.id }, data: { chargingAt: null } });
      return r;
    }
    const { chargeId } = r;
    try {
      await this.prisma.$transaction([
        this.prisma.coinPurchase.update({ where: { id: p.id }, data: { status: CoinPurchaseStatus.PAID, chargeId, paidAt: new Date() } }),
        this.prisma.walletEntry.create({
          data: { userId: p.userId, type: WalletEntryType.PURCHASE, coins: p.coins, referenceType: 'coin_purchase', referenceId: p.id, idempotencyKey: `purchase:${p.id}` },
        }),
        this.prisma.notification.create({ data: { userId: p.userId, type: NotificationType.SYSTEM, payload: { kind: 'COINS_PAID', coins: p.coins } } }),
      ]);
    } catch (e) {
      // ponytail: Culqi cobró y no se pudo acreditar. Se ve en logs con los dos códigos y se carga a mano desde Moderación → Monedas.
      this.log.error(`Cobro ${chargeId} hecho en Culqi sin acreditar (compra ${p.id}): ${(e as Error).message}`);
      return { status: 'ERROR' as const, message: `Tu pago se hizo pero no pudimos cargar tus monedas. Escríbenos con este código: ${chargeId}` };
    }
    const line = `${p.coins} monedas por ${money(p.amountCents)} (IGV incluido). Código del pago: ${chargeId}`;
    await this.mail
      .send(p.user.email, `Compraste ${p.coins} monedas en Ventigo`, `<div style="font-family:Inter,Arial,sans-serif;max-width:480px;margin:auto;color:#171722"><h2 style="color:#D6006A">Ventigo</h2><p>Recibimos tu pago:</p><p><b>${line}</b></p><p style="color:#666">Esta es una constancia; tu comprobante electrónico llega aparte.</p></div>`, `Recibimos tu pago: ${line}\n\nEsta es una constancia; tu comprobante electrónico llega aparte.`)
      .catch((e) => this.log.error(`Constancia de la compra ${p.id} sin enviar: ${(e as Error).message}`));
    return { status: 'PAID' as const };
  }
}
