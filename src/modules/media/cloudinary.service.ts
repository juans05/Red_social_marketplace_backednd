import { Cap } from '../../common/cap';
import { BadRequestException, HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'crypto';

export type MediaPurpose = 'avatar' | 'cover' | 'video' | 'product' | 'receipt' | 'kyc';
type ResourceType = 'image' | 'video';

// Topes por cuenta: la cuota de Cloudinary (almacenamiento y Admin API, 500/h) es de todos.
const signatures = new Cap(100, 86_400_000);
const checks = new Cap(40, 3_600_000);
const tooMany = () => new HttpException({ code: 'MEDIA_LIMIT', message: 'Subiste muchos archivos seguidos. Intenta más tarde' }, HttpStatus.TOO_MANY_REQUESTS);

// Reglas por tipo de archivo (RF-004 y §12.1: formato, tamaño y duración validados en servidor).
// Los topes de tamaño son los del plan Free de Cloudinary.
export const MEDIA_RULES: Record<MediaPurpose, { type: ResourceType; formats: string[]; maxBytes: number; maxSeconds?: number; private?: true }> = {
  avatar: { type: 'image', formats: ['jpg', 'jpeg', 'png', 'webp', 'heic'], maxBytes: 5 * 1024 * 1024 },
  cover: { type: 'image', formats: ['jpg', 'jpeg', 'png', 'webp', 'heic'], maxBytes: 10 * 1024 * 1024 },
  video: { type: 'video', formats: ['mp4', 'mov', 'webm'], maxBytes: 100 * 1024 * 1024, maxSeconds: 300 },
  product: { type: 'image', formats: ['jpg', 'jpeg', 'png', 'webp', 'heic'], maxBytes: 10 * 1024 * 1024 },
  receipt: { type: 'image', formats: ['jpg', 'jpeg', 'png', 'webp', 'heic'], maxBytes: 10 * 1024 * 1024 }, // captura del Yape/Plin
  // Documentos para verificar una tienda (selfie con DNI, fotos del negocio): privados, solo con enlace firmado.
  kyc: { type: 'image', formats: ['jpg', 'jpeg', 'png', 'webp', 'heic'], maxBytes: 10 * 1024 * 1024, private: true },
};

export type CloudinaryResource = {
  public_id: string; version: number; format: string; bytes: number; resource_type: ResourceType;
  width?: number; height?: number; duration?: number; secure_url: string;
};

/** Firma de un enlace de entrega: SHA-1 de «ruta + secret», base64 URL-safe, primeros 8 caracteres. */
export const deliverySignature = (path: string, secret: string) =>
  createHash('sha1').update(path + secret).digest('base64url').slice(0, 8);

@Injectable()
export class CloudinaryService {
  private readonly log = new Logger(CloudinaryService.name);
  constructor(private readonly config: ConfigService) {}

  private get creds() {
    const cloud = this.config.get<string>('CLOUDINARY_CLOUD_NAME');
    const key = this.config.get<string>('CLOUDINARY_API_KEY');
    const secret = this.config.get<string>('CLOUDINARY_API_SECRET');
    if (!cloud || !key || !secret) throw new Error('Faltan CLOUDINARY_CLOUD_NAME / CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET');
    return { cloud, key, secret };
  }

  // Desarrollo y producción comparten cuenta: carpetas separadas, igual que los esquemas de la BD.
  private prefix(purpose: MediaPurpose, userId: string) {
    const env = process.env.NODE_ENV === 'production' ? 'prod' : 'dev';
    return `liveza/${env}/${purpose}/${userId}/`;
  }

  // Firma de Cloudinary: parámetros ordenados "k=v&k2=v2" + secret, SHA-1 en hex.
  sign(params: Record<string, string | number>) {
    const payload = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join('&');
    return createHash('sha1').update(payload + this.creds.secret).digest('hex');
  }

  // Parámetros para que la app suba directo a Cloudinary. Todo lo firmado queda fijo:
  // el cliente no puede cambiar la carpeta, el public_id ni los formatos permitidos.
  signUpload(userId: string, purpose: MediaPurpose) {
    const { cloud, key } = this.creds;
    if (!signatures.take(userId)) throw tooMany();
    const rule = MEDIA_RULES[purpose];
    const params = {
      allowed_formats: rule.formats.join(','),
      overwrite: 'false',
      public_id: this.prefix(purpose, userId) + randomBytes(12).toString('hex'),
      timestamp: Math.floor(Date.now() / 1000), // Cloudinary rechaza firmas de más de 1 h
      ...(rule.private && { type: 'authenticated' }), // firmado: el cliente no puede subirlo como público
    };
    return {
      uploadUrl: `https://api.cloudinary.com/v1_1/${cloud}/${rule.type}/upload`,
      fields: { ...params, api_key: key, signature: this.sign(params) },
      maxBytes: rule.maxBytes,
      ...(rule.maxSeconds && { maxSeconds: rule.maxSeconds }),
    };
  }

  // Comprueba en Cloudinary (no en lo que diga el cliente) que el archivo existe, es del usuario y cumple las reglas.
  // ponytail: usa la Admin API (500 llamadas/h en Free). Pasar a verificar la firma de la respuesta de subida
  // + webhook de notificación si el volumen de subidas se acerca a ese límite.
  async verifyUpload(userId: string, purpose: MediaPurpose, publicId: string): Promise<CloudinaryResource> {
    const rule = MEDIA_RULES[purpose];
    if (!publicId.startsWith(this.prefix(purpose, userId)) || !/^[\w/]+$/.test(publicId)) {
      throw new BadRequestException({ code: 'MEDIA_NOT_OWNED', message: 'El archivo no pertenece a esta cuenta' });
    }
    const { cloud, key, secret } = this.creds;
    if (!checks.take(userId)) throw tooMany();
    // Sin media_metadata=true la Admin API no devuelve la duración de los videos.
    const meta = rule.maxSeconds ? '?media_metadata=true' : '';
    const res = await fetch(`https://api.cloudinary.com/v1_1/${cloud}/resources/${rule.type}/${rule.private ? 'authenticated' : 'upload'}/${publicId}${meta}`, {
      headers: { Authorization: 'Basic ' + Buffer.from(`${key}:${secret}`).toString('base64') },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404) throw new BadRequestException({ code: 'MEDIA_NOT_FOUND', message: 'El archivo no se subió' });
    if (!res.ok) throw new Error(`Cloudinary respondió ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const r = (await res.json()) as CloudinaryResource;
    const problem =
      !rule.formats.includes(r.format) ? `Formato ${r.format} no permitido`
      : r.bytes > rule.maxBytes ? `Supera ${Math.round(rule.maxBytes / 1024 / 1024)} MB`
      // Sin duración se rechaza: nunca aceptar por falta de dato.
      : rule.maxSeconds && !(typeof r.duration === 'number' && r.duration <= rule.maxSeconds) ? `Supera ${rule.maxSeconds} segundos o no se pudo leer su duración`
      : null;
    if (problem) {
      await this.destroy(rule.type, publicId, rule.private ? 'authenticated' : undefined); // no dejar archivos inválidos ocupando cuota
      throw new BadRequestException({ code: 'MEDIA_INVALID', message: problem });
    }
    return r;
  }

  // Borrado best effort: un fallo se registra y no rompe la operación de dominio.
  async destroy(type: ResourceType, publicId: string, delivery?: 'authenticated') {
    try {
      const { cloud, key } = this.creds;
      const params = { invalidate: 'true', public_id: publicId, timestamp: Math.floor(Date.now() / 1000), ...(delivery && { type: delivery }) };
      const body = new URLSearchParams({ ...params, timestamp: String(params.timestamp), api_key: key, signature: this.sign(params) });
      const res = await fetch(`https://api.cloudinary.com/v1_1/${cloud}/${type}/destroy`, { method: 'POST', body, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      this.log.warn(`No se borró ${publicId} de Cloudinary: ${(e as Error).message}`);
    }
  }

  // Enlace a una imagen privada (kyc). Solo se entrega a administradores.
  // ponytail: la firma de Cloudinary no vence; si el enlace se filtra sigue sirviendo. Pasar a
  // private_download_url con expires_at (o token auth, plan Advanced) si hace falta caducidad.
  privateImageUrl(publicId: string, t = 'c_limit,w_1200') {
    const path = `${t}/${publicId}.jpg`;
    return `https://res.cloudinary.com/${this.creds.cloud}/image/authenticated/s--${deliverySignature(path, this.creds.secret)}--/${path}`;
  }

  // URLs de entrega con transformación: el original nunca se sirve tal cual.
  imageUrl(r: Pick<CloudinaryResource, 'public_id' | 'version'>, t: string) {
    return `https://res.cloudinary.com/${this.creds.cloud}/image/upload/${t},f_auto,q_auto/v${r.version}/${r.public_id}`;
  }

  videoUrls(r: Pick<CloudinaryResource, 'public_id' | 'version'>) {
    const base = `https://res.cloudinary.com/${this.creds.cloud}/video/upload`;
    return {
      playbackUrl: `${base}/q_auto,vc_auto/v${r.version}/${r.public_id}.mp4`, // MP4 lo reproduce cualquier player móvil
      thumbnailUrl: `${base}/so_0,c_fill,w_720,h_1280,q_auto/v${r.version}/${r.public_id}.jpg`, // primer cuadro 9:16
    };
  }

  // public_id a partir de una URL de entrega que generó este servicio (para borrar el avatar anterior).
  publicIdFromUrl(url: string | null | undefined) {
    return url?.match(/\/v\d+\/(liveza\/[\w/]+?)(?:\.\w+)?$/)?.[1];
  }
}
