import { Logger } from '@nestjs/common';
import Redis from 'ioredis';

// Portero de «Comenta y es tuyo»: cuando 20 personas escriben «lo quiero» por 3 unidades, Redis responde al instante
// a las 17 que no alcanzan y solo 3 llegan a Postgres. Postgres sigue siendo la verdad del stock: si no coinciden,
// manda Postgres y aquí se corrige. Sin REDIS_URL o con Redis caído, deja pasar todo (más lento, nunca roto).
export type GateResult = 'PASS' | 'SOLD_OUT' | 'ALREADY';

const STOCK_TTL = 20; // s. ponytail: el stock aquí se refresca desde Postgres cada 20 s (compras del catálogo, separados vencidos).
// Lua: atómico en Redis. -1 = no hay stock cargado; 0 = agotado; -2 = ya separó este producto; 1 = pasa.
const TAKE = `
if redis.call('EXISTS', KEYS[2]) == 1 then return -2 end
local s = redis.call('GET', KEYS[1])
if not s then return -1 end
if tonumber(s) <= 0 then return 0 end
redis.call('DECR', KEYS[1])
redis.call('SET', KEYS[2], '1', 'EX', ARGV[1])
return 1`;

type WithTake = Redis & { lqTake(stockKey: string, tookKey: string, ttl: number): Promise<number> };

export class HoldGate {
  private readonly log = new Logger(HoldGate.name);
  private readonly redis: WithTake | null;

  constructor(url: string | undefined, private readonly tookSeconds: number) {
    if (!url) {
      this.redis = null;
      return;
    }
    // family 0: la red privada de Railway puede ser solo IPv6 y ioredis por defecto busca IPv4.
    const r = new Redis(url, { family: 0, maxRetriesPerRequest: 1, enableOfflineQueue: false, lazyConnect: false });
    let warned = false;
    r.on('error', (e) => {
      if (!warned) this.log.warn(`Redis no disponible, se separa directo en Postgres: ${e.message}`);
      warned = true;
    });
    r.on('ready', () => (warned = false));
    r.defineCommand('lqTake', { numberOfKeys: 2, lua: TAKE });
    this.redis = r as WithTake;
  }

  private keys(liveId: string, productId: string, option: string | null, userId?: string) {
    const base = `lq:${liveId}:${productId}:${option ?? ''}`;
    return { stock: `${base}:s`, took: `${base}:u:${userId}` };
  }

  /** Antes de ir a Postgres. [stock] carga lo que hay si Redis aún no lo sabe. */
  /** [seconds]: lo que dura el separado en este LIVE; mientras tanto la misma persona no vuelve a pasar por el mismo producto. */
  async take(liveId: string, productId: string, option: string | null, userId: string, stock: () => Promise<number>, seconds = this.tookSeconds): Promise<GateResult> {
    if (!this.redis) return 'PASS';
    const k = this.keys(liveId, productId, option, userId);
    try {
      let r = await this.redis.lqTake(k.stock, k.took, seconds);
      if (r === -1) {
        await this.redis.set(k.stock, await stock(), 'EX', STOCK_TTL, 'NX');
        r = await this.redis.lqTake(k.stock, k.took, seconds);
      }
      return r === 0 ? 'SOLD_OUT' : r === -2 ? 'ALREADY' : 'PASS';
    } catch {
      return 'PASS';
    }
  }

  /** Postgres no lo separó: se devuelve el cupo. [soldOut]: Postgres dice que ya no queda. */
  async undo(liveId: string, productId: string, option: string | null, userId: string, soldOut = false) {
    if (!this.redis) return;
    const k = this.keys(liveId, productId, option, userId);
    try {
      await this.redis.del(k.took);
      if (soldOut) await this.redis.set(k.stock, 0, 'EX', STOCK_TTL);
      else await this.redis.eval("if redis.call('EXISTS', KEYS[1]) == 1 then return redis.call('INCR', KEYS[1]) end return 0", 1, k.stock); // si ya venció, se recarga solo
    } catch {
      // sin Redis no hay nada que corregir
    }
  }

  close() {
    this.redis?.disconnect();
  }
}
