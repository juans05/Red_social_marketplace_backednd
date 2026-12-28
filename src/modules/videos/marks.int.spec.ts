import { PrismaClient, VideoStatus } from '@prisma/client';
import { FeedService } from './feed.service';
import { MarkKind, MarksService, MarkTarget } from './marks';

const run = process.env.TEST_DATABASE_URL ? describe : describe.skip;

run('marcas', () => {
  const prisma = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
  const marks = new MarksService(prisma as never, new FeedService(prisma as never));
  afterAll(() => prisma.$disconnect());

  it('me gusta y no me gusta se excluyen y el contador cuadra', async () => {
    const tag = Date.now().toString(36);
    const u = await prisma.user.create({ data: { email: `${tag}@t.invalid`, passwordHash: 'x', username: `m_${tag}`, displayName: 'M' } });
    const v = await prisma.video.create({ data: { ownerId: u.id, status: VideoStatus.READY } });
    const count = async () => (await prisma.video.findUniqueOrThrow({ where: { id: v.id } })).likeCount;
    const set = (k: MarkKind, on = true) => marks.set(u.id, MarkTarget.video, v.id, k, on);

    expect(await set(MarkKind.like)).toMatchObject({ liked: true, disliked: false });
    expect(await set(MarkKind.dislike)).toMatchObject({ liked: false, disliked: true });
    expect(await count()).toBe(0);
    expect(await set(MarkKind.like)).toMatchObject({ liked: true, disliked: false });
    expect(await set(MarkKind.save)).toMatchObject({ liked: true, saved: true });
    expect(await set(MarkKind.save, false)).toMatchObject({ saved: false });
    expect(await count()).toBe(1);
  });

  it('un LIVE al aire se puede marcar; uno terminado no', async () => {
    const tag = 'l' + Date.now().toString(36);
    const u = await prisma.user.create({ data: { email: `${tag}@t.invalid`, passwordHash: 'x', username: `l_${tag}`, displayName: 'L' } });
    const l = await prisma.liveSession.create({ data: { hostId: u.id, mode: 'SOCIAL', title: 't', status: 'LIVE', provider: 'livekit' } });
    expect(await marks.set(u.id, MarkTarget.live, l.id, MarkKind.like, true)).toMatchObject({ liked: true, likes: 1 });
    await prisma.liveSession.update({ where: { id: l.id }, data: { status: 'ENDED' } });
    await expect(marks.set(u.id, MarkTarget.live, l.id, MarkKind.dislike, true)).rejects.toThrow('no está al aire');
  });

  it('las respuestas cuelgan del comentario principal y se borran con él', async () => {
    const tag = 'r' + Date.now().toString(36);
    const mk = (n: string) => prisma.user.create({ data: { email: `${n}${tag}@t.invalid`, passwordHash: 'x', username: `${n}_${tag}`, displayName: n } });
    const [a, b] = [await mk('a'), await mk('b')];
    const v = await prisma.video.create({ data: { ownerId: a.id, status: VideoStatus.READY } });
    const feed = new FeedService(prisma as never);
    const root = await feed.comment(a.id, v.id, 'hola');
    const one = await feed.comment(b.id, v.id, 'buenas', root.id);
    const two = await feed.comment(a.id, v.id, 'qué tal', one.id); // respuesta a una respuesta
    expect(two).toMatchObject({ parentId: root.id, replyTo: `b_${tag}` });
    const list = await feed.comments(a.id, v.id);
    expect(list.items).toHaveLength(1);
    expect(list.items[0].replies.map((r) => r.id)).toEqual([one.id, two.id]);
    // Desde un aviso: el hilo del comentario señalado sale primero, también si hay otro más nuevo.
    await feed.comment(b.id, v.id, 'otro');
    const focused = await feed.comments(a.id, v.id, undefined, two.id);
    expect(focused.items[0].id).toBe(root.id);
    expect(focused.items).toHaveLength(2);
    expect(await prisma.notification.count({ where: { userId: b.id } })).toBe(1);
    await feed.removeComment(a.id, root.id);
    expect((await prisma.video.findUniqueOrThrow({ where: { id: v.id } })).commentCount).toBe(1); // queda el otro
  });
});

(process.env.TEST_DATABASE_URL ? describe : describe.skip)('Guardados y Para ti', () => {
  const prisma = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL ?? 'postgresql://x@localhost/x' } } });
  afterAll(() => prisma.$disconnect());

  it('lista lo guardado y pagina Para ti sin repetir', async () => {
    const tag = 'g' + Date.now().toString(36);
    const mk = (n: string) => prisma.user.create({ data: { email: `${n}${tag}@t.invalid`, passwordHash: 'x', username: `${n}_${tag}`, displayName: n } });
    const [author, me] = [await mk('autor'), await mk('yo')];
    for (let i = 0; i < 15; i++) await prisma.video.create({ data: { ownerId: author.id, status: VideoStatus.READY, reviewedAt: new Date(), createdAt: new Date(Date.now() - (i + 1) * 3_600_000) } });
    const feed = new FeedService(prisma as never);
    const marks = new MarksService(prisma as never, feed);

    const one = await feed.feed(me.id, 'for_you');
    const two = await feed.feed(me.id, 'for_you', one.nextCursor!);
    const ids = [...one.items, ...two.items].map((v) => v.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(one.items).toHaveLength(12);

    await marks.set(me.id, MarkTarget.video, ids[3], MarkKind.save, true);
    await marks.set(me.id, MarkTarget.video, ids[1], MarkKind.dislike, true);
    expect((await marks.saved(me.id)).videos.map((v) => v.id)).toEqual([ids[3]]);
    // Lo marcado «No me gusta» deja de salir al volver a entrar; con un me gusta, se quita la marca.
    const after = await feed.feed(me.id, 'for_you');
    expect(after.items.map((v) => v.id)).not.toContain(ids[1]);
    await feed.like(me.id, ids[1], true);
    expect((await marks.get(me.id, MarkTarget.video, ids[1])).disliked).toBe(false);
  });
});
