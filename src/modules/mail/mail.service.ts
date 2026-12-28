import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cap } from '../../common/cap';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Correos que cualquiera puede provocar sin sesión (registro, lista de espera, reclamos): topes por día para que
// no agoten la cuota de Resend y siempre queden envíos para recuperar contraseñas. El tope es por IP, para que una
// sola persona no deje sin correos al resto (10: hay operadoras con muchos celulares tras la misma IP); el total es el respaldo.
// En IPv6 una sola conexión tiene un bloque /64 entero de direcciones: cuentan como una.
export const ipKey = (ip: string) => {
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const [head, tail] = ip.split('::');
  const h = head ? head.split(':') : [];
  if (tail !== undefined) {
    const t = tail ? tail.split(':') : [];
    h.push(...Array<string>(8 - h.length - t.length).fill('0'), ...t);
  }
  return h.slice(0, 4).join(':');
};
function daily(perIp: number, total: number) {
  const one = new Cap(perIp, 86_400_000);
  const all = new Cap(total, 86_400_000);
  // Con el total lleno no se guardan más IPs: así la memoria no crece sin límite.
  return (ip: string) => !all.full('all') && one.take(ipKey(ip)) && all.take('all');
}
export const anonymousMail = daily(10, 80);
// Aviso de reclamo a nuestra bandeja (el reclamo se guarda igual aunque no salga el aviso).
export const complaintInboxMail = daily(10, 40);

// Envío por la API HTTP de Resend (https://resend.com/docs/api-reference/emails/send-email).
@Injectable()
export class MailService {
  private readonly log = new Logger(MailService.name);
  constructor(private readonly config: ConfigService) {}

  sendCode(to: string, title: string, intro: string, code: string) {
    const text = `${intro}\n\nTu código: ${code}\n\nVence en 15 minutos. Si no lo pediste, ignora este correo.`;
    const html = `<div style="font-family:Inter,Arial,sans-serif;max-width:480px;margin:auto;color:#171722">
<h2 style="color:#D6006A">Ventigo</h2><p>${esc(intro)}</p>
<p style="font-size:32px;font-weight:700;letter-spacing:8px;background:#F7F7FA;border-radius:12px;padding:16px;text-align:center">${code}</p>
<p style="color:#666">Vence en 15 minutos. Si no lo pediste, ignora este correo.</p></div>`;
    return this.send(to, title, html, text);
  }

  async send(to: string, subject: string, html: string, text: string, headers?: Record<string, string>) {
    const key = this.config.get<string>('RESEND_API_KEY');
    if (!key) {
      if (process.env.NODE_ENV === 'production') throw new Error('RESEND_API_KEY no está configurada');
      // Solo fuera de producción: permite probar los flujos sin cuenta de Resend.
      this.log.warn(`[sin RESEND_API_KEY] correo a ${to} · ${subject}\n${text}`);
      return;
    }
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: this.config.get('EMAIL_FROM') ?? this.config.get('RESEND_FROM_EMAIL') ?? 'Ventigo <onboarding@resend.dev>', to: [to], subject, html, text, headers }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Resend respondió ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
}
