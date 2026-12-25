import { Prisma } from '@prisma/client';
import { branchCode, deliveryOf, inScope, payMethods, payTo, salePercent } from './branches';

const none = { yapeNumber: null, yapeName: null, plinNumber: null, plinName: null, bankName: null, bankAccount: null, bankHolder: null };
const D = (n: number) => new Prisma.Decimal(n);

describe('Cobro de la sucursal', () => {
  const store = { ...none, yapeNumber: '911111111', yapeName: 'Ana P.', branchPayments: false };
  const branch = { ...none, bankName: 'BCP', bankAccount: '1911234567890', bankHolder: 'Ana P.' };

  it('con un solo cobro manda el de la empresa; con cobro por sucursal, solo el suyo', () => {
    expect(payTo(store, branch).yapeNumber).toBe('911111111');
    expect(payMethods(payTo(store, branch))).toEqual(['YAPE']);
    expect(payTo({ ...store, branchPayments: true }, branch)).toEqual(branch);
    expect(payMethods(payTo({ ...store, branchPayments: true }, branch))).toEqual(['TRANSFER']);
    expect(payMethods(payTo({ ...store, branchPayments: true }, null))).toEqual(['YAPE']); // empresa sin sucursales
  });

  it('la transferencia necesita banco y número de cuenta', () => {
    expect(payMethods({ ...none, bankName: 'BCP' })).toEqual([]);
  });
});

describe('Descuento por días', () => {
  it('vale solo los días elegidos, en hora de Lima; sin días, siempre', () => {
    const sat = { discountPercent: 10, discountDays: [5] };
    expect(salePercent(sat, new Date('2026-12-20T03:00:00Z'))).toBe(10); // sábado 19, 10 p. m. en Lima
    expect(salePercent(sat, new Date('2026-12-20T06:00:00Z'))).toBe(0); // ya es domingo
    expect(salePercent({ discountPercent: 15, discountDays: [] }, new Date())).toBe(15);
    expect(salePercent(null, new Date())).toBe(0);
  });
});

describe('Cupón con código', () => {
  const b = { couponCode: 'VERANO', couponAmount: D(10), couponMin: D(80) };
  it('descuenta desde la compra mínima y nunca más que el total', () => {
    expect(branchCode(b, ' verano ', D(80)).toString()).toBe('10');
    expect(() => branchCode(b, 'VERANO', D(79.9))).toThrow(/S\/ 80/);
    expect(() => branchCode(b, 'OTRO', D(100))).toThrow(/no existe/);
    expect(() => branchCode(null, 'VERANO', D(100))).toThrow(/no existe/);
    expect(branchCode({ ...b, couponMin: null }, 'VERANO', D(6)).toString()).toBe('6');
  });
});

describe('Entrega y alcance', () => {
  it('usa las entregas de la sucursal; si no configuró ninguna, las de la empresa', () => {
    const store = { pickupAddress: 'Jr. Unión 1', deliveryFee: D(10), deliveryArea: 'Lima', shippingFee: null, whatsappNumber: '900000000' };
    const empty = { pickupAddress: null, deliveryFee: null, deliveryArea: null, shippingFee: null, whatsappNumber: null };
    expect(deliveryOf(store, empty)).toEqual(store);
    expect(deliveryOf(store, { ...empty, pickupAddress: 'Av. Larco 2' })).toEqual({ ...empty, pickupAddress: 'Av. Larco 2', whatsappNumber: '900000000' });
  });

  it('sin sucursales marcadas ve todas; con marcadas, solo esas', () => {
    expect(inScope({ branchIds: [] }, 'b1')).toBe(true);
    expect(inScope({ branchIds: ['b1'] }, 'b1')).toBe(true);
    expect(inScope({ branchIds: ['b1'] }, 'b2')).toBe(false);
    expect(inScope({ branchIds: ['b1'] }, null)).toBe(false);
  });
});
