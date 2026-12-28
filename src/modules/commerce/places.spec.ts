import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AddressDto } from './dto';
import { nearest, places, shippingAddress } from './places';

const ag = (id: number, ubigeo: string, lat: number, lon: number) => ({ id, name: `A${id}`, address: 'x', ubigeo, lat, lon });

describe('ubigeo y Shalom', () => {
  const realFetch = global.fetch;
  beforeAll(() => (global.fetch = jest.fn().mockRejectedValue(new Error('sin red'))));
  afterAll(() => (global.fetch = realFetch));

  it('arma departamento → provincia → distrito', async () => {
    expect((await places()).Lima.Lima).toContainEqual(['150122', 'Miraflores']);
  });

  it('pone primero la agencia del distrito y luego por distancia', () => {
    const list = [ag(1, '150101', -12.0464, -77.0428), ag(2, '040101', -16.39, -71.53), ag(3, '150122', -12.2, -77.0)];
    expect(nearest(list, '150122').map((a) => a.id)).toEqual([3, 1, 2]);
  });

  it('guarda los nombres del código y la agencia (con la copia si Shalom no responde)', async () => {
    const a = { name: 'Ana', phone: '987654321', line: 'Jr. Lima 123', district: 'inventado' };
    const saved = await shippingAddress('SHIPPING', { ...a, ubigeo: '010101', agencyId: 3 });
    expect(saved).toMatchObject({ district: 'Chachapoyas', city: 'Chachapoyas, Amazonas', courier: 'Shalom', agencyId: 3 });
    await expect(shippingAddress('SHIPPING', { ...a, ubigeo: '010101' })).rejects.toThrow('agencia');
    await expect(shippingAddress('DELIVERY', { ...a, ubigeo: '999999' })).rejects.toThrow('distrito');
    expect(await shippingAddress('DELIVERY', a)).toEqual(a);
  });
});

it('con ubigeo nulo, distrito y ciudad se siguen validando', async () => {
  const dto = plainToInstance(AddressDto, { name: 'Ana', phone: '987654321', line: 'Jr. Lima 123', ubigeo: null, district: { x: 1 } });
  expect((await validate(dto)).map((e) => e.property).sort()).toEqual(['city', 'district']);
});
