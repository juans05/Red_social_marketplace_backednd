import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AdDepositStatus, AdKind, AdOfferStatus, BlockKind, LiveStatus, NotificationType, Prisma, UserStatus, VideoStatus, Visibility, WalletEntryType } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { StoreAccessService } from '../commerce/store-access';
import { CloudinaryService } from '../media/cloudinary.service';
import { LiveService } from '../live/live.service';
import {
  ANSWER_HOURS, DEPOSIT_HOLD_HOURS, GIVE_UP_HOURS, MAX_AGENDA, MENTIONS_PER_HOUR, MENTION_GAP_MIN, MENTION_WINDOW_MIN, REVIEW_HOURS, SHORT_DAYS,
  available, creatorGets, creatorPoints, liveAtError, mentionCents, reserveFor,
} from './ads.rules';

export type NewCampaign = {
  kind: AdKind; auto?: number; productName: string; say: string; show?: string; noSay?: string; sendsProduct: boolean;
  photoIds: string[]; liveHours: number; price: number; creatorIds?: string[];
};
export type Answer = { action: 'ACCEPT' | 'COUNTER' | 'REJECT'; price?: number; liveAt?: string };

const bad = (message: string, code = 'AD_INVALID') => new BadRequestException({ code, message });
const open: AdOfferStatus[] = [AdOfferStatus.PENDING, AdOfferStatus.COUNTERED];
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000);
// Separado del saldo: ofertas sin vencer y tratos cerrados que aún no se pagan.
const holding: AdOfferStatus[] = [AdOfferStatus.ACCEPTED, AdOfferStatus.DELIVERED, AdOfferStatus.DISPUTED];
const OFFER_PERSON = { id: true, username: true, displayName: true, avatarUrl: true } as const;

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

  private notify(userId: string, message: string) {
    return this.prisma.notification.create({ data: { userId, type: NotificationType.SYSTEM, payload: { kind: 'AD', message } } }).catch((e) => this.log.warn(e));
  }

  private async money(db: Prisma.TransactionClient, storeId: string) {
    const [dep, held, paid] = await Promise.all([
      db.adDeposit.aggregate({ where: { storeId, status: AdDepositStatus.CONFIRMED }, _sum: { amount: true } }),
      db.adOffer.aggregate({
        where: { campaign: { storeId }, OR: [{ status: { in: holding } }, { status: { in: open }, expiresAt: { gt: new Date() } }] },
        _sum: { reserve: true },
      }),
      db.adOffer.aggregate({ where: { campaign: { storeId }, status: AdOfferStatus.PAID }, _sum: { paidCents: true } }),
    ]);
    const deposited = dep._sum.amount ?? 0, spent = (paid._sum.paidCents ?? 0) / 100, committed = held._sum.reserve ?? 0;
    return { deposited, committed, spent, available: Math.round((available(deposited, committed) - spent) * 100) / 100 };
  }

  // ---------- Marca ----------

  async brand(userId: string, storeId?: string) {
    const a = await this.brandAccess(userId, storeId);
    await this.settle({ campaign: { storeId: a.storeId } });
    const [money, campaigns, deposits] = await Promise.all([
      this.money(this.prisma, a.storeId),
      this.prisma.adCampaign.findMany({ where: { storeId: a.storeId }, orderBy: { createdAt: 'desc' }, take: 30, include: { offers: { orderBy: { createdAt: 'asc' } } } }),
      this.prisma.adDeposit.findMany({ where: { storeId: a.storeId }, orderBy: { createdAt: 'desc' }, take: 10, select: { id: true, amount: true, status: true, note: true, createdAt: true } }),
    ]);
    const people = await this.prisma.user.findMany({ where: { id: { in: campaigns.flatMap((c) => c.offers.map((o) => o.creatorId)) } }, select: OFFER_PERSON });
    const byId = new Map(people.map((p) => [p.id, p]));
    return {
      ...money,
      depositInfo: this.config.get<string>('AD_DEPOSIT_INFO') ?? null,
      deposits,
      campaigns: campaigns.map((c) => ({ ...c, offers: c.offers.map((o) => ({ ...o, status: this.status(o), creator: byId.get(o.creatorId) ?? null })) })),
    };
  }

  private status(o: { status: AdOfferStatus; expiresAt: Date }) {
    return open.includes(o.status) && o.expiresAt < new Date() ? 'EXPIRED' : o.status;
  }

  async create(userId: string, storeId: string | undefined, dto: NewCampaign) {
    const a = await this.brandAccess(userId, storeId);
    const ids = dto.auto ? await this.findCreators(userId, a.storeId, dto.kind, dto.auto) : [...new Set(dto.creatorIds ?? [])];
    if (!ids.length) throw bad(dto.auto ? 'Todavía no encontramos creadores disponibles. Elígelos tú' : 'Elige al menos un creador');
    const creators = await this.prisma.user.findMany({ where: { id: { in: ids }, deletedAt: null, status: UserStatus.ACTIVE }, select: { id: true } });
    if (creators.length !== ids.length) throw bad('Uno de los creadores no puede recibir ofertas: su cuenta no está verificada o está suspendida');
    if ((await Promise.all(ids.map((id) => this.access.isTeam(id, a.storeId)))).some(Boolean)) throw bad('No puedes contratar a alguien de tu propia tienda');
    const reserve = reserveFor(dto.kind, dto.price, dto.liveHours);
    const total = reserve * ids.length;
    const before = await this.money(this.prisma, a.storeId); // falla pronto, sin consultar las fotos
    if (before.available < total) throw this.short(total - before.available);
    const photos = await Promise.all(dto.photoIds.map(async (id) => this.cloudinary.imageUrl(await this.cloudinary.verifyUpload(userId, 'product', id), 'c_limit,w_900')));
    const campaign = await this.serial(async (tx) => {
      const m = await this.money(tx, a.storeId);
      if (m.available < total) throw this.short(total - m.available);
      return tx.adCampaign.create({
        data: {
          storeId: a.storeId, createdById: userId, kind: dto.kind, productName: dto.productName.trim(), say: dto.say.trim(), show: dto.show?.trim() || null,
          noSay: dto.noSay?.trim() || null, sendsProduct: dto.sendsProduct, photos, liveHours: dto.liveHours, price: dto.price,
          offers: { create: ids.map((creatorId) => ({ creatorId, price: dto.price, reserve, expiresAt: inHours(ANSWER_HOURS) })) },
        },
      });
    });
    const what = dto.kind === 'MENTION' ? `hasta S/ ${dto.price} por cada anuncio de` : `S/ ${dto.price} por anunciar`;
    for (const id of ids) void this.notify(id, `Te ofrecen ${what} «${campaign.productName}». Tienes ${ANSWER_HOURS} horas`);
    return campaign;
  }

  /** «Que Ventigo busque»: quienes hicieron LIVE (o publicaron, si es un short) en los últimos 30 días, por seguidores. */
  private async findCreators(userId: string, storeId: string, kind: AdKind, count: number) {
    const since = inHours(-30 * 24);
    const rows = await this.prisma.user.findMany({
      where: {
        id: { not: userId }, deletedAt: null, status: UserStatus.ACTIVE,
        blocking: { none: { blockedId: userId, kind: BlockKind.BLOCK } },
        ...(kind === AdKind.SHORT ? { videos: { some: { status: VideoStatus.READY, createdAt: { gt: since } } } } : { lives: { some: { startedAt: { gt: since } } } }),
      },
      orderBy: { followers: { _count: 'desc' } }, take: 50, select: { id: true },
    });
    const picked: string[] = [];
    for (const { id } of rows) {
      if (picked.length >= count) break;
      if (!(await this.access.isTeam(id, storeId)) && (await this.agenda(this.prisma, id)).length < MAX_AGENDA) picked.push(id);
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
      const error = liveAtError(o.liveAt!, this.hours(o.campaign), await this.agenda(tx, o.creatorId));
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
      const error = liveAtError(liveAt, this.hours(o.campaign), await this.agenda(tx, userId));
      if (error) throw bad(error);
      if (dto.action === 'ACCEPT') return save({ status: AdOfferStatus.ACCEPTED, liveAt });
      if (!dto.price || dto.price <= o.price) throw bad(`Pide más de S/ ${o.price}, o acepta la oferta`);
      return save({ status: AdOfferStatus.COUNTERED, counterPrice: dto.price, liveAt, expiresAt: inHours(ANSWER_HOURS) });
    });
    const name = done.campaign.productName;
    const message = { ACCEPT: `Un creador aceptó anunciar «${name}»`, COUNTER: `Un creador pide S/ ${done.counterPrice} por «${name}»`, REJECT: `Un creador no aceptó anunciar «${name}»` }[dto.action];
    void this.notify(done.campaign.createdById, message);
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
    void this.notify(o.campaign.createdById, `El creador canceló el LIVE de «${o.campaign.productName}». Tu dinero vuelve al saldo`);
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
        where: { liveSessionId: m.liveSessionId, storeId: o.campaign.storeId, createdAt: { gte: m.createdAt, lt: new Date(m.createdAt.getTime() + MENTION_WINDOW_MIN * 60_000) }, userId: { not: o.creatorId } },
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
      const v = await this.prisma.video.findFirst({ where: { id: videoId ?? '', ownerId: userId, status: VideoStatus.READY, deletedAt: null, createdAt: { gt: c.createdAt } }, select: { id: true } });
      if (!v) throw bad('Elige un short tuyo, ya publicado y posterior a la oferta');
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
      const { count } = await tx.adOffer.updateMany({ where: { id: o.id, status: AdOfferStatus.ACCEPTED }, data });
      if (!count) throw new ConflictException('Ya se entregó');
    });
    void this.notify(c.createdById, `Un creador cumplió con «${c.productName}». Tienes ${REVIEW_HOURS} horas para revisar; si no, se paga solo`);
    return { ok: true };
  }

  /** La marca revisa la entrega: aprueba (se paga) o reclama (decide el administrador). */
  async review(userId: string, storeId: string | undefined, offerId: string, ok: boolean, reason?: string) {
    const a = await this.brandAccess(userId, storeId);
    const o = await this.prisma.adOffer.findFirst({ where: { id: offerId, status: AdOfferStatus.DELIVERED, campaign: { storeId: a.storeId } }, include: { campaign: true } });
    if (!o) throw bad('No hay nada por revisar');
    if (ok) await this.pay(o.id);
    else {
      if ((reason?.trim().length ?? 0) < 10) throw bad('Cuenta qué pasó (mínimo 10 letras)');
      const { count } = await this.prisma.adOffer.updateMany({ where: { id: o.id, status: AdOfferStatus.DELIVERED }, data: { status: AdOfferStatus.DISPUTED, disputeReason: reason!.trim() } });
      if (!count) throw new ConflictException('Ya se resolvió');
      void this.notify(o.creatorId, `La marca reclamó por «${o.campaign.productName}». Lo revisamos nosotros`);
    }
    return { ok: true };
  }

  /** Acredita al creador el 90 % como puntos: se retiran en «Mis ganancias» tras la espera de 14 días. */
  private async pay(offerId: string) {
    const o = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.adOffer.updateMany({ where: { id: offerId, status: { in: [AdOfferStatus.DELIVERED, AdOfferStatus.DISPUTED] } }, data: { status: AdOfferStatus.PAID } });
      if (!count) return null;
      const o = await tx.adOffer.findUniqueOrThrow({ where: { id: offerId }, include: { campaign: true } });
      await tx.walletEntry.create({
        data: { userId: o.creatorId, type: WalletEntryType.AD_PAYMENT, points: creatorPoints(o.paidCents ?? 0), referenceType: 'ad_offer', referenceId: o.id, idempotencyKey: `ad:${o.id}` },
      });
      return o;
    });
    if (o) void this.notify(o.creatorId, `Ganaste S/ ${creatorGets((o.paidCents ?? 0) / 100).toFixed(2)} por «${o.campaign.productName}»`);
  }

  // ponytail: sin tarea programada; los plazos se aplican al abrir las pantallas. Con volumen, moverlo a un cron.
  private async settle(where: Prisma.AdOfferWhereInput) {
    const due = await this.prisma.adOffer.findMany({ where: { ...where, status: AdOfferStatus.DELIVERED, reviewUntil: { lt: new Date() } }, select: { id: true } });
    for (const { id } of due) await this.pay(id);
    const late = await this.prisma.adOffer.findMany({ where: { ...where, status: AdOfferStatus.ACCEPTED, liveAt: { lt: inHours(-GIVE_UP_HOURS) } }, include: { campaign: true, mentions: true } });
    for (const o of late) {
      // Con anuncios ya dichos se entrega solo; sin nada que mostrar, el dinero vuelve a la marca.
      const data: Prisma.AdOfferUpdateManyMutationInput = o.mentions.length
        ? { status: AdOfferStatus.DELIVERED, reviewUntil: inHours(REVIEW_HOURS), paidCents: await this.mentionsDue(o) }
        : { status: AdOfferStatus.CANCELLED };
      await this.prisma.adOffer.updateMany({ where: { id: o.id, status: AdOfferStatus.ACCEPTED }, data });
    }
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
    if (payCreator) await this.pay(o.id);
    else await this.prisma.adOffer.updateMany({ where: { id: o.id, status: AdOfferStatus.DISPUTED }, data: { status: AdOfferStatus.CANCELLED } });
    await this.prisma.auditLog.create({ data: { actorId, action: payCreator ? 'AD_DISPUTE_PAY' : 'AD_DISPUTE_REFUND', entityType: 'ad_offer', entityId: o.id, ipAddress: ip } });
    void this.notify(o.campaign.createdById, payCreator ? `Revisamos tu reclamo por «${o.campaign.productName}»: se pagó al creador` : `Aceptamos tu reclamo por «${o.campaign.productName}»: tu dinero vuelve al saldo`);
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
    void this.notify(d.createdById, ok ? `Confirmamos tu depósito de S/ ${d.amount}` : `No pudimos confirmar tu depósito de S/ ${d.amount}: ${note}`);
    return { ok: true };
  }
}
