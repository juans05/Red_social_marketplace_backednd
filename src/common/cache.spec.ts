import { makeCache } from './cache';

describe('cache', () => {
  it('loads once, serves the stored copy and loads again after drop', async () => {
    const data = new Map<string, string>();
    const c = makeCache({ get: async (k: string) => data.get(k) ?? null, set: async (k: string, v: string) => void data.set(k, v), del: async (k: string) => void data.delete(k) } as never);
    let loads = 0;
    const load = async () => ({ n: ++loads });
    expect(await c.get('k', 30, load)).toEqual({ n: 1 });
    expect(await c.get('k', 30, load)).toEqual({ n: 1 });
    await c.drop('k');
    expect(await c.get('k', 30, load)).toEqual({ n: 2 });
  });

  it('keeps answering from the database when Redis is down or absent', async () => {
    const down = async () => { throw new Error('down'); };
    expect(await makeCache({ get: down, set: down, del: down } as never).get('k', 30, async () => 1)).toBe(1);
    expect(await makeCache(null).get('k', 30, async () => 2)).toBe(2);
  });
});
