import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CommunityPaymentStatus, NotificationType, PaymentMethod, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CommunitiesService } from './communities.service';
import { CULQI_MIN_CENTS, TAPZA_FEE, culqiBody, culqiCharge, culqiKeyWorks, keyMode, payPage, paySession, readSession, seal, unseal } from './culqi';
import { CulqiChargeDto, CulqiKeysDto } from './dto';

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
    return { url: `${base}/pay/culqi/${paySession(secret, userId, c.id, c.cents)}` };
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

  // El monto que se cobra es el que la persona vio: si el dueño cambió el precio, hay que abrir otra página.
  private async quoted(s: { c: string; a: number }) {
    const c = await this.payable(s.c);
    if (c.cents !== s.a) throw new BadRequestException('El precio cambió. Vuelve a abrir el pago desde la app');
    return c;
  }

  /** La página que abre la app: Checkout de Culqi (tarjeta y Yape) + autenticación 3DS. */
  async page(token: string, url: string) {
    const s = this.session(token);
    const [c, u] = await Promise.all([this.quoted(s), this.prisma.user.findUniqueOrThrow({ where: { id: s.u }, select: { email: true } })]);
    const cfg = { pk: c.culqiPublicKey, title: c.name.slice(0, 40), amount: c.cents, email: u.email, chargeUrl: `${url}/charge`, returnUrl: url };
    return payPage(cfg);
  }

  /** La página manda el token de Culqi; el monto y la cuenta se toman de la BD, nunca del teléfono. */
  async charge(token: string, dto: CulqiChargeDto) {
    const s = this.session(token);
    const c = await this.quoted(s);
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: s.u }, select: { displayName: true, phone: true } });
    const r = await culqiCharge(unseal(this.need(), c.culqiSecretEnc!), {
      amount: c.cents, description: `Membresía ${c.name}`.slice(0, 80), metadata: { communityId: c.id, userId: s.u }, ...culqiBody(dto, u),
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

