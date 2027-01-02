import { JwtService } from '@nestjs/jwt';
import { AUDIENCE_EVERY_MS, LiveService } from '../modules/live/live.service';
import { presentVideo } from '../modules/videos/feed.service';
import { makeCache } from './cache';
import { UserThrottlerGuard } from './user-throttler.guard';

describe('carga', () => {
  it('many joins send one audience notice', () => {
    jest.useFakeTimers();
    const updateMany = jest.fn(async () => ({}));
    const live = new LiveService({ liveSession: { updateMany } } as never, {} as never, {} as never, {} as never);
    const emit = jest.spyOn(live, 'emit').mockImplementation(() => {});
    for (let i = 0; i < 500; i++) live.updatePeak('l1');
    jest.advanceTimersByTime(AUDIENCE_EVERY_MS);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledTimes(1);
    live.updatePeak('l1');
    jest.advanceTimersByTime(AUDIENCE_EVERY_MS);
    expect(emit).toHaveBeenCalledTimes(2);
    jest.useRealTimers();
  });

  it('featured opinion skips banned and blocked authors and leaks nothing about them', () => {
    const c = (id: string, status: string, blocking: unknown[] = []) => ({ id, body: id, user: { username: id, status, blockedBy: [], blocking } });
    const video = { owner: { id: 'o' }, hideLikes: false, hideShares: false, likeCount: 0, shareCount: 0 };
    const out = presentVideo({ ...video, comments: [c('a', 'BANNED'), c('b', 'ACTIVE', [{}]), c('c', 'ACTIVE')] });
    expect(out.featured).toEqual({ id: 'c', body: 'c', user: { username: 'c' } });
    expect(presentVideo({ ...video, commentsOff: true, comments: [c('c', 'ACTIVE')] }).featured).toBeNull();
  });

  it('concurrent misses load from the database once', async () => {
    const c = makeCache(null);
    const load = jest.fn(async () => 1);
    expect(await Promise.all([c.get('k', 5, load), c.get('k', 5, load)])).toEqual([1, 1]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('limits by account only with a valid token, and always by IP on /auth', async () => {
    process.env.JWT_ACCESS_SECRET = 'secreto-de-prueba';
    const guard = new UserThrottlerGuard([] as never, {} as never, {} as never);
    const track = (token: string, path: string) => (guard as any).getTracker({ ip: '1.1.1.1', path, headers: { authorization: 'Bearer ' + token } });
    const good = new JwtService().sign({ sub: 'ana' }, { secret: 'secreto-de-prueba' });
    const fake = new JwtService().sign({ sub: 'ana' }, { secret: 'otro' });
    expect(await track(good, '/api/v1/feed')).toBe('u:ana');
    expect(await track(fake, '/api/v1/feed')).toBe('1.1.1.1');
    expect(await track(good, '/api/v1/Auth/login')).toBe('1.1.1.1');
  });
});
