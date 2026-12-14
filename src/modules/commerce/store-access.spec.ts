import { StoreRole } from '@prisma/client';
import { can, grantError } from './store-access';

const owner = { role: 'OWNER' as const, perms: [], maxOfferPercent: 100, maxPrizePercent: 100 };
const admin = (perms: string[]) => ({ role: StoreRole.ADMIN, perms, maxOfferPercent: 100, maxPrizePercent: 100 });
const presenter = (perms: string[], maxOffer = 30) => ({ role: StoreRole.PRESENTER, perms, maxOfferPercent: maxOffer, maxPrizePercent: 15 });

describe('Permisos de la tienda', () => {
  it('the owner can do everything; an admin only what was checked', () => {
    expect(can(owner, 'MONEY')).toBe(true);
    expect(can(admin(['ORDERS']), 'ORDERS')).toBe(true);
    expect(can(admin(['ORDERS']), 'MONEY')).toBe(false);
  });

  it('an admin who can go live gets every LIVE tool; a presenter only the checked ones', () => {
    expect(can(admin(['LIVE']), 'OFFERS')).toBe(true);
    expect(can(admin(['ORDERS']), 'OFFERS')).toBe(false);
    expect(can(presenter(['SHOWCASE']), 'LIVE')).toBe(true);
    expect(can(presenter(['SHOWCASE']), 'OFFERS')).toBe(false);
    expect(can(presenter(['SHOWCASE', 'ORDERS']), 'ORDERS')).toBe(false); // un presentador no atiende pedidos
  });

  it('only the owner names admins; presenters need the team permission', () => {
    expect(grantError(owner, StoreRole.ADMIN, ['ORDERS', 'MONEY'])).toBeNull();
    expect(grantError(admin(['TEAM_LIVE', 'LIVE', 'MONEY']), StoreRole.ADMIN, ['ORDERS'])).toMatch('Solo la dueña');
    expect(grantError(admin(['ORDERS']), StoreRole.PRESENTER, ['SHOWCASE'])).toMatch('configurar a quien hace el LIVE');
    expect(grantError(admin(['TEAM_LIVE', 'LIVE']), StoreRole.PRESENTER, ['SHOWCASE', 'OFFERS'], 30, 15)).toBeNull();
  });

  it('nobody grants what they do not have, nor a higher cap', () => {
    expect(grantError(admin(['TEAM_LIVE']), StoreRole.PRESENTER, ['OFFERS'])).toMatch('No puedes dar un permiso que no tienes');
    expect(grantError({ ...admin(['TEAM_LIVE', 'LIVE']), maxOfferPercent: 20 }, StoreRole.PRESENTER, ['OFFERS'], 30)).toMatch('Tu tope de descuento es 20 %');
    expect(grantError(owner, StoreRole.PRESENTER, ['MONEY'])).toMatch('no existe para este rol');
    expect(grantError(owner, StoreRole.ADMIN, ['SHOWCASE'])).toMatch('no existe para este rol');
  });
});
