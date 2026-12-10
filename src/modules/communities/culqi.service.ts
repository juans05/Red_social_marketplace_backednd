import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CommunityPaymentStatus, NotificationType, PaymentMethod, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CommunitiesService } from './communities.service';
import { CULQI_MIN_CENTS, TAPZA_FEE, culqiCharge, culqiKeyWorks, keyMode, paySession, readSession, seal, unseal } from './culqi';
import { CulqiChargeDto, CulqiKeysDto } from './dto';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// JSON dentro de <script>: sin "<" para que nada cierre la etiqueta.
const inline = (o: unknown) => JSON.stringify(o).replace(/</g, '\\u003c');

@Injectable()
export class CulqiService {
  private readonly log = new Logger(CulqiService.name);
  private readonly secret?: string;

  constructor(private readonly prisma: PrismaService, private readonly communities: CommunitiesService, config: ConfigService) {
    this.secret = config.get<string>('CULQI_KEYS_SECRET') || undefined;
  }

  private need() {
    if (!this.secret) throw new ServiceUnavailableException('Los pagos con Culqi aún no están activados en el servidor');
    return this.secret;
  }

  private async owned(userId: string, id: string) {
    const c = await this.prisma.community.findFirst({ where: { id, deletedAt: null }, select: { id: true, ownerId: true } });
    if (!c) throw new NotFoundException('Comunidad no encontrada');
    if (c.ownerId !== userId) throw new ForbiddenException('Solo el dueño conecta su cuenta Culqi');
  }

  /** Dueño: conecta su cuenta Culqi (llave pública y secreta del CulqiPanel) o la quita con null. */
  async setKeys(userId: string, id: string, dto: CulqiKeysDto | null) {
    await this.owned(userId, id);
    if (!dto) {
      await this.prisma.community.update({ where: { id }, data: { culqiPublicKey: null, culqiSecretEnc: null } });
      return this.communities.detail(userId, id);
    }
    const secret = this.need();
    const pk = dto.publicKey.trim(), sk = dto.secretKey.trim();
    if (!pk.startsWith('pk_') || !sk.startsWith('sk_') || !keyMode(pk) || keyMode(pk) !== keyMode(sk)) {
      throw new BadRequestException('Usa la llave pública (pk_…) y la secreta (sk_…) del mismo ambiente de tu CulqiPanel');
    }
    if (!(await culqiKeyWorks(sk))) throw new BadRequestException('Culqi no reconoce esa llave secreta');
    await this.prisma.community.update({ where: { id }, data: { culqiPublicKey: pk, culqiSecretEnc: seal(secret, sk) } });
    return this.communities.detail(userId, id);
  }

  /** Miembro: abre la página de pago (dentro de la app). Devuelve su URL firmada. */
  async checkout(userId: string, id: string, base: string) {
    const secret = this.need();
    const c = await this.payable(id);
    if (c.ownerId === userId) throw new BadRequestException('Eres el dueño de esta comunidad');
    return { url: `${base}/pay/culqi/${paySession(secret, userId, c.id)}` };
  }

  private async payable(id: string) {
    const c = await this.prisma.community.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, name: true, ownerId: true, price: true, culqiPublicKey: true, culqiSecretEnc: true },
    });
    if (!c) throw new NotFoundException('Comunidad no encontrada');
    if (c.price == null) throw new BadRequestException('Esta comunidad es gratis');
    if (!c.culqiPublicKey || !c.culqiSecretEnc) throw new BadRequestException('Esta comunidad no recibe pagos con tarjeta');
    const cents = Math.round(Number(c.price) * 100);
    if (cents < CULQI_MIN_CENTS) throw new BadRequestException('El pago con tarjeta es desde S/ 3');
    return { ...c, cents };
  }

  private session(token: string) {
    const s = readSession(this.need(), token);
    if (!s) throw new BadRequestException('Este enlace de pago venció. Vuelve a intentarlo desde la app');
    return s;
  }

  /** La página que abre la app: Checkout de Culqi (tarjeta y Yape) + autenticación 3DS. */
  async page(token: string, url: string) {
    const s = this.session(token);
    const [c, u] = await Promise.all([this.payable(s.c), this.prisma.user.findUniqueOrThrow({ where: { id: s.u }, select: { email: true } })]);
    const cfg = { pk: c.culqiPublicKey, title: c.name.slice(0, 40), amount: c.cents, email: u.email, chargeUrl: `${url}/charge`, returnUrl: url };
    return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pagar ${esc(c.name)}</title>
<style>body{margin:0;font-family:system-ui,sans-serif;color:#17121C;background:#fff}#msg{padding:16px 20px;text-align:center;color:#6A6170}#msg.err{color:#B3261E}</style>
</head><body><div id="msg">Cargando el pago seguro…</div><div id="culqi"></div>
<script src="https://js.culqi.com/checkout-js"></script>
<script src="https://3ds.culqi.com"></script>
<script>
const cfg = ${inline(cfg)};
let tokenId = null, email = cfg.email, device = null, paying = false;
const msg = (t, err) => { const m = document.getElementById('msg'); m.textContent = t || ''; m.className = err ? 'err' : ''; };
const tell = (s) => { try { TapzaPay.postMessage(s); } catch (e) {} };
async function charge(auth) {
  if (paying) return;
  paying = true;
  msg('Procesando el pago…');
  try {
    const r = await fetch(cfg.chargeUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tokenId, email, device: device || undefined, auth3ds: auth || undefined }) });
    const j = await r.json().catch(() => ({}));
    if (j.status === 'PAID') { msg('¡Pago aprobado!'); return tell('PAID'); }
    if (j.status === '3DS') {
      msg('Tu banco pide confirmar el pago');
      Culqi3DS.settings = { charge: { totalAmount: cfg.amount, returnUrl: cfg.returnUrl, currency: 'PEN' }, card: { email } };
      return Culqi3DS.initAuthentication(tokenId);
    }
    msg(j.message || 'No se pudo realizar el cobro', true);
    tell('ERROR');
  } catch (e) {
    msg('Sin conexión. Revisa tu internet y vuelve a intentarlo.', true);
  } finally {
    paying = false;
  }
}
window.addEventListener('message', (e) => {
  if (e.origin !== location.origin || !e.data) return;
  if (e.data.parameters3DS) charge(e.data.parameters3DS);
  else if (e.data.error) { msg(e.data.error, true); tell('ERROR'); }
}, false);
(async () => {
  Culqi3DS.publicKey = cfg.pk;
  Culqi3DS.options = { showModal: true, showLoading: true, showIcon: true, style: { btnColor: '#D6006A', btnTextColor: '#FFFFFF' } };
  device = await Culqi3DS.generateDevice().catch(() => null);
  const pay = new CulqiCheckout(cfg.pk, {
    settings: { title: cfg.title, currency: 'PEN', amount: cfg.amount },
    client: { email: cfg.email },
    options: { lang: 'es', installments: false, modal: false, container: '#culqi',
      paymentMethods: { tarjeta: true, yape: true, billetera: false, bancaMovil: false, agente: false, cuotealo: false }, paymentMethodsSort: ['tarjeta', 'yape'] },
    appearance: { menuType: 'sliderTop', buttonCardPayText: 'Pagar', hiddenCulqiLogo: false,
      defaultStyle: { bannerColor: '#D6006A', buttonBackground: '#D6006A', buttonTextColor: '#FFFFFF', menuColor: '#D6006A', linksColor: '#D6006A', priceColor: '#17121C' } },
  });
  pay.culqi = () => {
    if (pay.token) { tokenId = pay.token.id; email = pay.token.email || cfg.email; charge(); }
    else if (pay.error) msg(pay.error.user_message || 'Revisa los datos e inténtalo otra vez', true);
  };
  pay.open();
  msg('');
})();
</script></body></html>`;
  }

  /** La página manda el token de Culqi; el monto y la cuenta se toman de la BD, nunca del teléfono. */
  async charge(token: string, dto: CulqiChargeDto) {
    const s = this.session(token);
    const c = await this.payable(s.c);
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: s.u }, select: { displayName: true, phone: true } });
    const [first, ...rest] = (u.displayName || 'Cliente').trim().split(/\s+/);
    const r = await culqiCharge(unseal(this.need(), c.culqiSecretEnc!), {
      amount: c.cents,
      currency_code: 'PEN',
      email: dto.email,
      source_id: dto.tokenId,
      description: `Membresía ${c.name}`.slice(0, 80),
      antifraud_details: {
        first_name: first.slice(0, 50), last_name: (rest.join(' ') || first).slice(0, 50),
        ...(u.phone && { phone_number: u.phone }), ...(dto.device && { device_finger_print_id: dto.device }),
      },
      metadata: { communityId: c.id, userId: s.u },
      ...(dto.auth3ds && { authentication_3DS: dto.auth3ds }),
    });
    if (r.status !== 'PAID') return r;
    try {
      const amount = new Prisma.Decimal(c.price!);
      const periodEnd = await this.prisma.$transaction(async (tx) => {
        const end = await this.communities.activate(tx, c.id, s.u);
        await tx.communityPayment.create({
          data: {
            communityId: c.id, userId: s.u, amount, method: PaymentMethod.CULQI, provider: 'CULQI', providerRef: r.chargeId,
            status: CommunityPaymentStatus.APPROVED, periodEnd: end, reviewedAt: new Date(), commission: amount.mul(TAPZA_FEE).toDecimalPlaces(2),
          },
        });
        return end;
      });
      await this.prisma.notification.create({ data: { userId: c.ownerId, type: NotificationType.SYSTEM, payload: { kind: 'COMMUNITY_PAYMENT_CULQI', communityId: c.id } } }).catch(() => undefined);
      return { status: 'PAID' as const, paidUntil: periodEnd };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return { status: 'PAID' as const }; // mismo cobro registrado dos veces
      // ponytail: Culqi cobró y no se pudo dar el acceso. Se ve en logs con el id del cobro; conciliar a mano (o con webhooks de Culqi más adelante).
      this.log.error(`Cobro ${r.chargeId} hecho en Culqi sin registrar (comunidad ${c.id}, usuario ${s.u}): ${(e as Error).message}`);
      return { status: 'ERROR' as const, message: `Tu pago se hizo pero no pudimos activar tu acceso. Escríbenos con este código: ${r.chargeId}` };
    }
  }

  /** Admin: lo que cada dueño le debe a Ventigo por pagos con Culqi en un rango de fechas. */
  async commissions(from: Date, to: Date) {
    const rows = await this.prisma.communityPayment.groupBy({
      by: ['communityId'],
      where: { provider: 'CULQI', status: CommunityPaymentStatus.APPROVED, createdAt: { gte: from, lt: to } },
      _sum: { amount: true, commission: true },
      _count: true,
    });
    const cs = await this.prisma.community.findMany({ where: { id: { in: rows.map((r) => r.communityId) } }, select: { id: true, name: true, owner: { select: { username: true, email: true } } } });
    return rows.map((r) => ({ community: cs.find((c) => c.id === r.communityId), payments: r._count, collected: r._sum.amount, commission: r._sum.commission }));
  }
}

