import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createSign } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { pushText } from './push-text';

type ServiceAccount = { project_id: string; client_email: string; private_key: string };
type Row = { id: string; userId: string; type: string; payload: Record<string, unknown>; createdAt: Date };

const STALE_MS = 15 * 60_000; // un aviso que quedó sin enviar más de 15 min (servidor caído) ya no se manda por push
const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64url');

// Cada aviso que se guarda en `notifications` sale también como push (Firebase Cloud Messaging).
// Se toma de la tabla y no de cada lugar que crea avisos: así sale solo lo que de verdad se guardó
// (si la transacción falla no hay push) y ningún aviso nuevo se olvida de mandarlo.
// ponytail: 200 avisos cada 3 s (~4000/min). Un LIVE con 1000 seguidores tarda ~15 s en avisar a todos.
@Injectable()
export class PushService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(PushService.name);
  private readonly sa?: ServiceAccount;
  private access?: { token: string; until: number };
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(private readonly prisma: PrismaService, config: ConfigService) {
    const raw = config.get<string>('FIREBASE_SERVICE_ACCOUNT')?.trim(); // el JSON de la cuenta de servicio, tal cual o en base64
    if (!raw) return;
    // Una variable mal pegada (p. ej. solo la primera línea del JSON) apaga el push, no todo el servidor.
    try {
      const sa = JSON.parse(raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString()) as ServiceAccount;
      if (!sa.project_id || !sa.client_email || !sa.private_key) {
        this.log.error('FIREBASE_SERVICE_ACCOUNT inválida: le faltan project_id, client_email o private_key. No se mandan notificaciones push');
      } else this.sa = sa;
    } catch {
      // Sin el mensaje de JSON.parse: puede citar un trozo del texto, que aquí es una llave privada.
      this.log.error('FIREBASE_SERVICE_ACCOUNT inválida (JSON mal formado o cortado). No se mandan notificaciones push');
    }
  }

  onModuleInit() {
    if (!this.sa) return this.log.warn('Sin FIREBASE_SERVICE_ACCOUNT: no se mandan notificaciones push');
    this.timer = setInterval(() => void this.tick(), 3000);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  register(userId: string, token: string) {
    // El mismo teléfono puede cambiar de cuenta: el token pasa a quien inició sesión ahora.
    return this.prisma.pushToken.upsert({ where: { token }, create: { userId, token }, update: { userId } }).then(() => ({ ok: true }));
  }

  unregister(userId: string, token: string) {
    return this.prisma.pushToken.deleteMany({ where: { userId, token } }).then(() => ({ ok: true }));
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      // SKIP LOCKED: con varias copias del backend, cada aviso lo toma una sola.
      const rows = await this.prisma.$queryRaw<Row[]>`
        UPDATE "notifications" SET "pushedAt" = now() AT TIME ZONE 'UTC'
        WHERE "id" IN (SELECT "id" FROM "notifications" WHERE "pushedAt" IS NULL ORDER BY "createdAt" LIMIT 200 FOR UPDATE SKIP LOCKED)
        RETURNING "id", "userId", "type"::text AS "type", "payload", "createdAt"`;
      const fresh = rows.filter((r) => Date.now() - r.createdAt.getTime() < STALE_MS);
      if (!fresh.length) return;
      const tokens = await this.prisma.pushToken.findMany({ where: { userId: { in: [...new Set(fresh.map((r) => r.userId))] } }, select: { userId: true, token: true } });
      await Promise.all(fresh.flatMap((r) => tokens.filter((t) => t.userId === r.userId).map((t) => this.send(t.token, r))));
    } catch (e) {
      this.log.warn(`Push: ${(e as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  /** Push directo, sin guardar en `notifications`: los mensajes del chat no van a la pantalla de Avisos. `tag` junta los de una misma conversación. */
  async toUser(userId: string, title: string, body: string, data: Record<string, string>, tag?: string) {
    if (!this.sa) return;
    const tokens = await this.prisma.pushToken.findMany({ where: { userId }, select: { token: true } });
    await Promise.all(tokens.map((t) => this.deliver(t.token, title, body, data, tag)));
  }

  private send(token: string, n: Row) {
    const { title, body } = pushText(n.type, n.payload ?? {});
    // data va como texto: con ella la app abre el lugar del aviso al tocarlo.
    const data: Record<string, string> = { type: n.type, notificationId: n.id };
    for (const k of ['liveId', 'videoId', 'commentId', 'orderId', 'communityId', 'slug', 'kind', 'to', 'username', 'productId', 'decision', 'status']) if (n.payload?.[k] != null) data[k] = String(n.payload[k]);
    return this.deliver(token, title, body, data);
  }

  private async deliver(token: string, title: string, body: string, data: Record<string, string>, tag?: string) {
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${this.sa!.project_id}/messages:send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await this.accessToken()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ message: { token, notification: { title, body }, data, android: { priority: 'high', ...(tag && { notification: { tag } }) } } }),
    });
    if (res.ok) return;
    const err = await res.text();
    // El teléfono desinstaló la app o el token venció: se borra para no insistir.
    if (res.status === 404 || err.includes('UNREGISTERED') || err.includes('registration token is not a valid')) {
      await this.prisma.pushToken.deleteMany({ where: { token } });
    } else {
      this.log.warn(`FCM ${res.status}: ${err.slice(0, 200)}`);
    }
  }

  // OAuth de Google con la cuenta de servicio (JWT firmado con su llave privada), sin SDK. Dura 1 h.
  private async accessToken() {
    if (this.access && this.access.until > Date.now() + 60_000) return this.access.token;
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64(
      JSON.stringify({ iss: this.sa!.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }),
    )}`;
    const jwt = `${unsigned}.${b64(createSign('RSA-SHA256').update(unsigned).sign(this.sa!.private_key))}`;
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }),
    });
    if (!res.ok) throw new Error(`Google OAuth ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const j = (await res.json()) as { access_token: string; expires_in: number };
    this.access = { token: j.access_token, until: Date.now() + j.expires_in * 1000 };
    return j.access_token;
  }
}
