import Redis from 'ioredis';

// Respuestas públicas que se piden a cada rato. Sin REDIS_URL o con Redis caído se va directo a la base: más lento, nunca roto.
type Store = Pick<Redis, 'get' | 'set' | 'del'>;

export function makeCache(redis: Store | null) {
  const loading = new Map<string, Promise<unknown>>();
  return {
    /** Lo guardado bajo [key] o, si no hay, lo que traiga [load], guardado [seconds] segundos. Solo para datos iguales para todos. */
    async get<T>(key: string, seconds: number, load: () => Promise<T>): Promise<T> {
      const hit = await redis?.get('c:' + key).catch(() => null);
      if (hit) return JSON.parse(hit) as T;
      // Al vencer, muchas peticiones llegan juntas: una sola va a la base y las demás esperan la suya.
      let pending = loading.get(key) as Promise<T> | undefined;
      if (!pending) {
        pending = load().then((value) => {
          // Sin await: guardar no debe demorar la respuesta.
          void redis?.set('c:' + key, JSON.stringify(value), 'EX', seconds).catch(() => {});
          return value;
        }).finally(() => loading.delete(key));
        loading.set(key, pending);
      }
      return pending;
    },
    async drop(key: string) {
      await redis?.del('c:' + key).catch(() => {});
    },
  };
}

let shared: ReturnType<typeof makeCache> | undefined;
/** Se conecta al primer uso, cuando las variables de entorno ya están cargadas. */
export function cache() {
  if (shared) return shared;
  const url = process.env.REDIS_URL;
  // family 0: la red privada de Railway puede ser solo IPv6.
  const redis = url ? new Redis(url, { family: 0, maxRetriesPerRequest: 1, enableOfflineQueue: false, commandTimeout: 300 }) : null;
  redis?.on('error', () => {}); // ya lo avisa el portero del LIVE; aquí se sigue con la base
  return (shared = makeCache(redis));
}
