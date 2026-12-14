import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { NotificationType, Prisma, StoreRole, StoreStatus, UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

/** Lo que la dueña puede darle a un administrador. LIVE = hacer LIVE él mismo, con todas las herramientas. */
export const ADMIN_PERMS = ['PRODUCTS', 'DISCOUNTS', 'ORDERS', 'PAYMENTS', 'MONEY', 'TEAM_LIVE', 'LIVE'] as const;
/** Lo que puede hacer en el LIVE quien lo presenta. */
export const LIVE_PERMS = ['SHOWCASE', 'OFFERS', 'TRIVIA', 'YAPA'] as const;
export type Perm = (typeof ADMIN_PERMS)[number] | (typeof LIVE_PERMS)[number];
export const MAX_OWN_STORES = 5;
const NO_LIMIT = 100;

export type Access = {
  storeId: string; ownerId: string; status: StoreStatus;
  role: 'OWNER' | StoreRole; perms: string[]; maxOfferPercent: number; maxPrizePercent: number;
};

const PERM_LABEL: Record<Perm, string> = {
  PRODUCTS: 'cambiar productos', DISCOUNTS: 'cambiar descuentos', ORDERS: 'ver y atender pedidos', PAYMENTS: 'configurar los cobros',
  MONEY: 'retirar o devolver dinero', TEAM_LIVE: 'configurar a quien hace el LIVE', LIVE: 'hacer LIVE de esta tienda',
  SHOWCASE: 'poner productos en vitrina', OFFERS: 'lanzar ofertas relámpago', TRIVIA: 'hacer trivias', YAPA: 'dar yapa',
};

/** La dueña puede todo. El administrador, lo marcado (con LIVE, todas las herramientas del LIVE). El presentador, solo el LIVE. */
export function can(a: Pick<Access, 'role' | 'perms'>, p: Perm): boolean {
  if (a.role === 'OWNER') return true;
  if (a.role === StoreRole.ADMIN) return a.perms.includes(p) || ((LIVE_PERMS as readonly string[]).includes(p) && a.perms.includes('LIVE'));
  return p === 'LIVE' || ((LIVE_PERMS as readonly string[]).includes(p) && a.perms.includes(p));
}

/**
 * ¿Puede quien configura dar este rol, estos permisos y estos topes? Nadie da lo que no tiene.
 * Devuelve el motivo si no puede.
 */
export function grantError(actor: Pick<Access, 'role' | 'perms' | 'maxOfferPercent' | 'maxPrizePercent'>, role: StoreRole, perms: string[], maxOffer?: number | null, maxPrize?: number | null) {
  const allowed: readonly string[] = role === StoreRole.ADMIN ? ADMIN_PERMS : LIVE_PERMS;
  const bad = perms.find((p) => !allowed.includes(p));
  if (bad) return `Ese permiso no existe para este rol: ${bad}`;
  if (role === StoreRole.ADMIN && actor.role !== 'OWNER') return 'Solo la dueña nombra administradores';
  if (role === StoreRole.PRESENTER && !can(actor, 'TEAM_LIVE')) return 'No tienes permiso para configurar a quien hace el LIVE';
  const missing = perms.find((p) => !can(actor, p as Perm));
  if (missing) return `No puedes dar un permiso que no tienes: ${PERM_LABEL[missing as Perm]}`;
  if (maxOffer != null && maxOffer > actor.maxOfferPercent) return `Tu tope de descuento es ${actor.maxOfferPercent} %`;
  if (maxPrize != null && maxPrize > actor.maxPrizePercent) return `Tu tope de premio es ${actor.maxPrizePercent} %`;
  return null;
}

const MEMBER_SELECT = {
  id: true, role: true, permissions: true, maxOfferPercent: true, maxPrizePercent: true, acceptedAt: true, createdAt: true,
  user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
  configuredBy: { select: { id: true, username: true } },
} satisfies Prisma.StoreMemberSelect;

@Injectable()
export class StoreAccessService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Con qué tienda trabaja esta persona y qué puede hacer. Sin storeId: su primera tienda propia
   * (así las versiones de la app que no eligen tienda siguen funcionando igual).
   */
  async access(userId: string, storeId?: string | null): Promise<Access | null> {
    const store = storeId
      ? await this.prisma.store.findUnique({ where: { id: storeId }, select: { id: true, ownerId: true, status: true } })
      : await this.prisma.store.findFirst({ where: { ownerId: userId, status: { not: StoreStatus.CLOSED } }, orderBy: { createdAt: 'asc' }, select: { id: true, ownerId: true, status: true } });
    if (!store) return null;
    const base = { storeId: store.id, ownerId: store.ownerId, status: store.status };
    if (store.ownerId === userId) return { ...base, role: 'OWNER', perms: [...ADMIN_PERMS, ...LIVE_PERMS], maxOfferPercent: NO_LIMIT, maxPrizePercent: NO_LIMIT };
    const m = await this.prisma.storeMember.findUnique({ where: { storeId_userId: { storeId: store.id, userId } } });
    if (!m?.acceptedAt) return null;
    const limited = m.role === StoreRole.PRESENTER;
    return { ...base, role: m.role, perms: m.permissions, maxOfferPercent: limited ? m.maxOfferPercent ?? NO_LIMIT : NO_LIMIT, maxPrizePercent: limited ? m.maxPrizePercent ?? NO_LIMIT : NO_LIMIT };
  }

  /** Como access, pero exige el permiso y que la tienda esté activa. */
  async require(userId: string, storeId: string | null | undefined, p: Perm, { active = true } = {}) {
    const a = await this.access(userId, storeId);
    if (!a) throw new BadRequestException({ code: 'NO_STORE', message: 'Primero abre tu tienda' });
    if (!can(a, p)) throw new ForbiddenException({ code: 'NO_PERMISSION', message: `No tienes permiso para ${PERM_LABEL[p]}` });
    if (active && a.status !== StoreStatus.ACTIVE) throw new ForbiddenException('Esta tienda está suspendida');
    return a;
  }

  /** Tiendas en las que esta persona puede vender (en LIVE y en videos). */
  async sellableStoreIds(userId: string) {
    const [own, member] = await Promise.all([
      this.prisma.store.findMany({ where: { ownerId: userId, status: StoreStatus.ACTIVE }, select: { id: true } }),
      this.prisma.storeMember.findMany({ where: { userId, acceptedAt: { not: null }, store: { status: StoreStatus.ACTIVE } }, select: { storeId: true, role: true, permissions: true } }),
    ]);
    return [...own.map((s) => s.id), ...member.filter((m) => can({ role: m.role, perms: m.permissions }, 'LIVE')).map((m) => m.storeId)];
  }

  /** ¿Es parte de la tienda (dueña o equipo aceptado)? No puede separar ni comprar lo suyo. */
  async isTeam(userId: string, storeId: string) {
    const s = await this.prisma.store.findUnique({ where: { id: storeId }, select: { ownerId: true, members: { where: { userId, acceptedAt: { not: null } }, select: { id: true } } } });
    return !!s && (s.ownerId === userId || s.members.length > 0);
  }

  /** A quién avisar de un pedido: la dueña y los administradores que atienden pedidos. */
  async orderPeople(storeId: string) {
    const s = await this.prisma.store.findUniqueOrThrow({
      where: { id: storeId },
      select: { ownerId: true, members: { where: { role: StoreRole.ADMIN, acceptedAt: { not: null }, permissions: { has: 'ORDERS' } }, select: { userId: true } } },
    });
    return [s.ownerId, ...s.members.map((m) => m.userId)];
  }

  // ---------- Mis tiendas y equipo ----------

  async mine(userId: string) {
    const [own, member] = await Promise.all([
      this.prisma.store.findMany({ where: { ownerId: userId, status: { not: StoreStatus.CLOSED } }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true, slug: true, logoUrl: true, verificationStatus: true, status: true } }),
      this.prisma.storeMember.findMany({
        where: { userId, store: { status: { not: StoreStatus.CLOSED } } }, orderBy: { createdAt: 'asc' },
        select: { id: true, role: true, permissions: true, acceptedAt: true, store: { select: { id: true, name: true, slug: true, logoUrl: true, verificationStatus: true, status: true, owner: { select: { username: true } } } } },
      }),
    ]);
    return { own, member, maxOwn: MAX_OWN_STORES };
  }

  async team(userId: string, storeId?: string | null) {
    const a = await this.access(userId, storeId);
    if (!a || (a.role !== 'OWNER' && !can(a, 'TEAM_LIVE'))) throw new ForbiddenException('No puedes ver el equipo de esta tienda');
    const [owner, members] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: a.ownerId }, select: { id: true, username: true, displayName: true, avatarUrl: true } }),
      this.prisma.storeMember.findMany({ where: { storeId: a.storeId }, orderBy: { createdAt: 'asc' }, select: MEMBER_SELECT }),
    ]);
    // Un administrador sin permiso de equipo no llega aquí; con él ve a todos pero solo cambia a quienes hacen el LIVE.
    return { owner, members, me: { role: a.role, perms: a.perms, maxOfferPercent: a.maxOfferPercent, maxPrizePercent: a.maxPrizePercent } };
  }

  async invite(userId: string, storeId: string | null | undefined, dto: MemberInput & { username: string }) {
    const a = await this.access(userId, storeId);
    if (!a) throw new BadRequestException({ code: 'NO_STORE', message: 'Primero abre tu tienda' });
    const err = grantError(a, dto.role, dto.permissions, dto.maxOfferPercent, dto.maxPrizePercent);
    if (err) throw new ForbiddenException(err);
    const u = await this.prisma.user.findFirst({ where: { username: { equals: dto.username.trim().replace(/^@/, ''), mode: 'insensitive' }, deletedAt: null }, select: { id: true } });
    if (!u) throw new NotFoundException('No encontramos a esa persona');
    if (u.id === a.ownerId) throw new BadRequestException('Esa persona es la dueña de la tienda');
    if (await this.prisma.storeMember.findUnique({ where: { storeId_userId: { storeId: a.storeId, userId: u.id } } })) throw new BadRequestException('Esa persona ya está en el equipo');
    const m = await this.prisma.storeMember.create({ data: { storeId: a.storeId, userId: u.id, ...memberData(dto), configuredById: userId }, select: MEMBER_SELECT });
    const store = await this.prisma.store.findUnique({ where: { id: a.storeId }, select: { name: true } });
    await this.prisma.notification.create({ data: { userId: u.id, type: NotificationType.SYSTEM, payload: { kind: 'STORE_INVITE', storeId: a.storeId, storeName: store?.name, role: dto.role } } }).catch(() => undefined);
    return m;
  }

  async update(userId: string, storeId: string | null | undefined, memberId: string, dto: MemberInput) {
    const { a, m } = await this.manageable(userId, storeId, memberId);
    if (dto.role !== m.role && a.role !== 'OWNER') throw new ForbiddenException('Solo la dueña cambia el rol');
    const err = grantError(a, dto.role, dto.permissions, dto.maxOfferPercent, dto.maxPrizePercent);
    if (err) throw new ForbiddenException(err);
    return this.prisma.storeMember.update({ where: { id: m.id }, data: { ...memberData(dto), configuredById: userId }, select: MEMBER_SELECT });
  }

  /** Quitar a alguien (o salir uno mismo). El equipo de LIVE que armó un administrador pasa a la dueña. */
  async remove(userId: string, storeId: string | null | undefined, memberId: string) {
    const self = await this.prisma.storeMember.findFirst({ where: { id: memberId, userId }, select: { id: true, storeId: true } });
    const m = self ? await this.prisma.storeMember.findUniqueOrThrow({ where: { id: self.id }, select: { id: true, storeId: true, userId: true, store: { select: { ownerId: true } } } }) : (await this.manageable(userId, storeId, memberId)).m;
    await this.prisma.$transaction([
      this.prisma.storeMember.updateMany({ where: { storeId: m.storeId, configuredById: m.userId }, data: { configuredById: m.store.ownerId } }),
      this.prisma.storeMember.delete({ where: { id: m.id } }),
    ]);
    return { ok: true };
  }

  async accept(userId: string, storeId: string) {
    const { count } = await this.prisma.storeMember.updateMany({ where: { storeId, userId, acceptedAt: null }, data: { acceptedAt: new Date() } });
    if (!count) throw new NotFoundException('No tienes una invitación de esta tienda');
    // Quien entra a un equipo ya vende: la app le muestra «Mi tienda» y el LIVE de venta.
    await this.prisma.user.updateMany({ where: { id: userId, NOT: { roles: { has: UserRole.SELLER } } }, data: { roles: { push: UserRole.SELLER } } });
    return this.mine(userId);
  }

  async decline(userId: string, storeId: string) {
    await this.prisma.storeMember.deleteMany({ where: { storeId, userId, acceptedAt: null } });
    return this.mine(userId);
  }

  // La dueña cambia a cualquiera; un administrador con TEAM_LIVE, solo a quienes hacen el LIVE.
  private async manageable(userId: string, storeId: string | null | undefined, memberId: string) {
    const a = await this.access(userId, storeId);
    const m = a && (await this.prisma.storeMember.findFirst({ where: { id: memberId, storeId: a.storeId }, select: { id: true, storeId: true, userId: true, role: true, store: { select: { ownerId: true } } } }));
    if (!a || !m) throw new NotFoundException('No encontramos a esa persona en el equipo');
    if (a.role !== 'OWNER' && !(m.role === StoreRole.PRESENTER && can(a, 'TEAM_LIVE'))) throw new ForbiddenException('No puedes cambiar a esta persona');
    return { a, m };
  }
}

export type MemberInput = { role: StoreRole; permissions: string[]; maxOfferPercent?: number | null; maxPrizePercent?: number | null };
const memberData = (d: MemberInput) => ({
  role: d.role, permissions: [...new Set(d.permissions)],
  maxOfferPercent: d.role === StoreRole.PRESENTER ? d.maxOfferPercent ?? null : null,
  maxPrizePercent: d.role === StoreRole.PRESENTER ? d.maxPrizePercent ?? null : null,
});
