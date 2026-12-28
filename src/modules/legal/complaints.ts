import { Body, Controller, ForbiddenException, Get, Header, Headers, HttpCode, Injectable, Logger, NotFoundException, Param, ParseIntPipe, Post, Put, Query, Ip } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeEndpoint, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ComplaintKind, UserRole } from '@prisma/client';
import { IsEmail, IsIn, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import { anonymousMail, complaintInboxMail, MailService } from '../mail/mail.service';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { EMPRESA, esc, shell } from './legal.texts';

// Campos de la hoja según el Anexo I del Reglamento del Libro de Reclamaciones (DS 011-2011-PCM).
export class ComplaintDto {
  @IsIn(['RECLAMO', 'QUEJA']) kind: ComplaintKind;
  @IsString() @Length(3, 120) fullName: string;
  @IsString() @Matches(/^[A-Za-z0-9]{6,15}$/, { message: 'DNI o carné de extranjería no válido' }) docNumber: string;
  @IsString() @Length(5, 200) address: string;
  @IsOptional() @IsString() @MaxLength(20) phone?: string;
  @IsEmail() @MaxLength(120) email: string;
  @IsOptional() @IsString() @MaxLength(120) guardianName?: string;
  @IsIn(['PRODUCTO', 'SERVICIO']) itemType: string;
  @IsOptional() @Matches(/^(\d{1,9}(\.\d{1,2})?)?$/, { message: 'Monto no válido' }) amount?: string;
  @IsString() @Length(3, 500) itemDescription: string;
  @IsString() @Length(10, 3000) detail: string;
  @IsString() @Length(3, 1500) request: string;
}

export class ComplaintResponseDto {
  @IsString() @Length(10, 3000) response: string;
}

const number = (id: number, at: Date) => `${String(id).padStart(6, '0')}-${at.getFullYear()}`;

/** 15 días hábiles para responder (Ley 31435). ponytail: solo salta sábados y domingos, no feriados; sumar feriados si se acerca al límite. */
export function dueDate(from: Date, days = 15) {
  const d = new Date(from);
  while (days > 0) {
    d.setDate(d.getDate() + 1);
    if (d.getDay() !== 0 && d.getDay() !== 6) days--;
  }
  return d;
}

const NOTE = `La formulación del reclamo no impide acudir a otras vías de solución de controversias ni es requisito previo para
interponer una denuncia ante el INDECOPI. El proveedor debe dar respuesta en un plazo no mayor a quince (15) días hábiles.`;

const FIELD = (label: string, name: string, extra = '') => `<label>${label}<input name="${name}" ${extra}></label>`;

const formPage = () => shell('Libro de Reclamaciones', `<p class="m"><a href="/legal">Ventigo · Legal</a></p>
<h1>Libro de Reclamaciones</h1>
<p class="m">${EMPRESA.nombre} · RUC ${EMPRESA.ruc} · ${EMPRESA.domicilio}</p>
<form method="post" action="/legal/reclamaciones">
<h2>1. Tus datos</h2>
${FIELD('Nombre completo', 'fullName', 'required minlength="3" maxlength="120" autocomplete="name"')}
${FIELD('DNI o carné de extranjería', 'docNumber', 'required pattern="[A-Za-z0-9]{6,15}"')}
${FIELD('Domicilio', 'address', 'required minlength="5" maxlength="200" autocomplete="street-address"')}
${FIELD('Teléfono', 'phone', 'maxlength="20" autocomplete="tel" inputmode="tel"')}
${FIELD('Correo (aquí te enviamos la constancia y la respuesta)', 'email', 'required type="email" maxlength="120" autocomplete="email"')}
${FIELD('Si eres menor de edad: nombre de tu padre, madre o tutor', 'guardianName', 'maxlength="120"')}
<h2>2. Qué contrataste</h2>
<label class="r"><input type="radio" name="itemType" value="PRODUCTO" required> Producto</label>
<label class="r"><input type="radio" name="itemType" value="SERVICIO"> Servicio</label>
${FIELD('Monto reclamado en soles (opcional)', 'amount', 'inputmode="decimal" pattern="\\d{1,9}(\\.\\d{1,2})?"')}
<label>Descripción (qué compraste o usaste; si fue a una tienda de Ventigo, su nombre y el número de pedido)
<textarea name="itemDescription" required minlength="3" maxlength="500" rows="3"></textarea></label>
<h2>3. Detalle</h2>
<label class="r"><input type="radio" name="kind" value="RECLAMO" required> <b>Reclamo</b>: no estoy conforme con el producto o servicio</label>
<label class="r"><input type="radio" name="kind" value="QUEJA"> <b>Queja</b>: no estoy conforme con la atención recibida</label>
<label>Detalle<textarea name="detail" required minlength="10" maxlength="3000" rows="6"></textarea></label>
<label>Pedido (qué solución esperas)<textarea name="request" required minlength="3" maxlength="1500" rows="3"></textarea></label>
<p class="m">${NOTE}</p>
<button>Enviar</button>
</form>`);

@Injectable()
export class ComplaintsService {
  private readonly log = new Logger(ComplaintsService.name);
  constructor(private readonly prisma: PrismaService, private readonly mail: MailService, private readonly config: ConfigService) {}

  async create(dto: ComplaintDto, ip = '') {
    const c = await this.prisma.complaint.create({
      data: { ...dto, email: dto.email.trim().toLowerCase(), phone: dto.phone || null, guardianName: dto.guardianName || null, amount: dto.amount || null },
    });
    const n = number(c.id, c.createdAt);
    const due = dueDate(c.createdAt).toLocaleDateString('es-PE', { timeZone: 'America/Lima' });
    const summary = [
      `Hoja N.º ${n} · ${c.createdAt.toLocaleString('es-PE', { timeZone: 'America/Lima' })}`,
      `${EMPRESA.nombre} · RUC ${EMPRESA.ruc} · ${EMPRESA.domicilio}`,
      `Consumidor: ${c.fullName} · Doc. ${c.docNumber} · ${c.address} · ${c.phone ?? '-'} · ${c.email}${c.guardianName ? ` · Apoderado: ${c.guardianName}` : ''}`,
      `${c.itemType}${c.amount ? ` · S/ ${c.amount}` : ''}: ${c.itemDescription}`,
      `${c.kind}: ${c.detail}`, `Pedido: ${c.request}`,
      `Respuesta a más tardar el ${due}.`, NOTE,
    ].join('\n\n');
    const pre = (t: string) => `<pre style="white-space:pre-wrap;font-family:Arial,sans-serif">${esc(t)}</pre>`;
    // El correo del consumidor no se verifica: su constancia lleva solo datos nuestros (número, fecha, plazo), nunca el
    // texto que escribió, para que el formulario no sirva para mandar mensajes a terceros con nuestro remitente.
    // La hoja completa se muestra en pantalla al registrarla y llega entera a RECLAMOS_EMAIL.
    const receipt = [
      `Registramos tu ${c.kind.toLowerCase()} N.º ${n} el ${c.createdAt.toLocaleString('es-PE', { timeZone: 'America/Lima' })}.`,
      `${EMPRESA.nombre} · RUC ${EMPRESA.ruc} · ${EMPRESA.domicilio}`,
      `Te responderemos a este correo a más tardar el ${due}.`, NOTE,
    ].join('\n\n');
    // La hoja ya quedó guardada: si un correo falla se registra y se puede reenviar, pero no se pierde el reclamo.
    const inbox = this.config.get<string>('RECLAMOS_EMAIL');
    // Tope de 3 constancias por día al mismo correo: el formulario no sirve para llenar el buzón de otra persona.
    const today = await this.prisma.complaint.count({ where: { email: c.email, createdAt: { gte: new Date(Date.now() - 86_400_000) } } });
    await Promise.allSettled([
      today > 3 || !anonymousMail(ip) ? Promise.reject(new Error('tope diario de constancias al mismo correo')) : this.mail.send(c.email, `Constancia de tu ${c.kind.toLowerCase()} N.º ${n} · Ventigo`, pre(receipt), receipt),
      inbox && complaintInboxMail.take(ip) ? this.mail.send(inbox, `[Libro de Reclamaciones] ${c.kind} N.º ${n}`, pre(summary), summary) : Promise.reject(new Error(inbox ? 'tope diario de avisos de reclamos' : 'RECLAMOS_EMAIL no configurado')),
    ]).then((r) => r.forEach((x) => x.status === 'rejected' && this.log.error(`Hoja ${n}: correo no enviado: ${x.reason?.message}`)));
    return { n, email: c.email, summary };
  }

  list(pending: boolean) {
    return this.prisma.complaint.findMany({ where: pending ? { respondedAt: null } : {}, orderBy: { id: 'desc' }, take: 200 })
      .then((rows) => rows.map((c) => ({ ...c, number: number(c.id, c.createdAt), dueAt: dueDate(c.createdAt) })));
  }

  async respond(adminId: string, id: number, response: string) {
    const c = await this.prisma.complaint.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Hoja no encontrada');
    const done = await this.prisma.complaint.update({ where: { id }, data: { response, respondedAt: new Date(), respondedById: adminId } });
    const n = number(c.id, c.createdAt);
    const text = `Respuesta a tu ${c.kind.toLowerCase()} N.º ${n}:\n\n${response}\n\n${EMPRESA.nombre} · ${EMPRESA.correo}`;
    await this.mail.send(c.email, `Respuesta a tu ${c.kind.toLowerCase()} N.º ${n} · Ventigo`, `<pre style="white-space:pre-wrap;font-family:Arial,sans-serif">${esc(text)}</pre>`, text);
    return done;
  }
}

const CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'";

// Público y sin prefijo (/legal/reclamaciones): el enlace debe estar siempre visible en la app (art. 151).
@Controller('legal/reclamaciones')
export class ComplaintsPageController {
  constructor(private readonly complaints: ComplaintsService) {}

  @Get() @ApiExcludeEndpoint()
  @Header('Content-Type', 'text/html; charset=utf-8') @Header('Content-Security-Policy', CSP)
  form() { return formPage(); }

  @Post() @HttpCode(200) @ApiExcludeEndpoint()
  @Throttle({ default: { limit: 5, ttl: 3_600_000 } })
  @Header('Content-Type', 'text/html; charset=utf-8') @Header('Content-Security-Policy', CSP)
  async submit(@Body() dto: ComplaintDto, @Ip() ip: string, @Headers('sec-fetch-site') site?: string) {
    // Solo desde nuestro propio formulario: otra web no puede enviar una hoja a nombre del visitante.
    if (site && site !== 'same-origin') throw new ForbiddenException('Envía la hoja desde el formulario de Ventigo');
    const { n, email, summary } = await this.complaints.create(dto, ip);
    return shell('Reclamo registrado', `<h1>Registramos tu hoja N.º ${n}</h1>
<p>Te enviamos la constancia a <b>${esc(email)}</b>. <b>Guarda o imprime esta página</b>: es la copia de tu hoja.</p>
<pre style="white-space:pre-wrap;font-family:inherit">${esc(summary)}</pre><p><a href="/legal">Volver</a></p>`);
  }
}

@ApiTags('admin')
@Controller('admin/complaints')
@Auth(UserRole.ADMIN)
export class AdminComplaintsController {
  constructor(private readonly complaints: ComplaintsService) {}

  @Get()
  @ApiOperation({ summary: 'Libro de Reclamaciones: hojas (pending=true solo las sin responder), con fecha límite dueAt' })
  list(@Query('pending') pending?: string) { return this.complaints.list(pending === 'true'); }

  @Put(':id/response')
  @ApiOperation({ summary: 'Responder una hoja: se guarda y se envía por correo al consumidor' })
  respond(@CurrentUser('id') me: string, @Param('id', ParseIntPipe) id: number, @Body() dto: ComplaintResponseDto) {
    return this.complaints.respond(me, id, dto.response);
  }
}
