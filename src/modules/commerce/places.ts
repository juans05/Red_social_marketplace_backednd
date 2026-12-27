// Departamento, provincia y distrito (INEI 2025) y las agencias de Shalom (el listado público de su web).
import { BadRequestException } from '@nestjs/common';
import { cache } from '../../common/cache';
import ubigeo = require('./ubigeo.json'); // [código, departamento, provincia, distrito, lat, lon]
import snapshot = require('./shalom.json'); // copia del 2026-12-27, por si su web no responde

type District = [string, string, string, string, number, number];
export type Agency = { id: number; name: string; address: string; ubigeo: string; lat: number; lon: number };
type Raw = { ter_id: number; lugar_over: string; direccion: string; ubi_id: number; latitud: string; longitud: string; destino: number; web: number };

const DISTRICTS = new Map((ubigeo as District[]).map((d) => [d[0], d]));
const SHALOM = 'https://shalom.com.pe/data/agencias/';
const HOURS = 6 * 3600;

const toAgencies = (rows: Raw[]): Agency[] =>
  rows.filter((r) => r.destino == 1 && r.web == 1).map((r) => ({ id: r.ter_id, name: r.lugar_over, address: r.direccion, ubigeo: String(r.ubi_id).padStart(6, '0'), lat: Number(r.latitud), lon: Number(r.longitud) }));

async function download(): Promise<Agency[]> {
  try {
    const get = async (file: string) => (await fetch(SHALOM + file, { signal: AbortSignal.timeout(5000) })).json();
    const list = toAgencies(await get((await get('manifest.json')).base.archivo));
    if (list.length) return list;
  } catch {
    // su web caída o cambiada: se sigue con la copia
  }
  return toAgencies(snapshot as Raw[]);
}

export const agencies = () => cache().get('shalom:agencies', HOURS, download);

/** { departamento: { provincia: [[código, distrito]] } } para las tres listas. */
export const places = () => cache().get('ubigeo', 24 * 3600, async () => {
  const tree: Record<string, Record<string, [string, string][]>> = {};
  for (const [code, dep, prov, dist] of ubigeo as District[]) ((tree[dep] ??= {})[prov] ??= []).push([code, dist]);
  return tree;
});

export function district(code: string) {
  const d = DISTRICTS.get(code);
  if (!d) throw new BadRequestException('Elige departamento, provincia y distrito');
  return { ubigeo: d[0], department: d[1], province: d[2], district: d[3], lat: d[4], lon: d[5] };
}

const km = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};

// ponytail: distancia en línea recta desde la capital del distrito; con el GPS del comprador sería más fina.
/** Las agencias más cercanas al distrito; las del mismo distrito van primero. */
export function nearest(list: Agency[], code: string, n = 5) {
  const from = district(code);
  return list
    .map((a) => ({ id: a.id, name: a.name, address: a.address, sameDistrict: a.ubigeo === code, km: Math.round(km(from, a) * 10) / 10 }))
    .sort((a, b) => Number(b.sameDistrict) - Number(a.sameDistrict) || a.km - b.km)
    .slice(0, n);
}

export const nearestAgencies = (code: string) => cache().get(`shalom:near:${district(code).ubigeo}`, HOURS, async () => nearest(await agencies(), code));

type Address = { name: string; phone: string; line: string; reference?: string; district?: string; city?: string; ubigeo?: string; agencyId?: number };

/** Lo que se guarda en el pedido. Los nombres salen del código, no del cliente. Sin código (app anterior) queda como llegó. */
export async function shippingAddress(method: string, { ubigeo: code, agencyId, ...a }: Address) {
  if (!code) return { ...a };
  const { lat, lon, ...place } = district(code);
  // city = "Provincia, Departamento": así las apps anteriores también lo muestran completo.
  const base = { ...a, ...place, city: `${place.province}, ${place.department}` };
  if (method !== 'SHIPPING') return base;
  const agency = (await agencies()).find((x) => x.id === agencyId);
  if (!agency) throw new BadRequestException('Elige la agencia Shalom donde recogerás');
  return { ...base, courier: 'Shalom', agencyId: agency.id, agency: `${agency.name} — ${agency.address}` };
}
