import { randomBytes } from 'crypto';
import { Body, Controller, Get, Header, HttpCode, Injectable, Logger, Module, Param, Post, ServiceUnavailableException, ConflictException, Ip } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeEndpoint, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { UserRole, WaitlistRole } from '@prisma/client';
import { Equals, IsEmail, IsIn, IsOptional, IsUrl, MaxLength } from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import { anonymousMail, MailService } from '../mail/mail.service';
import { Auth } from '../auth/decorators/auth.decorator';
import { esc, shell } from '../legal/legal.texts';

const WEB = 'https://ventigo.live';
const LAUNCH = 'el día del lanzamiento'; // la fecha no se revela: la web solo muestra cuánto falta
const HOUR = 3_600_000;

class JoinDto {
  @ApiProperty() @IsEmail({}, { message: 'Revisa tu correo' }) @MaxLength(120)
  email: string;

  @ApiProperty({ enum: WaitlistRole }) @IsIn(Object.values(WaitlistRole))
  role: WaitlistRole;

  @ApiProperty({ description: 'Aceptó que Ventigo le escriba para avisarle del lanzamiento' })
  @Equals(true, { message: 'Marca la casilla para que podamos escribirte' })
  consent: boolean;
}

const TEMPLATES = ['recordatorio', 'lanzamiento'] as const;
type Template = (typeof TEMPLATES)[number];

class SendDto {
  @ApiProperty({ enum: TEMPLATES }) @IsIn(TEMPLATES)
  template: Template;

  @ApiProperty({ required: false, description: 'Enlace de Google Play (obligatorio para «lanzamiento»)' })
  @IsOptional() @IsUrl({ protocols: ['https'], require_protocol: true })
  playUrl?: string;
}

const button = (href: string, label: string) =>
  `<p><a href="${esc(href)}" style="display:inline-block;background:#FF2D87;color:#17121C;font-weight:800;text-decoration:none;padding:14px 22px;border-radius:14px">${label}</a></p>`;

const layout = (body: string, unsubscribe?: string) => `<div style="font-family:Inter,Arial,sans-serif;max-width:480px;margin:auto;color:#17121C">
<h2 style="margin:0 0 16px">venti<span style="color:#D6006A">go</span></h2>${body}
${unsubscribe ? `<p style="color:#6B6472;font-size:12px;margin-top:28px">Recibes esto porque te inscribiste en ventigo.live. <a href="${esc(unsubscribe)}" style="color:#17121C">Darme de baja</a></p>` : ''}</div>`;

// ponytail: la Privacidad promete borrar la lista a los 6 meses del lanzamiento; hacerlo a mano el 2-ago-2027 (DELETE FROM waitlist).
@Injectable()
export class WaitlistService {
  private readonly log = new Logger(WaitlistService.name);
  private sending = false;
  constructor(private readonly prisma: PrismaService, private readonly mail: MailService, private readonly config: ConfigService) {}

  private link(path: string) {
    return `${(this.config.get<string>('PUBLIC_URL') ?? `http://localhost:${process.env.PORT || 3001}`).replace(/\/$/, '')}${path}`;
  }

  /**
   * Siempre responde igual: la web no revela si un correo ya estaba inscrito. Cualquiera puede escribir un correo ajeno,
   * así que nada cambia hasta que el dueño confirma: un inscrito no cambia de perfil y una baja sigue siendo baja.
   */
  async join(dto: JoinDto, ip = '') {
    const email = dto.email.trim().toLowerCase();
    const e = await this.prisma.waitlistEntry.findUnique({ where: { email } });
    if (e?.confirmedAt && !e.unsubscribedAt) return { ok: true };
    // Un correo de confirmación por hora: el formulario no sirve para llenar el buzón de otra persona.
    if (e && Date.now() - e.confirmMailAt.getTime() < HOUR) return { ok: true };
    if (!anonymousMail(ip)) throw new ServiceUnavailableException('No pudimos enviarte el correo. Intenta mañana.');
    const token = randomBytes(24).toString('hex'); // enlace nuevo: los de correos anteriores dejan de servir
    const row = e
      ? await this.prisma.waitlistEntry.update({ where: { id: e.id }, data: { role: dto.role, token, confirmMailAt: new Date() } })
      : await this.prisma.waitlistEntry.create({ data: { email, role: dto.role, token } });
    const url = this.link(`/lista/confirmar/${row.token}`);
    const text = `Ya casi estás dentro.\n\nConfirma tu correo aquí: ${url}\n\n${LAUNCH[0].toUpperCase() + LAUNCH.slice(1)} te mandamos el enlace para descargar Ventigo. Si no fuiste tú, ignora este correo.`;
    try {
      await this.mail.send(email, 'Confirma tu lugar en Ventigo', layout(`<h1 style="font-size:26px;margin:0 0 12px">Ya casi estás dentro.</h1>
<p>Toca el botón para confirmar tu correo. Sin esto no podemos avisarte.</p>${button(url, 'Confirmar mi correo')}
<p style="color:#5A5361">${esc(LAUNCH[0].toUpperCase() + LAUNCH.slice(1))} te mandamos el enlace para descargar Ventigo. Si no fuiste tú, ignora este correo.</p>`), text);
    } catch (err) {
      this.log.error(`Lista de espera: no se envió la confirmación: ${(err as Error).message}`);
      await this.prisma.waitlistEntry.update({ where: { id: row.id }, data: { confirmMailAt: new Date(0) } }); // que pueda reintentar ya
      throw new ServiceUnavailableException('No pudimos enviarte el correo. Intenta en unos minutos.');
    }
    return { ok: true };
  }

  /** El consentimiento cuenta desde que el dueño del correo confirma (también al volver tras darse de baja). */
  async confirm(token: string) {
    const now = new Date();
    const r = await this.prisma.waitlistEntry.updateMany({
      where: { token, OR: [{ confirmedAt: null }, { unsubscribedAt: { not: null } }] },
      data: { confirmedAt: now, consentAt: now, unsubscribedAt: null },
    });
    return r.count > 0 || (await this.prisma.waitlistEntry.count({ where: { token, unsubscribedAt: null } })) > 0;
  }

  // El enlace cambia al darse de baja: el de un correo viejo ya no sirve para volver a confirmar.
  async unsubscribe(token: string) {
    await this.prisma.waitlistEntry.updateMany({ where: { token, unsubscribedAt: null }, data: { unsubscribedAt: new Date(), token: randomBytes(24).toString('hex') } });
  }

  async stats() {
    const rows = await this.prisma.waitlistEntry.groupBy({ by: ['role'], where: { confirmedAt: { not: null }, unsubscribedAt: null }, _count: true });
    const [pending, unsubscribed] = await Promise.all([
      this.prisma.waitlistEntry.count({ where: { confirmedAt: null, unsubscribedAt: null } }),
      this.prisma.waitlistEntry.count({ where: { unsubscribedAt: { not: null } } }),
    ]);
    const by = Object.fromEntries(rows.map((r) => [r.role, r._count]));
    return { confirmed: { buyers: by.BUYER ?? 0, sellers: by.SELLER ?? 0, creators: by.CREATOR ?? 0 }, pendingConfirmation: pending, unsubscribed };
  }

  /** Aviso masivo a los confirmados que siguen inscritos. Corre en segundo plano y se puede repetir: salta a quien ya lo recibió. */
  async broadcast({ template, playUrl }: SendDto) {
    if (template === 'lanzamiento' && !playUrl) throw new ConflictException('Falta playUrl, el enlace de Google Play');
    if (this.sending) throw new ConflictException('Ya hay un envío en curso');
    const rows = await this.prisma.waitlistEntry.findMany({
      where: { confirmedAt: { not: null }, unsubscribedAt: null, OR: [{ lastSent: null }, { lastSent: { not: template } }] },
      select: { id: true, email: true, role: true, token: true },
    });
    this.sending = true;
    void (async () => {
      let ok = 0;
      for (const r of rows) {
        const off = this.link(`/lista/baja/${r.token}`);
        const { subject, html, text } = this.render(template, r.role, playUrl, off);
        try {
          // List-Unsubscribe en un toque: Gmail y Yahoo lo exigen a quien envía correos masivos.
          await this.mail.send(r.email, subject, html, text, { 'List-Unsubscribe': `<${off}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
          await this.prisma.waitlistEntry.update({ where: { id: r.id }, data: { lastSent: template } });
          ok++;
        } catch (err) {
          this.log.error(`Lista de espera: «${template}» no llegó a #${r.id}: ${(err as Error).message}`);
        }
        // ponytail: 1 correo cada 0,6 s (límite de Resend: 2 por segundo); pasar a la API batch si la lista supera ~5.000.
        await new Promise((res) => setTimeout(res, 600));
      }
      this.sending = false;
      this.log.log(`Lista de espera: «${template}» enviado a ${ok} de ${rows.length}`);
    })();
    return { queued: rows.length };
  }

  render(template: Template, role: WaitlistRole, playUrl: string | undefined, off: string) {
    if (template === 'recordatorio') {
      const p1 = {
        BUYER: 'En 3 días vas a poder mirar retos y tiendas en vivo, mandar corazones, lanzar retos y comprar con «mío».',
        SELLER: 'En 3 días vas a poder vender en vivo: cada «mío» se vuelve un pedido y ves quién te pagó. Las tiendas fundadoras ya pueden abrir la suya.',
        CREATOR: 'En 3 días te van a poder lanzar retos en vivo: los cumples frente a tus observadores, subes de nivel y te quedas con el 50% del pozo.',
      }[role];
      const p2 = 'Ese día te escribimos con el enlace.';
      return {
        subject: 'Faltan 3 días para Ventigo',
        html: layout(`<h1 style="font-size:26px;margin:0 0 12px">Faltan 3 días.</h1><p>${esc(p1)}</p><p>${esc(p2)}</p>`, off),
        text: `Faltan 3 días.\n\n${p1}\n\n${p2}\n\nDarme de baja: ${off}`,
      };
    }
    const p1 = {
      BUYER: 'Entra, mira quién está en vivo, manda corazones o lánzale un reto a alguien. Y si algo te gusta en una tienda, comenta «mío».',
      SELLER: 'Abre tu tienda, sube tus productos y sal en vivo. Cada «mío» llega a tu lista de pedidos.',
      CREATOR: 'Sal en vivo y acepta tu primer reto. Cada reto cumplido te sube de nivel y lo que suman al pozo se convierte en soles.',
    }[role];
    const p2 = role === 'SELLER' ? 'Tu tienda ya puede salir en vivo.' : '';
    return {
      subject: 'Ya se encendió. Descarga Ventigo',
      html: layout(`<h1 style="font-size:26px;margin:0 0 12px">Lo que estaba tapado, ya se ve.</h1><p>${esc(p1)}</p>${button(playUrl!, 'Descargar en Google Play')}${p2 ? `<p>${esc(p2)}</p>` : ''}`, off),
      text: `Lo que estaba tapado, ya se ve.\n\n${p1}\n\nDescargar: ${playUrl}\n\n${p2}\n\nDarme de baja: ${off}`,
    };
  }
}

const CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'";
const back = `<p><a href="${WEB}">Volver a ventigo.live</a></p>`;

@ApiTags('waitlist')
@Controller('waitlist')
class WaitlistController {
  constructor(private readonly waitlist: WaitlistService) {}

  @Post()
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  @ApiOperation({ summary: 'Inscribirse en la lista de espera: llega un correo para confirmar' })
  join(@Body() dto: JoinDto, @Ip() ip: string) {
    return this.waitlist.join(dto, ip);
  }
}

// Sin prefijo /api/v1: son los enlaces de los correos.
@Controller('lista')
class WaitlistPagesController {
  constructor(private readonly waitlist: WaitlistService) {}

  // Igual que la baja: GET solo muestra el botón, porque los antivirus del correo abren los enlaces solos.
  @Get('confirmar/:token') @ApiExcludeEndpoint()
  @Header('Content-Type', 'text/html; charset=utf-8') @Header('Content-Security-Policy', CSP)
  askConfirm(@Param('token') token: string) {
    return shell('Confirmar mi correo', `<h1>Un toque más y estás en la lista.</h1>
<form method="post" action="/lista/confirmar/${esc(token)}"><button>Confirmar mi correo</button></form>${back}`);
  }

  @Post('confirmar/:token') @HttpCode(200) @ApiExcludeEndpoint()
  @Header('Content-Type', 'text/html; charset=utf-8') @Header('Content-Security-Policy', CSP)
  async confirm(@Param('token') token: string) {
    return (await this.waitlist.confirm(token))
      ? shell('Estás en la lista', `<h1>Listo, estás en la lista.</h1><p>${esc(LAUNCH[0].toUpperCase() + LAUNCH.slice(1))} te escribimos con el enlace para descargar Ventigo.</p>${back}`)
      : shell('Enlace vencido', `<h1>Este enlace ya no sirve.</h1><p>Vuelve a inscribirte en ventigo.live.</p>${back}`);
  }

  // GET solo muestra el botón: los antivirus del correo abren los enlaces y no deben dar de baja a nadie.
  @Get('baja/:token') @ApiExcludeEndpoint()
  @Header('Content-Type', 'text/html; charset=utf-8') @Header('Content-Security-Policy', CSP)
  ask(@Param('token') token: string) {
    return shell('Darme de baja', `<h1>¿Ya no quieres que te avisemos?</h1>
<form method="post" action="/lista/baja/${esc(token)}"><button>Darme de baja</button></form>${back}`);
  }

  @Post('baja/:token') @HttpCode(200) @ApiExcludeEndpoint()
  @Header('Content-Type', 'text/html; charset=utf-8') @Header('Content-Security-Policy', CSP)
  async unsubscribe(@Param('token') token: string) {
    await this.waitlist.unsubscribe(token);
    return shell('Listo', `<h1>Listo, ya no te escribiremos.</h1>${back}`);
  }
}

@ApiTags('admin')
@Controller('admin/waitlist')
@Auth(UserRole.ADMIN)
class AdminWaitlistController {
  constructor(private readonly waitlist: WaitlistService) {}

  @Get()
  @ApiOperation({ summary: 'Cuántos hay en la lista de espera (confirmados por tipo, sin confirmar y dados de baja)' })
  stats() {
    return this.waitlist.stats();
  }

  @Post('send')
  @ApiOperation({ summary: 'Enviar «recordatorio» (3 días antes) o «lanzamiento» (con playUrl) a los confirmados' })
  send(@Body() dto: SendDto) {
    return this.waitlist.broadcast(dto);
  }
}

@Module({ controllers: [WaitlistController, WaitlistPagesController, AdminWaitlistController], providers: [WaitlistService, MailService] })
export class WaitlistModule {}
