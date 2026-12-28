import { JwtService } from '@nestjs/jwt';
import { LiveStatus } from '@prisma/client';
import { ABANDON_MS, LiveService } from './live.service';

const config = (env: Record<string, string>) => ({ get: (k: string) => env[k] });
const LK = { LIVEKIT_URL: 'wss://x.livekit.cloud', LIVEKIT_API_KEY: 'APIkey', LIVEKIT_API_SECRET: 'secret-secret-secret-secret-1234' };

describe('LiveService.token', () => {
  const prisma = { liveSession: { findUnique: async () => ({ hostId: 'host', status: LiveStatus.LIVE }) } };

  it('answers 503 when LiveKit is not configured', async () => {
    const svc = new LiveService(prisma as any, config({}) as any, {} as any, {} as any);
    await expect(svc.token(null, 'l1')).rejects.toMatchObject({ status: 503 });
  });

  it('only the host may publish; viewers (even anonymous) subscribe to the room', async () => {
    const svc = new LiveService(prisma as any, config(LK) as any, {} as any, {} as any);
    const jwt = new JwtService();
    const host = await svc.token({ id: 'host', username: 'ana' } as any, 'l1');
    const anon = await svc.token(null, 'l1');
    const h = jwt.verify(host.token, { secret: LK.LIVEKIT_API_SECRET });
    const a = jwt.verify(anon.token, { secret: LK.LIVEKIT_API_SECRET });
    expect(h).toMatchObject({ iss: 'APIkey', sub: 'host', video: { room: 'l1', roomJoin: true, canPublish: true } });
    expect(a.video.canPublish).toBe(false);
    expect(a.sub).toMatch(/^anon-/);
  });
});

describe('LiveService.resolveGame', () => {
  it('resolves once and gives coupons only to correct answers', async () => {
    let resolved = false;
    const coupons: any[] = [];
    const tx = {
      liveGame: {
        updateMany: async () => (resolved ? { count: 0 } : ((resolved = true), { count: 1 })),
        findUniqueOrThrow: async () => ({ liveSessionId: 'l1', correctIndex: 2, prizePercent: 15, liveSession: { storeId: 's1', status: LiveStatus.LIVE } }),
      },
      liveGameAnswer: { findMany: async (a: any) => [{ userId: 'u1', choice: 2 }, { userId: 'u2', choice: 0 }].filter((x) => x.choice === a.where.choice) },
      coupon: { createMany: async ({ data }: any) => coupons.push(...data) },
    };
    const svc = new LiveService({ $transaction: (fn: any) => fn(tx) } as any, config({}) as any, {} as any, {} as any);
    const emitted: any[] = [];
    svc.emit = (_id, ev, data) => emitted.push([ev, data]);
    await Promise.all([svc.resolveGame('g1'), svc.resolveGame('g1')]);
    expect(coupons).toEqual([expect.objectContaining({ userId: 'u1', storeId: 's1', percent: 15, gameId: 'g1' })]);
    expect(emitted).toEqual([['game_result', expect.objectContaining({ correctIndex: 2, winners: 1 })]]);
  });
});

describe('LiveService: LIVE de amigos', () => {
  it('FRIENDS: only mutual follows can watch', async () => {
    const follows = [['amiga', 'host'], ['host', 'amiga'], ['fan', 'host']];
    const prisma = {
      liveSession: { findUnique: async () => ({ hostId: 'host', visibility: 'FRIENDS' }) },
      follow: { count: async (a: any) => follows.filter(([f, d]) => a.where.OR.some((o: any) => o.followerId === f && o.followedId === d)).length },
    };
    const svc = new LiveService(prisma as any, config({}) as any, {} as any, {} as any);
    expect(await svc.canWatch('amiga', 'l1')).toBe(true);
    expect(await svc.canWatch('fan', 'l1')).toBe(false); // solo sigue, no es amiga
    expect(await svc.canWatch(null, 'l1')).toBe(false);
  });
});

describe('LiveService: LIVE de súper amigos', () => {
  const prisma = {
    liveSession: { findUnique: async () => ({ hostId: 'host', status: LiveStatus.LIVE, visibility: 'CLOSE_FRIENDS' }) },
    closeFriend: { findUnique: async (a: any) => (a.where.ownerId_friendId.friendId === 'amiga' ? { ownerId: 'host' } : null) },
  };
  const svc = new LiveService(prisma as any, config(LK) as any, {} as any, {} as any);

  it('only the host and their list can watch; others and anonymous get 404', async () => {
    expect(await svc.canWatch('host', 'l1')).toBe(true);
    expect(await svc.canWatch('amiga', 'l1')).toBe(true);
    expect(await svc.canWatch('otro', 'l1')).toBe(false);
    expect(await svc.canWatch(null, 'l1')).toBe(false);
    await expect(svc.token(null, 'l1')).rejects.toMatchObject({ status: 404 });
    await expect(svc.token({ id: 'otro', username: 'x' } as any, 'l1')).rejects.toMatchObject({ status: 404 });
    const t = await svc.token({ id: 'amiga', username: 'y' } as any, 'l1');
    const claims = new JwtService().verify(t.token, { secret: LK.LIVEKIT_API_SECRET });
    expect(t.canPublish).toBe(false);
    expect(claims.exp - claims.iat).toBe(300); // token corto: sacarla de la lista le corta el acceso
  });

  it('a commerce LIVE cannot be limited to close friends', async () => {
    const p = {
      liveSession: { findFirst: async () => null },
      store: {
        findUniqueOrThrow: async () => ({ id: 's1', status: 'ACTIVE', verificationStatus: 'APPROVED' }),
        findFirst: async () => ({ id: 's1' }),
      },
      moderationAction: { findFirst: async () => null },
      creditLedger: { aggregate: async () => ({ _sum: { secondsDelta: 3600 } }) },
    };
    const access = { access: async () => ({ storeId: 's1', ownerId: 'host' }), require: async () => ({}) };
    const s = new LiveService(p as any, config({}) as any, {} as any, access as any);
    await expect(s.create({ id: 'host', emailVerifiedAt: new Date(), createdAt: new Date() } as any, { title: 'Feria', mode: 'COMMERCE', visibility: 'CLOSE_FRIENDS' } as any))
      .rejects.toMatchObject({ status: 400 });
  });
});

describe('LiveService: requisitos para transmitir', () => {
  const live = (strike: Date | null, store: boolean) =>
    new LiveService({
      moderationAction: { findFirst: async () => strike && { createdAt: strike } },
      store: { findFirst: async () => (store ? { id: 's1' } : null) },
      liveSession: { findFirst: async () => null },
    } as any, config({}) as any, {} as any, {} as any);
  const dto = { title: 'Hola', mode: 'SOCIAL' } as any;
  const user = (daysOld: number) => ({ id: 'u', emailVerifiedAt: new Date(), createdAt: new Date(Date.now() - daysOld * 86_400_000) }) as any;

  it('a brand-new account cannot go live unless its store is verified', async () => {
    await expect(live(null, false).create(user(1), dto)).rejects.toMatchObject({ response: { code: 'LIVE_ACCOUNT_TOO_NEW' } });
    await expect(live(null, true).create(user(1), dto)).rejects.not.toMatchObject({ response: { code: 'LIVE_ACCOUNT_TOO_NEW' } });
  });

  it('a recent strike blocks going live, even for old accounts', async () => {
    await expect(live(new Date(), true).create(user(400), dto)).rejects.toMatchObject({ response: { code: 'LIVE_STRIKE' } });
  });
});

describe('LiveService.enforceAudience', () => {
  it('removes from the room anyone who is no longer on the host list', async () => {
    const prisma = {
      liveSession: { findMany: async () => [{ id: 'l1', hostId: 'host', visibility: 'CLOSE_FRIENDS' }] },
      closeFriend: { findMany: async () => [{ friendId: 'amiga' }] },
    };
    const svc = new LiveService(prisma as any, config({}) as any, {} as any, {} as any);
    const kicked: (string | null)[] = [];
    const sock = (id: string | null) => ({ data: { user: id && { id } }, emit: () => undefined, leave: () => kicked.push(id) });
    svc.server = { in: () => ({ fetchSockets: async () => [sock('host'), sock('amiga'), sock('examigo'), sock(null)] }) } as any;
    await svc.enforceAudience();
    expect(kicked).toEqual(['examigo', null]);
  });
});

describe('LiveService.endAbandoned', () => {
  it('ends a LIVE whose room has had no video for ABANDON_MS, keeps the one still publishing', async () => {
    const prisma = { liveSession: { findMany: async () => [{ id: 'l1', hostId: 'a' }, { id: 'l2', hostId: 'b' }] } };
    const svc = new LiveService(prisma as any, config(LK) as any, {} as any, {} as any);
    const ended: string[] = [];
    svc.end = (async (_h: string, id: string) => ended.push(id)) as any;
    const f = jest.spyOn(global, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ rooms: [{ name: 'l1', num_publishers: 1 }] })));
    await svc.endAbandoned(0);
    await svc.endAbandoned(ABANDON_MS - 1);
    expect(ended).toEqual([]);
    await svc.endAbandoned(ABANDON_MS);
    expect(ended).toEqual(['l2']);
    f.mockRestore();
  });
});

describe('LiveService: yapa', () => {
  const make = (settings: any, count = 21) => {
    const saved: any[] = [];
    const prisma = {
      liveSession: {
        findUnique: async () => ({ settings }),
        findFirst: async () => ({ id: 'l1', settings, status: LiveStatus.LIVE }),
        update: async (a: any) => saved.push(a.data.settings),
      },
      hold: { count: async (a: any) => (a.where.liveSessionId === 'l1' && a.where.status.not === 'CANCELLED' ? count : -1) },
    };
    const svc = new LiveService(prisma as any, config({}) as any, {} as any, {} as any);
    const emitted: any[] = [];
    svc.emit = (_id, ev, data) => emitted.push([ev, data]);
    return { svc, emitted, saved };
  };

  it('avisa a la sala cuántos pedidos van, solo si hay meta', async () => {
    const on = make({ yapaGoal: 30, yapaPrize: 'scrunchie' });
    await on.svc.yapaTick('l1');
    expect(on.emitted).toEqual([['yapa', { count: 21 }]]);
    const off = make({ yapaGoal: 0 });
    await off.svc.yapaTick('l1');
    expect(off.emitted).toEqual([]);
  });

  it('con meta exige el premio; al guardarla manda las opciones y el conteo actual', async () => {
    const a = make({});
    await expect(a.svc.updateSettings('host', 'l1', { yapaGoal: 30, yapaPrize: '' })).rejects.toMatchObject({ status: 400 });
    const b = make({ yapaGoal: 30, yapaPrize: 'scrunchie' });
    await b.svc.updateSettings('host', 'l1', { yapaGoal: 30, yapaPrize: 'scrunchie' });
    expect(b.saved[0]).toMatchObject({ yapaGoal: 30, yapaPrize: 'scrunchie' });
    expect(b.emitted.map(([ev]) => ev)).toEqual(['settings', 'yapa']);
  });
});

describe('LiveService: LIVE de alguien del equipo', () => {
  it('no deja empezar si le quitaron el permiso, y corta el LIVE en curso', async () => {
    const live = { id: 'l1', hostId: 'pres', status: LiveStatus.CREATED, mode: 'COMMERCE', storeId: 's1' };
    const p: any = { liveSession: { findFirst: async () => live, findMany: async () => [live] }, $transaction: jest.fn() };
    const access = {
      require: async () => { throw Object.assign(new Error('sin permiso'), { status: 403 }); },
      access: async () => null, // ya no está en el equipo
    };
    const s = new LiveService(p, config({}) as any, {} as any, access as any);
    await expect(s.start('pres', 'l1')).rejects.toMatchObject({ status: 403 });
    expect(p.$transaction).not.toHaveBeenCalled(); // no se reservan minutos de la dueña
    const end = jest.spyOn(s, 'end').mockResolvedValue({} as any);
    await (s as any).endRevokedTeamLives();
    expect(end).toHaveBeenCalledWith('pres', 'l1', expect.stringContaining('permiso'));
  });
});

describe('LiveService: falta de la tienda', () => {
  it('nadie del equipo hace LIVE de venta mientras la dueña tenga una falta', async () => {
    const p: any = {
      moderationAction: { findFirst: async ({ where }: any) => (where.targetUserId === 'duena' ? { createdAt: new Date() } : null) },
      store: { findFirst: async () => null },
      liveSession: { findFirst: async () => null },
    };
    const access = { access: async () => ({ storeId: 's1', ownerId: 'duena' }), require: async () => ({}) };
    const s = new LiveService(p, config({}) as any, {} as any, access as any);
    const user = { id: 'pres', emailVerifiedAt: new Date(), createdAt: new Date(0) } as any;
    await expect(s.create(user, { title: 'Feria', mode: 'COMMERCE', storeId: 's1' } as any)).rejects.toMatchObject({ response: { code: 'STORE_LIVE_STRIKE' } });
  });
});

describe('LiveService: falta que llega con el LIVE ya creado', () => {
  it('no deja empezar y corta los LIVE de la tienda en curso', async () => {
    const live = { id: 'l2', hostId: 'pres', status: LiveStatus.CREATED, mode: 'COMMERCE', storeId: 's1' };
    const p: any = {
      liveSession: { findFirst: async () => live, findMany: async () => [live] },
      moderationAction: { findFirst: async ({ where }: any) => (where.targetUserId === 'duena' ? { createdAt: new Date() } : null) },
      $transaction: jest.fn(),
    };
    const a = { storeId: 's1', ownerId: 'duena', status: 'ACTIVE', role: 'PRESENTER', perms: [] };
    const s = new LiveService(p, config({}) as any, {} as any, { require: async () => a, access: async () => a } as any);
    await expect(s.start('pres', 'l2')).rejects.toMatchObject({ response: { code: 'STORE_LIVE_STRIKE' } });
    expect(p.$transaction).not.toHaveBeenCalled();
    const end = jest.spyOn(s, 'end').mockResolvedValue({} as any);
    await (s as any).endRevokedTeamLives();
    expect(end).toHaveBeenCalledWith('pres', 'l2', expect.stringContaining('sanción'));
  });
});

describe('empezar un LIVE responde rápido', () => {
  it('no espera los avisos a seguidores ni arma el detalle', async () => {
    const p = {
      liveSession: { findFirst: jest.fn().mockResolvedValue({ id: 'l1', status: 'CREATED', mode: 'SOCIAL', visibility: 'PUBLIC', title: 'x' }) },
      moderationAction: { findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn(),
      follow: { findMany: jest.fn(() => new Promise(() => {})) }, // avisos que tardan para siempre
    };
    const s = new LiveService(p as any, { get: () => undefined } as any, {} as any, {} as any);
    await expect(s.start('h', 'l1')).resolves.toEqual({ id: 'l1', status: 'LIVE' });
    expect(p.follow.findMany).toHaveBeenCalled(); // los avisos igual salen
  });
});

describe('LiveService.obs', () => {
  const prisma = { liveSession: { findFirst: async ({ where }: any) => (where.hostId === 'host' ? { id: 'l1', status: LiveStatus.CREATED } : null) } };
  const svc = () => new LiveService(prisma as any, config(LK) as any, {} as any, {} as any);

  it('creates an ingress for the host once and reuses it', async () => {
    const calls: { method: string; body: any }[] = [];
    let items: unknown[] = [];
    const spy = jest.spyOn(global, 'fetch').mockImplementation((async (url: string, init: any) => {
      const method = url.split('/').pop()!;
      calls.push({ method, body: JSON.parse(init.body) });
      const info = { url: 'rtmp://x/live', stream_key: 'k' };
      if (method === 'CreateIngress') items = [info];
      return { ok: true, json: async () => (method === 'ListIngress' ? { items } : info) };
    }) as any);
    await expect(svc().obs('host', 'l1')).resolves.toEqual({ server: 'rtmp://x/live', key: 'k' });
    await svc().obs('host', 'l1');
    expect(calls.filter((c) => c.method === 'CreateIngress')).toHaveLength(1);
    expect(calls.find((c) => c.method === 'CreateIngress')!.body).toMatchObject({ room_name: 'l1', participant_identity: 'obs-l1' });
    spy.mockRestore();
  });

  it('nobody else can get the stream key', async () => {
    await expect(svc().obs('other', 'l1')).rejects.toMatchObject({ status: 404 });
  });
});
