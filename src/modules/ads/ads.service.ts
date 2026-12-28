import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AdDepositStatus, AdKind, AdOfferStatus, BlockKind, LiveStatus, NotificationType, Prisma, ProductStatus, StoreStatus, UserStatus, VideoStatus, Visibility, WalletEntryType, AdRefundStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { StoreAccessService } from '../commerce/store-access';
import { CloudinaryService } from '../media/cloudinary.service';
import { LiveService } from '../live/live.service';
import {
  AD_SHOW_S, ANSWER_HOURS, AUTO_EVERY_S, DEPOSIT_HOLD_HOURS, GIVE_UP_HOURS, MAX_AGENDA, PER_VIEW_DAYS, MENTIONS_PER_HOUR, MENTION_GAP_MIN, MENTION_WINDOW_MIN, REVIEW_HOURS, SHORT_DAYS,
  available, creatorGets, creatorPoints, liveAtError, mentionCents, perViewCents, reserveFor,
} from './ads.rules';
import { countPromoView, promoCents } from './promo';

export type NewCampaign = {
  kind: AdKind; auto?: number; productId: string; say: string; times?: number; niche?: string; objective?: string; perView?: boolean; show?: string; noSay?: string; sendsProduct: boolean;
  photoIds?: string[]; liveHours: number; price: number; creatorIds?: string[];
};
export type NewPromo = { productId: string; videoId?: string; budget: number; inShorts: boolean; inSearch: boolean; inLive: boolean };
export type Answer = { action: 'ACCEPT' | 'COUNTER' | 'REJECT'; price?: number; liveAt?: string };

const bad = (message: string, code = 'AD_INVALID') => new BadRequestException({ code, message });
const open: AdOfferStatus[] = [AdOfferStatus.PENDING, AdOfferStatus.COUNTERED];
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000);
// Separado del saldo: ofertas sin vencer y tratos cerrados que aún no se pagan.
const holding: AdOfferStatus[] = [AdOfferStatus.ACCEPTED, AdOfferStatus.DELIVERED, AdOfferStatus.DISPUTED, AdOfferStatus.RUNNING];
const OFFER_PERSON = { id: true, username: true, displayName: true, avatarUrl: true } as const;

/** Solo estas cuentas valen para lo que se paga. */
const REAL_USER = { emailVerifiedAt: { not: null }, status: UserStatus.ACTIVE };

@Injectable()
export class AdsService {
  private readonly log = new Logger(AdsService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: StoreAccessService,
    private readonly cloudinary: CloudinaryService,
    private readonly config: ConfigService,
    private readonly live: LiveService,
  ) {}

  /** La publicidad gasta plata de toda la empresa: dueña o administrador con «dinero» que no esté limitado a sucursales. */
  private async brandAccess(userId: string, storeId: string | undefined) {
    const a = await this.access.require(userId, storeId, 'MONEY');
    if (a.branchIds?.length) throw new ForbiddenException('La publicidad la maneja quien lleva toda la empresa');
    return a;
  }

  // Todo lo que mueve saldo o agenda va en serie: dos aceptaciones a la vez no pueden gastar el mismo sol.
  private async serial<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2034') throw new ConflictException('Hubo otro cambio al mismo tiempo. Intenta de nuevo');
      throw e;
    }
  }

  private notify(userId: string, message: string, to: 'CREATOR' | 'BRAND' = 'CREATOR') {
    return this.prisma.notification.create({ data: { userId, type: NotificationType.SYSTEM, payload: { kind: 'AD', message, to } } }).catch((e) => this.log.warn(e));
  }

  private async money(db: Prisma.TransactionClient, storeId: string) {
    const [dep, held, paid, refunds, promos] = await Promise.all([
      db.adDeposit.aggregate({ where: { storeId, status: AdDepositStatus.CONFIRMED }, _sum: { amount: true } }),
      db.adOffer.aggregate({
        where: { campaign: { storeId }, OR: [{ status: { in: holding } }, { status: { in: open }, expiresAt: { gt: new Date() } }] },
        _sum: { reserve: true },
      }),
      db.adOffer.aggregate({ where: { campaign: { storeId }, status: AdOfferStatus.PAID }, _sum: { paidCents: true } }),
      db.adRefund.aggregate({ where: { storeId, status: { not: AdRefundStatus.REJECTED } }, _sum: { amount: true } }),
      db.adPromo.findMany({ where: { storeId }, select: { active: true, budget: true, views: true } }),
    ]);
    // Una promoción activa separa todo su tope; al parar, solo cuenta lo visto.
    const promoSpent = promos.filter((p) => !p.active).reduce((s, p) => s + promoCents(p.views), 0);
    const deposited = dep._sum.amount ?? 0, refunded = refunds._sum.amount ?? 0;
    const spent = ((paid._sum.paidCents ?? 0) + promoSpent) / 100;
    const committed = (held._sum.reserve ?? 0) + promos.filter((p) => p.active).reduce((s, p) => s + p.budget, 0);
    return { deposited, committed, spent, refunded, available: Math.round((available(deposited, committed) - spent - refunded) * 100) / 100 };
  }

  // ---------- Marca ----------

  async brand(userId: string, storeId?: string) {
    const a = await this.brandAccess(userId, storeId);
    await this.settle({ campaign: { storeId: a.storeId } });
    const [money, campaigns, deposits, refunds, promos] = await Promise.all([
      this.money(this.prisma, a.storeId),
      this.prisma.adCampaign.findMany({ where: { storeId: a.storeId }, orderBy: { createdAt: 'desc' }, take: 30, include: { offers: { orderBy: { createdAt: 'asc' } } } }),
      this.prisma.adDeposit.findMany({ where: { storeId: a.storeId }, orderBy: { createdAt: 'desc' }, take: 10, select: { id: true, amount: true, status: true, note: true, createdAt: true } }),
      this.prisma.adRefund.findMany({ where: { storeId: a.storeId }, orderBy: { createdAt: 'desc' }, take: 10 }),
      this.prisma.adPromo.findMany({ where: { storeId: a.storeId }, orderBy: { createdAt: 'desc' }, take: 20 }),
    ]);
    const offers = campaigns.flatMap((c) => c.offers);
    // La marca ve el short antes de publicarlo.
    const videos = await this.prisma.video.findMany({ where: { id: { in: offers.flatMap((o) => (o.videoId ? [o.videoId] : [])) } }, select: { id: true, playbackUrl: true, thumbnailUrl: true, viewCount: true } });
    const products = await this.prisma.product.findMany({ where: { id: { in: promos.map((p) => p.productId) } }, select: { id: true, title: true } });
    const people = await this.prisma.user.findMany({ where: { id: { in: campaigns.flatMap((c) => c.offers.map((o) => o.creatorId)) } }, select: OFFER_PERSON });
    const byId = new Map(people.map((p) => [p.id, p]));
    return {
      ...money,
      depositInfo: this.config.get<string>('AD_DEPOSIT_INFO') ?? null,
      deposits,
      refunds,
      promos: promos.map((p) => ({ ...p, spentCents: promoCents(p.views), title: products.find((x) => x.id === p.productId)?.title ?? '' })),
      campaigns: campaigns.map((c) => ({ ...c, offers: c.offers.map((o) => ({ ...o, status: this.status(o), creator: byId.get(o.creatorId) ?? null, video: videos.find((v) => v.id === o.videoId) ?? null })) })),
    };
  }

  private status(o: { status: AdOfferStatus; expiresAt: Date }) {
    return open.includes(o.status) && o.expiresAt < new Date() ? 'EXPIRED' : o.status;
  }

  async create(userId: string, storeId: string | undefined, dto: NewCampaign) {
    const a = await this.brandAccess(userId, storeId);
    const product = await this.ownProduct(a.storeId, dto.productId);
    const ids = dto.auto ? await this.findCreators(userId, a.storeId, dto.kind, dto.auto, dto.niche) : [...new Set(dto.creatorIds ?? [])];
    if (!ids.length) throw bad(dto.auto ? 'Todavía no encontramos creadores disponibles. Elígelos tú' : 'Elige al menos un creador');
    const creators = await this.prisma.user.findMany({ where: { id: { in: ids }, deletedAt: null, status: UserStatus.ACTIVE }, select: { id: true } });
    if (creators.length !== ids.length) throw bad('Uno de los creadores no puede recibir ofertas: su cuenta no está verificada o está suspendida');
    if ((await Promise.all(ids.map((id) => this.access.isTeam(id, a.storeId)))).some(Boolean)) throw bad('No puedes contratar a alguien de tu propia tienda');
    if (await this.prisma.adCreatorSettings.count({ where: { userId: { in: ids }, receiving: false } })) throw bad('Uno de los creadores no está recibiendo campañas ahora');
    const times = dto.times ?? 1;
    const reserve = reserveFor(dto.kind, dto.price, dto.liveHours);
    const total = reserve * ids.length * times;
    const before = await this.money(this.prisma, a.storeId); // falla pronto, sin consultar las fotos
    if (before.available < total) throw this.short(total - before.available);
    const uploaded = await Promise.all((dto.photoIds ?? []).map(async (id) => this.cloudinary.imageUrl(await this.cloudinary.verifyUpload(userId, 'product', id), 'c_limit,w_900')));
    const photos = uploaded.length ? uploaded : product.images.slice(0, 3);
    const productName = product.title.slice(0, 80);
    const campaign = await this.serial(async (tx) => {
      const m = await this.money(tx, a.storeId);
      if (m.available < total) throw this.short(total - m.available);
      // «¿Cuántos LIVE?»: cada uno es una campaña igual, que se acepta, entrega y paga por separado.
      const data: Prisma.AdCampaignCreateInput = {
        storeId: a.storeId, createdById: userId, kind: dto.kind, productId: product.id, productName, say: dto.say.trim(), show: dto.show?.trim() || null,
        noSay: dto.noSay?.trim() || null, sendsProduct: dto.sendsProduct, photos, liveHours: dto.liveHours, price: dto.price,
        niche: dto.niche || null, objective: dto.objective || null, perView: dto.kind === AdKind.SHORT && !!dto.perView,
        offers: { create: ids.map((creatorId) => ({ creatorId, price: dto.price, reserve, expiresAt: inHours(ANSWER_HOURS) })) },
      };
      const first = await tx.adCampaign.create({ data });
      for (let i = 1; i < times; i++) await tx.adCampaign.create({ data });
      return first;
    });
    const what = dto.kind === 'MENTION' ? `hasta S/ ${dto.price} por cada anuncio de` : `S/ ${dto.price} por anunciar`;
    for (const id of ids) void this.notify(id, `Te ofrecen ${what} «${campaign.productName}». Tienes ${ANSWER_HOURS} horas`);
    return campaign;
  }

  /** «Que Ventigo busque»: quienes hicieron LIVE (o publicaron, si es un short) en los últimos 30 días, por seguidores. */
  private async findCreators(userId: string, storeId: string, kind: AdKind, count: number, niche?: string) {
    const since = inHours(-30 * 24);
    const rows = await this.prisma.user.findMany({
      where: {
        id: { not: userId }, deletedAt: null, status: UserStatus.ACTIVE,
        blocking: { none: { blockedId: userId, kind: BlockKind.BLOCK } },
        // El creador rara vez marca categoría: también cuenta la de los productos que etiquetó o mostró en LIVE.
        ...(niche && { AND: [{ OR: [
          { videos: { some: { status: VideoStatus.READY, OR: [{ categoryId: niche }, { products: { some: { product: { categoryId: niche } } } }] } } },
          { lives: { some: { products: { some: { product: { categoryId: niche } } } } } },
        ] }] }),
        ...(kind === AdKind.SHORT ? { videos: { some: { status: VideoStatus.READY, createdAt: { gt: since } } } } : { lives: { some: { startedAt: { gt: since } } } }),
      },
      orderBy: { followers: { _count: 'desc' } }, take: 50, select: { id: true },
    });
    const picked: string[] = [];
    for (const { id } of rows) {
      if (picked.length >= count) break;
      const s = await this.settings(id);
      if (s.receiving && !(await this.access.isTeam(id, storeId)) && (await this.agenda(this.prisma, id)).length < s.maxActive) picked.push(id);
    }
    return picked;
  }

  private short(missing: number) {
    const soles = Math.ceil(missing);
    return new BadRequestException({ code: 'AD_NO_FUNDS', message: `Para continuar, deposita S/ ${soles}`, missing: soles });
  }

  /** La marca responde a una contraoferta. */
  async decide(userId: string, storeId: string | undefined, offerId: string, accept: boolean) {
    const a = await this.brandAccess(userId, storeId);
    const done = await this.serial(async (tx) => {
      const o = await tx.adOffer.findFirst({ where: { id: offerId, campaign: { storeId: a.storeId } }, include: { campaign: true } });
      if (!o) throw new NotFoundException('Oferta no encontrada');
      if (this.status(o) !== AdOfferStatus.COUNTERED || !o.counterPrice) throw bad('Esta oferta ya no espera tu respuesta');
      if (!accept) return tx.adOffer.update({ where: { id: o.id }, data: { status: AdOfferStatus.REJECTED }, include: { campaign: true } });
      // Lo ofrecido ya está separado; solo hace falta cubrir la diferencia.
      const reserve = reserveFor(o.campaign.kind, o.counterPrice, o.campaign.liveHours);
      const missing = reserve - o.reserve - (await this.money(tx, a.storeId)).available;
      if (missing > 0) throw this.short(missing);
      const error = liveAtError(o.liveAt!, this.hours(o.campaign), await this.agenda(tx, o.creatorId), new Date(), (await this.settings(o.creatorId, tx)).maxActive);
      if (error) throw bad(error);
      return tx.adOffer.update({ where: { id: o.id }, data: { status: AdOfferStatus.ACCEPTED, price: o.counterPrice, reserve }, include: { campaign: true } });
    });
    void this.notify(done.creatorId, accept ? `¡Trato cerrado por «${done.campaign.productName}»!` : `La marca no aceptó tu precio por «${done.campaign.productName}»`);
    return { ok: true };
  }

  async deposit(userId: string, storeId: string | undefined, amount: number, receiptId: string, offerId?: string) {
    const a = await this.brandAccess(userId, storeId);
    if ((await this.prisma.adDeposit.count({ where: { storeId: a.storeId, status: AdDepositStatus.PENDING } })) >= 3) throw bad('Ya tienes 3 depósitos en revisión');
    const file = await this.cloudinary.verifyUpload(userId, 'receipt', receiptId);
    const d = await this.prisma.adDeposit.create({ data: { storeId: a.storeId, createdById: userId, amount, receiptUrl: this.cloudinary.imageUrl(file, 'c_limit,w_1200') } });
    if (offerId) {
      await this.prisma.adOffer.updateMany({
        where: { id: offerId, campaign: { storeId: a.storeId }, status: AdOfferStatus.COUNTERED, expiresAt: { gt: new Date() } },
        data: { expiresAt: inHours(DEPOSIT_HOLD_HOURS) },
      });
    }
    return { id: d.id, status: d.status };
  }

  // ---------- Creador ----------

  private async agenda(db: Prisma.TransactionClient, creatorId: string) {
    const rows = await db.adOffer.findMany({
      where: { creatorId, status: AdOfferStatus.ACCEPTED, liveAt: { gt: new Date() } },
      select: { liveAt: true, campaign: { select: { liveHours: true, kind: true } } },
    });
    return rows.map((r) => ({ liveAt: r.liveAt!, hours: this.hours(r.campaign) }));
  }

  private hours(c: { kind: AdKind; liveHours: number }) {
    return c.kind === AdKind.SHORT ? 0 : c.liveHours;
  }

  async mine(userId: string) {
    await this.settle({ creatorId: userId });
    const rows = await this.prisma.adOffer.findMany({ where: { creatorId: userId }, orderBy: { createdAt: 'desc' }, take: 50, include: { campaign: true } });
    const stores = await this.prisma.store.findMany({ where: { id: { in: rows.map((r) => r.campaign.storeId) } }, select: { id: true, name: true, logoUrl: true } });
    const byId = new Map(stores.map((s) => [s.id, s]));
    return rows.map((o) => ({ ...o, status: this.status(o), youGet: creatorGets(o.paidCents != null ? o.paidCents / 100 : o.price), store: byId.get(o.campaign.storeId) ?? null }));
  }

  async answer(userId: string, offerId: string, dto: Answer) {
    const done = await this.serial(async (tx) => {
      const o = await tx.adOffer.findFirst({ where: { id: offerId, creatorId: userId }, include: { campaign: true } });
      if (!o) throw new NotFoundException('Oferta no encontrada');
      if (this.status(o) !== AdOfferStatus.PENDING) throw bad('Esta oferta ya no espera tu respuesta');
      const save = (data: Prisma.AdOfferUpdateInput) => tx.adOffer.update({ where: { id: o.id }, data, include: { campaign: true } });
      if (dto.action === 'REJECT') return save({ status: AdOfferStatus.REJECTED });
      const short = o.campaign.kind === AdKind.SHORT; // no se agenda: hay SHORT_DAYS para entregarlo
      const liveAt = short ? inHours(SHORT_DAYS * 24) : new Date(dto.liveAt ?? '');
      const error = liveAtError(liveAt, this.hours(o.campaign), await this.agenda(tx, userId), new Date(), (await this.settings(userId, tx)).maxActive);
      if (error) throw bad(error);
      if (dto.action === 'ACCEPT') return save({ status: AdOfferStatus.ACCEPTED, liveAt });
      if (!dto.price || dto.price <= o.price) throw bad(`Pide más de S/ ${o.price}, o acepta la oferta`);
      return save({ status: AdOfferStatus.COUNTERED, counterPrice: dto.price, liveAt, expiresAt: inHours(ANSWER_HOURS) });
    });
    const name = done.campaign.productName;
    const message = { ACCEPT: `Un creador aceptó anunciar «${name}»`, COUNTER: `Un creador pide S/ ${done.counterPrice} por «${name}»`, REJECT: `Un creador no aceptó anunciar «${name}»` }[dto.action];
    void this.notify(done.campaign.createdById, message, 'BRAND');
    return { ok: true };
  }

  /** El creador se retira de un trato con 24 horas o más de anticipación; el dinero vuelve al saldo de la marca. */
  async cancel(userId: string, offerId: string) {
    const o = await this.prisma.adOffer.findFirst({ where: { id: offerId, creatorId: userId }, include: { campaign: true } });
    if (!o) throw new NotFoundException('Oferta no encontrada');
    const { count } = await this.prisma.adOffer.updateMany({
      where: { id: offerId, status: AdOfferStatus.ACCEPTED, liveAt: { gte: inHours(ANSWER_HOURS) } },
      data: { status: AdOfferStatus.CANCELLED },
    });
    if (!count) throw bad('Solo se cancela un trato cerrado y con 24 horas o más de anticipación');
    void this.notify(o.campaign.createdById, `El creador canceló el LIVE de «${o.campaign.productName}». Tu dinero vuelve al saldo`, 'BRAND');
    return { ok: true };
  }

  /** Se paga por quien mira: cuentas distintas, activas y con correo verificado. Las pestañas anónimas o repetidas no cuentan. */
  private async audience(liveId: string, hostId: string) {
    const sockets = (await this.live.server?.in(liveId).fetchSockets()) ?? [];
    const ids = [...new Set(sockets.map((s) => (s.data.user as { id: string } | null | undefined)?.id))].filter((x): x is string => !!x && x !== hostId);
    return this.prisma.user.count({ where: { id: { in: ids }, emailVerifiedAt: { not: null }, status: UserStatus.ACTIVE } });
  }

  /** Cada anuncio dicho en el LIVE. El pago se calcula al entregar, con quienes separaron en los 5 minutos siguientes. */
  async mention(userId: string, offerId: string) {
    const live = await this.prisma.liveSession.findFirst({ where: { hostId: userId, status: LiveStatus.LIVE }, orderBy: { startedAt: 'desc' }, select: { id: true } });
    if (!live) throw bad('Empieza tu LIVE y vuelve a tocar «Anunciar»');
    const viewers = await this.audience(live.id, userId);
    const left = await this.serial(async (tx) => {
      const o = await tx.adOffer.findFirst({ where: { id: offerId, creatorId: userId, status: AdOfferStatus.ACCEPTED }, include: { campaign: true, mentions: { orderBy: { createdAt: 'desc' } } } });
      if (!o || o.campaign.kind !== AdKind.MENTION) throw bad('Esta campaña no está activa');
      const max = MENTIONS_PER_HOUR * o.campaign.liveHours;
      if (o.mentions.length >= max) throw bad(`Ya hiciste los ${max} anuncios de esta campaña`);
      const wait = o.mentions[0] ? o.mentions[0].createdAt.getTime() + MENTION_GAP_MIN * 60_000 - Date.now() : 0;
      if (wait > 0) throw bad(`Espera ${Math.ceil(wait / 60_000)} minutos para el siguiente anuncio`);
      await tx.adMention.create({ data: { offerId, liveSessionId: live.id, viewers } });
      return max - o.mentions.length - 1;
    });
    return { viewers, left };
  }

  /** Cuánto se debe por los anuncios: cuenta personas distintas que separaron, sin el creador ni el equipo de la marca. */
  private async mentionsDue(o: { creatorId: string; price: number; campaign: { storeId: string }; mentions: { liveSessionId: string; viewers: number; createdAt: Date }[] }) {
    let cents = 0;
    for (const m of o.mentions) {
      const holds = await this.prisma.hold.findMany({
        where: { liveSessionId: m.liveSessionId, storeId: o.campaign.storeId, createdAt: { gte: m.createdAt, lt: new Date(m.createdAt.getTime() + MENTION_WINDOW_MIN * 60_000) }, userId: { not: o.creatorId }, user: REAL_USER },
        distinct: ['userId'], select: { userId: true },
      });
      const team = await Promise.all(holds.map((h) => this.access.isTeam(h.userId, o.campaign.storeId)));
      cents += mentionCents(o.price, m.viewers, team.filter((t) => !t).length);
    }
    return cents;
  }

  /** El creador entrega: el sistema comprueba que hubo LIVE o short de verdad. */
  async deliver(userId: string, offerId: string, videoId?: string) {
    const o = await this.prisma.adOffer.findFirst({ where: { id: offerId, creatorId: userId, status: AdOfferStatus.ACCEPTED }, include: { campaign: true, mentions: true } });
    if (!o) throw bad('Esta campaña no está por entregar');
    const data: Prisma.AdOfferUpdateManyMutationInput = { status: AdOfferStatus.DELIVERED, reviewUntil: inHours(REVIEW_HOURS), paidCents: o.price * 100 };
    const c = o.campaign;
    if (c.kind === AdKind.SHORT) {
      const v = await this.prisma.video.findFirst({ where: { id: videoId ?? '', ownerId: userId, status: VideoStatus.READY, visibility: Visibility.PRIVATE, deletedAt: null, createdAt: { gt: c.createdAt } }, select: { id: true } });
      if (!v) throw bad('Sube el short como «Solo yo», espera a que pase la revisión y entrégalo: se publica cuando la marca lo apruebe');
      if (await this.prisma.adOffer.count({ where: { videoId: v.id } })) throw bad('Ese short ya se usó en otra campaña');
      data.videoId = v.id;
    } else if (c.kind === AdKind.LIVE) {
      const at = o.liveAt!.getTime();
      const lives = await this.prisma.liveSession.findMany({
        where: { hostId: userId, visibility: Visibility.PUBLIC, endedAt: { not: null }, startedAt: { gte: new Date(at - 2 * 3_600_000), lte: new Date(at + 6 * 3_600_000) } },
        select: { id: true, startedAt: true, endedAt: true },
      });
      const used = await this.prisma.adOffer.findMany({ where: { liveSessionId: { in: lives.map((l) => l.id) } }, select: { liveSessionId: true } });
      const done = lives.find((l) => !used.some((u) => u.liveSessionId === l.id) && l.endedAt!.getTime() - l.startedAt!.getTime() >= (c.liveHours * 60 - 5) * 60_000);
      if (!done) throw bad(`No encontramos tu LIVE de ${c.liveHours} h en la fecha acordada. Termínalo y vuelve a intentar`);
      data.liveSessionId = done.id;
    } else {
      const last = Math.max(0, ...o.mentions.map((m) => m.createdAt.getTime()));
      if (!last) throw bad('Aún no hiciste ningún anuncio');
      if (Date.now() < last + MENTION_WINDOW_MIN * 60_000) throw bad(`Espera ${MENTION_WINDOW_MIN} minutos después del último anuncio`);
      data.paidCents = await this.mentionsDue(o);
    }
    // En transacción serializable: dos entregas a la vez no pueden usar el mismo LIVE.
    await this.serial(async (tx) => {
      const liveId = data.liveSessionId as string | undefined;
      if (liveId && (await tx.adOffer.count({ where: { liveSessionId: liveId } }))) throw bad('Ese LIVE ya se usó en otra campaña');
      const shortId = data.videoId as string | undefined;
      if (shortId && (await tx.adOffer.count({ where: { videoId: shortId } }))) throw bad('Ese short ya se usó en otra campaña');
      const { count } = await tx.adOffer.updateMany({ where: { id: o.id, status: AdOfferStatus.ACCEPTED }, data });
      if (!count) throw new ConflictException('Ya se entregó');
    });
    void this.notify(c.createdById, `Un creador cumplió con «${c.productName}». Tienes ${REVIEW_HOURS} horas para revisar; si no, se paga solo`, 'BRAND');
    return { ok: true };
  }

  /** La marca revisa la entrega: aprueba (se paga) o reclama (decide el administrador). */
  async review(userId: string, storeId: string | undefined, offerId: string, ok: boolean, reason?: string) {
    const a = await this.brandAccess(userId, storeId);
    const o = await this.prisma.adOffer.findFirst({ where: { id: offerId, status: AdOfferStatus.DELIVERED, campaign: { storeId: a.storeId } }, include: { campaign: true } });
    if (!o) throw bad('No hay nada por revisar');
    if (ok) await this.approve(o.id);
    else {
      if ((reason?.trim().length ?? 0) < 10) throw bad('Cuenta qué pasó (mínimo 10 letras)');
      const { count } = await this.prisma.adOffer.updateMany({ where: { id: o.id, status: AdOfferStatus.DELIVERED }, data: { status: AdOfferStatus.DISPUTED, disputeReason: reason!.trim() } });
      if (!count) throw new ConflictException('Ya se resolvió');
      void this.notify(o.creatorId, `La marca reclamó por «${o.campaign.productName}». Lo revisamos nosotros`);
    }
    return { ok: true };
  }

  /** Entrega aprobada: el short se publica con su etiqueta. Por vistas empieza a contar; lo demás se paga ya. */
  private async approve(offerId: string) {
    const o = await this.prisma.adOffer.findUniqueOrThrow({ where: { id: offerId }, include: { campaign: true } });
    if (o.videoId) {
      const store = await this.prisma.store.findUnique({ where: { id: o.campaign.storeId }, select: { name: true } });
      await this.prisma.video.updateMany({ where: { id: o.videoId }, data: { visibility: Visibility.PUBLIC, adLabel: `Publicidad · ${store?.name ?? ''}` } });
    }
    if (!o.campaign.perView) return this.pay(offerId);
    await this.prisma.adOffer.updateMany({ where: { id: offerId, status: { in: [AdOfferStatus.DELIVERED, AdOfferStatus.DISPUTED] } }, data: { status: AdOfferStatus.RUNNING, runningSince: new Date() } });
    void this.notify(o.creatorId, `Tu short de «${o.campaign.productName}» ya está publicado. Se paga por sus vistas`);
  }

  /** La marca pide un solo cambio al short antes de que se publique. */
  async changes(userId: string, storeId: string | undefined, offerId: string, note: string) {
    const a = await this.brandAccess(userId, storeId);
    const o = await this.prisma.adOffer.findFirst({ where: { id: offerId, status: AdOfferStatus.DELIVERED, campaign: { storeId: a.storeId, kind: AdKind.SHORT } }, include: { campaign: true } });
    if (!o) throw bad('No hay un short por revisar');
    if (o.changeNote) throw bad('Ya pediste un cambio. Aprueba o reclama');
    const { count } = await this.prisma.adOffer.updateMany({
      where: { id: o.id, status: AdOfferStatus.DELIVERED },
      data: { status: AdOfferStatus.ACCEPTED, changeNote: note.trim(), videoId: null, reviewUntil: null, paidCents: null, liveAt: inHours(SHORT_DAYS * 24) },
    });
    if (!count) throw new ConflictException('Ya se resolvió');
    void this.notify(o.creatorId, `La marca pide un cambio en tu short de «${o.campaign.productName}»`);
    return { ok: true };
  }

  /** Acredita al creador el 90 % como puntos: se retiran en «Mis ganancias» tras la espera de 14 días. */
  private async pay(offerId: string) {
    const o = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.adOffer.updateMany({ where: { id: offerId, status: { in: [AdOfferStatus.DELIVERED, AdOfferStatus.DISPUTED, AdOfferStatus.RUNNING] } }, data: { status: AdOfferStatus.PAID } });
      if (!count) return null;
      const o = await tx.adOffer.findUniqueOrThrow({ where: { id: offerId }, include: { campaign: true } });
      await tx.walletEntry.create({
        data: { userId: o.creatorId, type: WalletEntryType.AD_PAYMENT, points: creatorPoints(o.paidCents ?? 0), referenceType: 'ad_offer', referenceId: o.id, idempotencyKey: `ad:${o.id}` },
      });
      return o;
    });
    if (o) void this.notify(o.creatorId, `Ganaste S/ ${creatorGets((o.paidCents ?? 0) / 100).toFixed(2)} por «${o.campaign.productName}»`);
  }

  /** Vistas que se pagan: una por persona y día, de cuentas verificadas ajenas al creador y a la marca, desde que corre. */
  private paidViews(o: { videoId: string | null; creatorId: string; runningSince: Date | null; campaign: { storeId: string } }) {
    const { storeId } = o.campaign;
    return this.prisma.videoView.count({
      where: {
        videoId: o.videoId!, day: { gte: new Date(o.runningSince!.toISOString().slice(0, 10)) }, viewerId: { not: o.creatorId },
        viewer: { ...REAL_USER, stores: { none: { id: storeId } }, storeMemberships: { none: { storeId, acceptedAt: { not: null } } } },
      },
    });
  }

  private async inRoom(liveId: string, userId: string) {
    const sockets = (await this.live.server?.in(liveId).fetchSockets()) ?? [];
    return sockets.some((s) => (s.data.user as { id: string } | null | undefined)?.id === userId);
  }

  // ponytail: sin tarea programada; los plazos se aplican al abrir las pantallas. Con volumen, moverlo a un cron.
  private async settle(where: Prisma.AdOfferWhereInput) {
    const due = await this.prisma.adOffer.findMany({ where: { ...where, status: AdOfferStatus.DELIVERED, reviewUntil: { lt: new Date() } }, select: { id: true } });
    for (const { id } of due) await this.approve(id);
    const running = await this.prisma.adOffer.findMany({ where: { ...where, status: AdOfferStatus.RUNNING }, include: { campaign: true } });
    for (const o of running) {
      const cents = perViewCents(o.price, await this.paidViews(o));
      if (cents < o.price * 100 && o.runningSince! > inHours(-PER_VIEW_DAYS * 24)) continue;
      await this.prisma.adOffer.updateMany({ where: { id: o.id, status: AdOfferStatus.RUNNING }, data: { paidCents: cents } });
      await this.pay(o.id);
    }
    const late = await this.prisma.adOffer.findMany({ where: { ...where, status: AdOfferStatus.ACCEPTED, liveAt: { lt: inHours(-GIVE_UP_HOURS) } }, include: { campaign: true, mentions: true } });
    for (const o of late) {
      // Con anuncios ya dichos se entrega solo; sin nada que mostrar, el dinero vuelve a la marca.
      const data: Prisma.AdOfferUpdateManyMutationInput = o.mentions.length
        ? { status: AdOfferStatus.DELIVERED, reviewUntil: inHours(REVIEW_HOURS), paidCents: await this.mentionsDue(o) }
        : { status: AdOfferStatus.CANCELLED };
      await this.prisma.adOffer.updateMany({ where: { id: o.id, status: AdOfferStatus.ACCEPTED }, data });
    }
  }

  // ---------- Quien mira ----------

  private async adProduct(productId: string | null) {
    if (!productId) return null;
    const p = await this.prisma.product.findFirst({
      where: { id: productId, status: ProductStatus.ACTIVE, store: { status: StoreStatus.ACTIVE } },
      select: { id: true, title: true, price: true, stock: true, images: true, options: true, store: { select: { name: true } } },
    });
    return p && { productId: p.id, title: p.title, price: p.price, stock: p.stock, image: p.images[0] ?? null, options: p.options, brand: p.store?.name ?? '' };
  }

  /** La publicidad que se ve ahora en un LIVE: la contratada o, si no hay, un anuncio solo de 30 s cada 15 minutos. */
  async liveAd(liveId: string, viewerId?: string | null) {
    const live = await this.prisma.liveSession.findFirst({ where: { id: liveId, status: LiveStatus.LIVE }, select: { id: true, hostId: true, storeId: true, startedAt: true, visibility: true } });
    if (!live?.startedAt) return { ad: null };
    const started = live.startedAt.getTime();
    const offer = await this.prisma.adOffer.findFirst({
      where: {
        creatorId: live.hostId, status: AdOfferStatus.ACCEPTED,
        OR: [
          { campaign: { kind: AdKind.MENTION }, mentions: { some: { liveSessionId: liveId } } },
          ...(live.visibility === Visibility.PUBLIC ? [{ campaign: { kind: AdKind.LIVE }, liveAt: { gte: new Date(started - 6 * 3_600_000), lte: new Date(started + 2 * 3_600_000) } }] : []),
        ],
      },
      orderBy: { updatedAt: 'desc' },
      include: { campaign: true, mentions: { where: { liveSessionId: liveId }, orderBy: { createdAt: 'desc' }, take: 1 } },
    });
    if (offer) {
      const p = await this.adProduct(offer.campaign.productId);
      const big = !!offer.mentions[0] && Date.now() - offer.mentions[0].createdAt.getTime() < AD_SHOW_S * 1000;
      return { ad: p && { ...p, big, auto: false } };
    }
    const elapsed = Math.floor((Date.now() - started) / 1000);
    if (live.storeId || elapsed < AUTO_EVERY_S || elapsed % AUTO_EVERY_S >= AD_SHOW_S || !(await this.settings(live.hostId)).autoAds) return { ad: null };
    const promos = await this.prisma.adPromo.findMany({ where: { active: true, inLive: true }, orderBy: { views: 'asc' }, take: 5 });
    for (const promo of promos) {
      if (await this.access.isTeam(live.hostId, promo.storeId)) continue;
      const p = await this.adProduct(promo.productId);
      if (!p) continue;
      if (viewerId && viewerId !== live.hostId && (await this.inRoom(live.id, viewerId))) await countPromoView(this.prisma, promo, viewerId, live);
      return { ad: { ...p, big: true, auto: true } };
    }
    return { ad: null };
  }

  // ---------- Creador: disponibilidad y datos ----------

  async settings(userId: string, db: Prisma.TransactionClient = this.prisma) {
    return (await db.adCreatorSettings.findUnique({ where: { userId } })) ?? { userId, maxActive: MAX_AGENDA, receiving: true, autoAds: true };
  }

  async saveSettings(userId: string, data: { maxActive: number; receiving: boolean; autoAds: boolean }) {
    return this.prisma.adCreatorSettings.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  }

  /** Lo que la marca mira antes de elegir a un creador. */
  async stats(creatorId: string) {
    const since = inHours(-30 * 24);
    const [followers, lives, holds, done, cancelled, mentions] = await Promise.all([
      this.prisma.follow.count({ where: { followedId: creatorId } }),
      this.prisma.liveSession.count({ where: { hostId: creatorId, startedAt: { gt: since } } }),
      this.prisma.hold.count({ where: { liveSession: { hostId: creatorId, startedAt: { gt: since } } } }),
      this.prisma.adOffer.count({ where: { creatorId, status: AdOfferStatus.PAID } }),
      this.prisma.adOffer.count({ where: { creatorId, status: AdOfferStatus.CANCELLED, liveAt: { not: null } } }),
      this.prisma.adMention.aggregate({ where: { offer: { creatorId } }, _avg: { viewers: true } }),
    ]);
    return { followers, lives, holdsPerLive: lives ? Math.round(holds / lives) : 0, done, cancelled, viewers: mentions._avg.viewers == null ? null : Math.round(mentions._avg.viewers) };
  }

  // ---------- Devolución de saldo ----------

  async refund(userId: string, storeId: string | undefined, dto: { amount: number; bank: string; account: string; holder: string }) {
    const a = await this.brandAccess(userId, storeId);
    await this.serial(async (tx) => {
      const free = Math.floor((await this.money(tx, a.storeId)).available);
      if (dto.amount > free) throw bad(free > 0 ? `Puedes pedir hasta S/ ${free}` : 'No tienes saldo libre');
      await tx.adRefund.create({ data: { storeId: a.storeId, createdById: userId, amount: dto.amount, bank: dto.bank.trim(), account: dto.account.trim(), holder: dto.holder.trim() } });
    });
    return { ok: true };
  }

  async adminRefunds() {
    const rows = await this.prisma.adRefund.findMany({ where: { status: AdRefundStatus.PENDING }, orderBy: { createdAt: 'asc' }, take: 50 });
    const stores = await this.prisma.store.findMany({ where: { id: { in: rows.map((r) => r.storeId) } }, select: { id: true, name: true } });
    return rows.map((r) => ({ ...r, storeName: stores.find((s) => s.id === r.storeId)?.name ?? r.storeId }));
  }

  async reviewRefund(actorId: string, id: string, ok: boolean, operation: string, ip: string) {
    const status = ok ? AdRefundStatus.PAID : AdRefundStatus.REJECTED;
    const d = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.adRefund.updateMany({ where: { id, status: AdRefundStatus.PENDING }, data: { status, operation: operation.trim(), reviewedById: actorId, reviewedAt: new Date() } });
      if (!count) throw new ConflictException('Esa devolución ya se revisó');
      const row = await tx.adRefund.findUniqueOrThrow({ where: { id } });
      await tx.auditLog.create({ data: { actorId, action: ok ? 'AD_REFUND_PAY' : 'AD_REFUND_REJECT', entityType: 'ad_refund', entityId: id, after: { amount: row.amount }, reason: operation, ipAddress: ip } });
      return row;
    });
    void this.notify(d.createdById, ok ? `Te transferimos S/ ${d.amount} de tu saldo de publicidad` : `No pudimos devolver S/ ${d.amount}: ${operation}`, 'BRAND');
    return { ok: true };
  }

  // ---------- Promocionar ----------

  private async ownProduct(storeId: string, productId: string) {
    const p = await this.prisma.product.findFirst({ where: { id: productId, storeId, status: ProductStatus.ACTIVE }, select: { id: true, title: true, images: true } });
    if (!p) throw bad('Elige un producto a la venta de tu catálogo');
    return p;
  }

  async promote(userId: string, storeId: string | undefined, dto: NewPromo) {
    const a = await this.brandAccess(userId, storeId);
    if (!dto.inShorts && !dto.inSearch && !dto.inLive) throw bad('Elige dónde quieres que salga');
    await this.ownProduct(a.storeId, dto.productId);
    if (dto.inShorts) {
      // Solo un short público de la tienda (de su equipo) o hecho para una campaña suya.
      const v = await this.prisma.video.findFirst({ where: { id: dto.videoId ?? '', status: VideoStatus.READY, visibility: Visibility.PUBLIC, deletedAt: null }, select: { id: true, ownerId: true } });
      const mine = v && ((await this.access.isTeam(v.ownerId, a.storeId)) || (await this.prisma.adOffer.count({ where: { videoId: v.id, campaign: { storeId: a.storeId } } })) > 0);
      if (!mine) throw bad('Para salir en shorts, elige un short público de tu tienda o de tu campaña');
    }
    await this.serial(async (tx) => {
      const free = (await this.money(tx, a.storeId)).available;
      if (free < dto.budget) throw this.short(dto.budget - free);
      await tx.adPromo.create({ data: { storeId: a.storeId, createdById: userId, productId: dto.productId, videoId: dto.inShorts ? dto.videoId : null, budget: dto.budget, inShorts: dto.inShorts, inSearch: dto.inSearch, inLive: dto.inLive } });
    });
    return { ok: true };
  }

  /** Lo que se puede promocionar en shorts: los de la tienda y los de sus campañas, ya publicados. */
  async promotable(userId: string, storeId?: string) {
    const a = await this.brandAccess(userId, storeId);
    const offers = await this.prisma.adOffer.findMany({ where: { campaign: { storeId: a.storeId }, videoId: { not: null } }, select: { videoId: true } });
    return this.prisma.video.findMany({
      where: { status: VideoStatus.READY, visibility: Visibility.PUBLIC, deletedAt: null, OR: [{ ownerId: userId }, { id: { in: offers.map((o) => o.videoId!) } }] },
      orderBy: { createdAt: 'desc' }, take: 30, select: { id: true, caption: true, thumbnailUrl: true },
    });
  }

  async stopPromo(userId: string, storeId: string | undefined, id: string) {
    const a = await this.brandAccess(userId, storeId);
    const { count } = await this.prisma.adPromo.updateMany({ where: { id, storeId: a.storeId, active: true }, data: { active: false } });
    if (!count) throw bad('Esa promoción ya terminó');
    return { ok: true };
  }

  // ---------- Administrador ----------

  async adminDisputes() {
    const rows = await this.prisma.adOffer.findMany({ where: { status: AdOfferStatus.DISPUTED }, orderBy: { updatedAt: 'asc' }, take: 50, include: { campaign: true } });
    const people = await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.creatorId) } }, select: OFFER_PERSON });
    return rows.map((r) => ({ ...r, creator: people.find((p) => p.id === r.creatorId) ?? null }));
  }

  async resolveDispute(actorId: string, offerId: string, payCreator: boolean, ip: string) {
    const o = await this.prisma.adOffer.findFirst({ where: { id: offerId, status: AdOfferStatus.DISPUTED }, include: { campaign: true } });
    if (!o) throw new ConflictException('Ese reclamo ya se resolvió');
    if (payCreator) await this.approve(o.id);
    else await this.prisma.adOffer.updateMany({ where: { id: o.id, status: AdOfferStatus.DISPUTED }, data: { status: AdOfferStatus.CANCELLED } });
    await this.prisma.auditLog.create({ data: { actorId, action: payCreator ? 'AD_DISPUTE_PAY' : 'AD_DISPUTE_REFUND', entityType: 'ad_offer', entityId: o.id, ipAddress: ip } });
    void this.notify(o.campaign.createdById, payCreator ? `Revisamos tu reclamo por «${o.campaign.productName}»: se pagó al creador` : `Aceptamos tu reclamo por «${o.campaign.productName}»: tu dinero vuelve al saldo`, 'BRAND');
    if (!payCreator) void this.notify(o.creatorId, `No se pagó «${o.campaign.productName}» tras revisar el reclamo`);
    return { ok: true };
  }

  async adminDeposits() {
    const rows = await this.prisma.adDeposit.findMany({ where: { status: AdDepositStatus.PENDING }, orderBy: { createdAt: 'asc' }, take: 50 });
    const stores = await this.prisma.store.findMany({ where: { id: { in: rows.map((r) => r.storeId) } }, select: { id: true, name: true } });
    return rows.map((r) => ({ ...r, storeName: stores.find((s) => s.id === r.storeId)?.name ?? r.storeId }));
  }

  async reviewDeposit(actorId: string, id: string, ok: boolean, note: string | undefined, ip: string) {
    const status = ok ? AdDepositStatus.CONFIRMED : AdDepositStatus.REJECTED;
    const d = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.adDeposit.updateMany({ where: { id, status: AdDepositStatus.PENDING }, data: { status, note: note ?? null, reviewedById: actorId, reviewedAt: new Date() } });
      if (!count) throw new ConflictException('Ese depósito ya se revisó');
      const row = await tx.adDeposit.findUniqueOrThrow({ where: { id } });
      await tx.auditLog.create({ data: { actorId, action: ok ? 'AD_DEPOSIT_CONFIRM' : 'AD_DEPOSIT_REJECT', entityType: 'ad_deposit', entityId: id, after: { amount: row.amount }, reason: note, ipAddress: ip } });
      return row;
    });
    void this.notify(d.createdById, ok ? `Confirmamos tu depósito de S/ ${d.amount}` : `No pudimos confirmar tu depósito de S/ ${d.amount}: ${note}`, 'BRAND');
    return { ok: true };
  }
}
