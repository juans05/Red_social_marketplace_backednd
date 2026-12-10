import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import { NotificationType, VideoStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

// Categorías de OpenAI Moderation que se evalúan en imágenes, con la marca que ve el moderador.
const IMAGE_CATEGORIES: Record<string, string> = {
  sexual: 'IA_SEXUAL',
  'violence/graphic': 'IA_VIOLENCIA_GRAFICA',
  violence: 'IA_VIOLENCIA',
  'self-harm': 'IA_AUTOLESION',
  'self-harm/intent': 'IA_AUTOLESION',
  'self-harm/instructions': 'IA_AUTOLESION',
};
export const SURE = 0.85; // desde aquí va directo a revisión humana
export const DOUBT = 0.3; // entre DOUBT y SURE decide Claude
const VIOLENCE_DOUBT = 0.5; // "violence" a secas salta con escenas normales de acción

/** Resultado de OpenAI (puntaje máximo por categoría entre todas las fotos): marcas seguras y si hay duda. */
export function decide(scores: Record<string, number>) {
  const sure = new Set<string>();
  let doubtful = false;
  for (const [cat, flag] of Object.entries(IMAGE_CATEGORIES)) {
    const s = scores[cat] ?? 0;
    if (s >= SURE) sure.add(flag);
    else if (s >= (cat === 'violence' ? VIOLENCE_DOUBT : DOUBT)) doubtful = true;
  }
  return { flags: [...sure], doubtful: !sure.size && doubtful };
}

/** Segundos del video en los que se toma una foto: cada 3 s, y como mucho ~60 fotos (5 min → cada 5 s). */
export function frameTimes(seconds: number) {
  const step = Math.max(3, seconds / 60);
  const times: number[] = [];
  for (let t = 0; t < Math.max(seconds, 1); t += step) times.push(Math.floor(t));
  return times;
}

/** Audio del short en mp3 (Cloudinary lo saca del video), solo los primeros 20 s: AudD reconoce hasta ~25 s por consulta. */
export function songAudioUrl(cloud: string, publicId: string, seconds: number | null) {
  // ponytail: solo el inicio; muestrear también el medio si se escapan canciones puestas más adelante.
  return `https://res.cloudinary.com/${cloud}/video/upload/${(seconds ?? 0) > 20 ? 'eo_20/' : ''}${publicId}.mp3`;
}

/** Mismo video de Cloudinary sin pista de audio (ac_none). */
export function mutedUrl(playbackUrl: string) {
  return playbackUrl.includes('/ac_none/') ? playbackUrl : playbackUrl.replace('/upload/', '/upload/ac_none/');
}

type Frame = { b64: string; mime: 'image/jpeg' | 'image/png' | 'image/webp'; score: number };

const POLICY = `Eres moderador de Ventigo, una red social y tienda en vivo para mayores de 18 años en Perú.
Revisa las fotos de un video corto y decide si se puede publicar.
Se permite: moda, ropa de baño o lencería mostrada como producto o en contexto normal, besos, maquillaje, deporte, escenas de ficción sin sangre explícita.
NO se permite: desnudez explícita (genitales, pezones femeninos, glúteos totalmente expuestos), actos sexuales reales o simulados, violencia sexual, cualquier contenido sexual con alguien que parezca menor de edad, violencia real o sangre/heridas explícitas, autolesiones.
Si tienes duda, elige "review" para que lo vea una persona. Explica el motivo en español, en una frase.`;

/**
 * Revisión automática de shorts antes de publicarlos:
 * 1) OpenAI Moderation (gratis) mira una foto cada pocos segundos.
 * 2) Si queda en duda, Claude Haiku mira las fotos más sospechosas y decide.
 * Nada se rechaza solo: lo marcado va a la cola de revisión humana.
 */
@Injectable()
export class AiModerationService implements OnModuleInit {
  private readonly log = new Logger(AiModerationService.name);
  private readonly openaiKey?: string;
  private readonly claude?: Anthropic;
  private readonly cloud?: string;
  private readonly auddToken?: string;

  constructor(private readonly prisma: PrismaService, config: ConfigService) {
    this.openaiKey = config.get<string>('OPENAI_API_KEY') || undefined;
    this.auddToken = config.get<string>('AUDD_API_TOKEN') || undefined;
    const anthropicKey = config.get<string>('ANTHROPIC_API_KEY');
    if (anthropicKey) this.claude = new Anthropic({ apiKey: anthropicKey });
    this.cloud = config.get<string>('CLOUDINARY_CLOUD_NAME');
  }

  /** Sin clave de OpenAI no hay revisión automática y los shorts se publican como antes. */
  get enabled() {
    return !!this.openaiKey && !!this.cloud;
  }

  // Shorts que quedaron a medio revisar por un reinicio del servidor.
  // ponytail: revisión en el mismo proceso; pasar a una cola (BullMQ) si hay varias instancias o mucho volumen.
  async onModuleInit() {
    if (!this.enabled) return;
    const stuck = await this.prisma.video.findMany({ where: { status: VideoStatus.PROCESSING, deletedAt: null }, select: { id: true } });
    for (const { id } of stuck) void this.review(id);
  }

  /** Revisa el short y lo deja en READY o PENDING_REVIEW. Nunca lanza: un error manda a revisión humana. */
  async review(videoId: string) {
    let flags: string[];
    try {
      flags = await this.check(videoId);
    } catch (e) {
      this.log.error(`Moderación IA falló en ${videoId}: ${(e as Error).message}`);
      flags = ['IA_ERROR'];
    }
    const v = await this.prisma.video.findUnique({ where: { id: videoId }, select: { reviewFlags: true } });
    await this.prisma.video.updateMany({
      where: { id: videoId, status: VideoStatus.PROCESSING }, // si lo borraron mientras tanto, no se toca
      data: {
        status: flags.length ? VideoStatus.PENDING_REVIEW : VideoStatus.READY,
        reviewFlags: [...new Set([...(v?.reviewFlags ?? []), ...flags])], // las ve el moderador, no el autor
      },
    });
  }

  private async check(videoId: string): Promise<string[]> {
    const v = await this.prisma.video.findUniqueOrThrow({
      where: { id: videoId },
      select: { mediaProviderId: true, durationSeconds: true, thumbnailUrl: true },
    });
    const base = `https://res.cloudinary.com/${this.cloud}/video/upload`;
    const urls = [
      ...frameTimes(v.durationSeconds ?? 1).map((t) => `${base}/so_${t},w_512,h_512,c_limit,q_70/${v.mediaProviderId}.jpg`),
      ...(v.thumbnailUrl?.includes('/image/upload/') ? [v.thumbnailUrl] : []), // portada elegida aparte: también se ve en el perfil
    ];
    const frames: Frame[] = [];
    const max: Record<string, number> = {};
    // De 6 en 6 para no saturar Cloudinary ni OpenAI.
    for (let i = 0; i < urls.length; i += 6) {
      const batch = await Promise.all(urls.slice(i, i + 6).map((u) => this.scoreFrame(u)));
      for (const { frame, scores } of batch) {
        frames.push(frame);
        for (const [k, s] of Object.entries(scores)) max[k] = Math.max(max[k] ?? 0, s);
      }
    }
    const { flags, doubtful } = decide(max);
    if (!doubtful) return flags;
    if (!this.claude) return ['IA_DUDOSO'];
    const worst = [...frames].sort((a, b) => b.score - a.score).slice(0, 6);
    const verdict = await this.askClaude(worst);
    return verdict.publish ? [] : ['IA_DUDOSO', `IA: ${(verdict.reason ?? '').slice(0, 200)}`];
  }

  /**
   * Si el short tiene una canción conocida (AudD, como Shazam), se publica sin sonido y se avisa al autor.
   * Corre en todo short nuevo, aparte de la revisión de fotos. Nunca lanza: sin AUDD_API_TOKEN, sin audio
   * o con error, el video queda como está.
   * ponytail: corre en paralelo, así que un short READY puede sonar unos segundos antes de silenciarse; esperar aquí antes de publicar si molesta.
   */
  async muteIfSong(videoId: string) {
    if (!this.auddToken || !this.cloud) return;
    try {
      const v = await this.prisma.video.findUniqueOrThrow({ where: { id: videoId }, select: { mediaProviderId: true, durationSeconds: true, playbackUrl: true, ownerId: true } });
      if (!v.mediaProviderId || !v.playbackUrl) return;
      const body = new URLSearchParams({ api_token: this.auddToken, url: songAudioUrl(this.cloud, v.mediaProviderId, v.durationSeconds) });
      const res = await fetch('https://api.audd.io/', { method: 'POST', body, signal: AbortSignal.timeout(60_000) });
      const out = (await res.json()) as { status: string; result?: { artist: string; title: string } | null; error?: { error_message?: string } };
      if (out.status !== 'success') throw new Error(out.error?.error_message ?? `AudD ${res.status}`);
      if (!out.result) return;
      const song = `${out.result.artist} – ${out.result.title}`.slice(0, 150);
      await this.prisma.$transaction([
        this.prisma.video.update({ where: { id: videoId }, data: { playbackUrl: mutedUrl(v.playbackUrl) } }),
        this.prisma.notification.create({ data: { userId: v.ownerId, type: NotificationType.SYSTEM, payload: { kind: 'VIDEO_MUTED', videoId, song } } }),
      ]);
    } catch (e) {
      this.log.warn(`Revisión de música falló en ${videoId}: ${(e as Error).message}`);
    }
  }

  private async scoreFrame(url: string) {
    const img = await fetch(url, { headers: { Accept: 'image/jpeg' }, signal: AbortSignal.timeout(30_000) });
    if (!img.ok) throw new Error(`Cloudinary ${img.status} en ${url}`);
    const type = (img.headers.get('content-type') ?? 'image/jpeg').split(';')[0];
    const mime = (['image/jpeg', 'image/png', 'image/webp'].includes(type) ? type : 'image/jpeg') as Frame['mime'];
    const b64 = Buffer.from(await img.arrayBuffer()).toString('base64');
    // ponytail: una foto por consulta (la doc no confirma varias por consulta); agrupar si OpenAI lo confirma.
    const res = await fetch('https://api.openai.com/v1/moderations', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.openaiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'omni-moderation-latest', input: [{ type: 'image_url', image_url: { url: `data:${mime};base64,${b64}` } }] }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`OpenAI ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const scores = ((await res.json()) as { results: { category_scores: Record<string, number> }[] }).results[0].category_scores;
    const score = Math.max(...Object.keys(IMAGE_CATEGORIES).map((k) => scores[k] ?? 0));
    return { frame: { b64, mime, score }, scores };
  }

  private async askClaude(frames: Frame[]): Promise<{ publish: boolean; reason?: string }> {
    const res = await this.claude!.messages.create({
      model: 'claude-haiku-5-5',
      max_tokens: 4000,
      system: POLICY,
      output_config: {
        effort: 'low',
        format: {
          type: 'json_schema',
          schema: {
            type: 'object',
            properties: { decision: { type: 'string', enum: ['publish', 'review'] }, reason: { type: 'string' } },
            required: ['decision', 'reason'],
            additionalProperties: false,
          },
        },
      },
      messages: [
        {
          role: 'user',
          content: [
            ...frames.map((f) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: f.mime, data: f.b64 } })),
            { type: 'text' as const, text: 'Estas son fotos de un mismo short. ¿Se puede publicar?' },
          ],
        },
      ],
    });
    // Si Claude se niega a mirarlo, lo decide una persona.
    if (res.stop_reason === 'refusal') return { publish: false, reason: 'La IA no quiso evaluar estas imágenes' };
    const text = res.content.find((b) => b.type === 'text');
    if (!text || text.type !== 'text') return { publish: false, reason: 'La IA no respondió' };
    const out = JSON.parse(text.text) as { decision: 'publish' | 'review'; reason: string };
    return { publish: out.decision === 'publish', reason: out.reason };
  }
}
