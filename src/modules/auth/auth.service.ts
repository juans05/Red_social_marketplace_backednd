import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { createHash, randomUUID } from 'crypto';
import { CodePurpose, Prisma, User, UserRole, UserStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { anonymousMail, MailService } from '../mail/mail.service';
import { CodesService } from './codes.service';
import { signedOut } from './session-cutoff';
import { base32, newTotpSecret, seal, unseal, verifyTotp } from './totp';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { ResetPasswordDto } from './dto/codes.dto';

const hash = (t: string) => createHash('sha256').update(t).digest('hex');
const blocked = (s: UserStatus) => s === UserStatus.BANNED || s === UserStatus.SUSPENDED || s === UserStatus.DELETED;
// Se compara contra esto cuando el email no existe: el tiempo de respuesta no revela si la cuenta existe.
const DUMMY_HASH = bcrypt.hashSync('timing-equalizer', 12);
/** ¿Cumplió 18 años al día de hoy? birth = 'AAAA-MM-DD'. */
export const isAdult = (birth: string, now = new Date()) => {
  const d = new Date(`${birth}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + 18);
  return d <= now;
};
const INVALID_CODE = 'Código inválido o expirado';

export const PUBLIC_USER = {
  id: true, email: true, username: true, displayName: true, roles: true, avatarUrl: true,
  emailVerifiedAt: true, mfaEnabledAt: true, createdAt: true,
} satisfies Prisma.UserSelect;
const publicUser = (u: User) => Object.fromEntries(Object.keys(PUBLIC_USER).map((k) => [k, u[k as keyof User]]));

@Injectable()
export class AuthService {
  private readonly log = new Logger(AuthService.name);
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private config: ConfigService,
    private codes: CodesService,
    private mail: MailService,
  ) {}

  async register(dto: RegisterDto, ip = '') {
    if (!isAdult(dto.birthDate)) throw new BadRequestException('Ventigo es solo para mayores de 18 años');
    const { username } = dto;
    if (await this.prisma.user.findUnique({ where: { email: dto.email }, select: { id: true } }))
      throw new ConflictException('Ese correo ya tiene una cuenta. Inicia sesión.');
    if (await this.usernameTaken(username)) throw new ConflictException('Ese usuario ya está en uso. Prueba con otro.');
    const passwordHash = await bcrypt.hash(dto.password, 12);
    const user = await this.prisma.user.create({
      data: { email: dto.email, username, displayName: dto.fullName, passwordHash, roles: [UserRole.VIEWER], termsAcceptedAt: new Date(), birthDate: new Date(dto.birthDate) },
      select: PUBLIC_USER,
    });
    // Si el correo falla, la cuenta igual se crea y el usuario puede pedir reenvío.
    // Sin cupo de correos anónimos la cuenta igual se crea: puede pedir el código desde su perfil.
    if (anonymousMail(ip)) this.sendVerification(user.id, user.email).catch((e) => this.log.error(`No se envió la verificación a ${user.id}: ${e.message}`));
    return { user, ...(await this.issueTokens(user.id, false)) };
  }

  /** Para avisar al escribir el usuario en el registro. */
  async usernameTaken(username: string) {
    return !!(await this.prisma.user.findUnique({ where: { username }, select: { id: true } }));
  }

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
    const ok = await bcrypt.compare(dto.password, user?.passwordHash ?? DUMMY_HASH);
    // El estado y el MFA solo se revelan con la contraseña correcta.
    if (!user || !ok) throw new UnauthorizedException('Invalid credentials');
    if (blocked(user.status)) {
      throw new UnauthorizedException(user.status === UserStatus.SUSPENDED
        ? { code: 'ACCOUNT_SUSPENDED', message: 'Tu cuenta está suspendida por infringir las normas de Ventigo' }
        : 'Account is banned');
    }
    if (user.mfaEnabledAt) {
      if (!dto.twoFactorCode) throw new UnauthorizedException({ code: 'MFA_REQUIRED', message: 'Ingresa el código de tu app autenticadora' });
      if (!verifyTotp(this.mfaSecretOf(user), dto.twoFactorCode)) throw new UnauthorizedException({ code: 'MFA_INVALID', message: 'Código MFA incorrecto' });
    }
    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    return { user: publicUser(user), ...(await this.issueTokens(user.id, !!user.mfaEnabledAt)) };
  }

  async refresh(dto: RefreshTokenDto) {
    const s = await this.prisma.userSession.findUnique({ where: { tokenHash: hash(dto.refreshToken) }, include: { user: true } });
    if (!s || s.revokedAt || s.expiresAt < new Date()) throw new UnauthorizedException('Invalid or expired refresh token');
    if (blocked(s.user.status)) throw new UnauthorizedException('Account is banned');
    // Revocación condicional: de dos refresh simultáneos con el mismo token, solo uno gana.
    const { count } = await this.prisma.userSession.updateMany({ where: { id: s.id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (count === 0) throw new UnauthorizedException('Invalid or expired refresh token');
    return this.issueTokens(s.user.id, s.mfa);
  }

  async logout(userId: string, refreshToken: string) {
    await this.prisma.userSession.updateMany({ where: { userId, tokenHash: hash(refreshToken) }, data: { revokedAt: new Date() } });
  }

  async logoutAll(userId: string) {
    await this.prisma.user.update({ where: { id: userId }, data: { passwordChangedAt: new Date() } });
    await this.prisma.pushToken.deleteMany({ where: { userId } }); // ningún teléfono sigue recibiendo avisos
    await this.revokeAllTokens(userId);
    signedOut.emit('changed', userId);
  }

  async revokeAllTokens(userId: string) {
    await this.prisma.userSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
  }

  // ---------- Verificación de correo ----------

  async resendVerification(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.emailVerifiedAt) throw new ConflictException('El correo ya está verificado');
    const sent = await this.sendVerification(user.id, user.email);
    return { message: sent ? 'Código enviado' : 'Ya te enviamos un código hace poco. Revisa tu correo' };
  }

  async verifyEmail(userId: string, code: string) {
    if (!(await this.codes.consume(userId, CodePurpose.EMAIL_VERIFY, code))) throw new BadRequestException(INVALID_CODE);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    return this.prisma.user.update({
      where: { id: userId },
      data: { emailVerifiedAt: new Date(), ...(user.status === UserStatus.PENDING_VERIFICATION && { status: UserStatus.ACTIVE }) },
      select: PUBLIC_USER,
    });
  }

  private async sendVerification(userId: string, email: string) {
    const code = await this.codes.issue(userId, CodePurpose.EMAIL_VERIFY);
    if (code) await this.mail.sendCode(email, 'Verifica tu correo en Ventigo', 'Usa este código para verificar tu correo.', code);
    return !!code;
  }

  // ---------- Recuperación de contraseña ----------

  // Siempre responde lo mismo: no revela si el correo existe (RF-001).
  async forgotPassword(email: string) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (user && !blocked(user.status)) {
      this.codes
        .issue(user.id, CodePurpose.PASSWORD_RESET)
        .then((code) => code ? this.mail.sendCode(email, 'Recupera tu contraseña de Ventigo', 'Usa este código para crear una nueva contraseña.', code) : undefined)
        .catch((e) => this.log.error(`No se envió la recuperación a ${user.id}: ${e.message}`));
    }
    return { message: 'Si el correo está registrado, te enviamos un código' };
  }

  async resetPassword(dto: ResetPasswordDto) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (!user || blocked(user.status) || !(await this.codes.consume(user.id, CodePurpose.PASSWORD_RESET, dto.code))) {
      throw new BadRequestException(INVALID_CODE);
    }
    const passwordHash = await bcrypt.hash(dto.password, 12);
    // Recibir el código prueba control del correo, así que también lo da por verificado.
    // Si el correo no estaba confirmado, quien creó la cuenta pudo no ser su dueño: se quita su MFA.
    await this.prisma.user.update({ where: { id: user.id }, data: { passwordHash, passwordChangedAt: new Date(), emailVerifiedAt: user.emailVerifiedAt ?? new Date(), ...(!user.emailVerifiedAt && { mfaSecret: null, mfaEnabledAt: null }) } });
    await this.prisma.pushToken.deleteMany({ where: { userId: user.id } }); // el teléfono de quien tenía la contraseña deja de recibir avisos
    await this.revokeAllTokens(user.id); // cierra todas las sesiones abiertas con la contraseña anterior
    signedOut.emit('changed', user.id); // y corta el chat y los LIVE que sigan conectados
    // Aviso al dueño: si no fue él, se entera.
    const text = 'Se cambió la contraseña de tu cuenta de Ventigo y se cerraron las sesiones abiertas. Si no fuiste tú, recupera tu contraseña ahora y escríbenos.';
    this.mail.send(user.email, 'Cambiaste tu contraseña de Ventigo', `<p>${text}</p>`, text)
      .catch((e) => this.log.error(`No se avisó el cambio de contraseña a ${user.id}: ${e.message}`));
    return { message: 'Contraseña actualizada. Inicia sesión de nuevo.' };
  }

  // ---------- MFA (TOTP) ----------

  // Pide la contraseña: un token robado no basta para atar la cuenta a la app autenticadora de otro.
  async mfaSetup(userId: string, password: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.mfaEnabledAt) throw new ConflictException('MFA ya está activo');
    if (!user.emailVerifiedAt) throw new ForbiddenException({ code: 'EMAIL_NOT_VERIFIED', message: 'Verifica tu correo antes de activar la verificación en dos pasos' });
    if (!(await bcrypt.compare(password, user.passwordHash))) throw new BadRequestException('Contraseña incorrecta');
    const secret = newTotpSecret();
    await this.prisma.user.update({ where: { id: userId }, data: { mfaSecret: seal(secret, this.mfaKey()) } });
    const b32 = base32(secret);
    const label = encodeURIComponent(`Ventigo:${user.email}`);
    return { secret: b32, otpauthUrl: `otpauth://totp/${label}?secret=${b32}&issuer=Ventigo&digits=6&period=30` };
  }

  async mfaEnable(userId: string, code: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.mfaEnabledAt) throw new ConflictException('MFA ya está activo');
    if (!user.emailVerifiedAt) throw new ForbiddenException({ code: 'EMAIL_NOT_VERIFIED', message: 'Verifica tu correo antes de activar la verificación en dos pasos' });
    if (!user.mfaSecret || !verifyTotp(this.mfaSecretOf(user), code)) throw new BadRequestException('Código MFA incorrecto');
    await this.prisma.user.update({ where: { id: userId }, data: { mfaEnabledAt: new Date() } });
    await this.revokeAllTokens(userId); // las sesiones previas no tenían MFA
    const text = 'Se activó la verificación en dos pasos en tu cuenta de Ventigo. Si no fuiste tú, recupera tu contraseña y escríbenos.';
    this.mail.send(user.email, 'Activaste la verificación en dos pasos', `<p>${text}</p>`, text)
      .catch((e) => this.log.error(`No se avisó la activación de MFA a ${userId}: ${e.message}`));
    return this.issueTokens(userId, true);
  }

  private mfaKey(): string {
    const k = this.config.get<string>('MFA_ENCRYPTION_KEY');
    if (!k) throw new Error('MFA_ENCRYPTION_KEY no está configurada');
    return k;
  }

  private mfaSecretOf(user: User) {
    return unseal(user.mfaSecret!, this.mfaKey());
  }

  // ---------- Tokens ----------

  private async issueTokens(userId: string, mfa: boolean) {
    const payload = { sub: userId, mfa };
    const accessToken = this.jwtService.sign(payload, { secret: this.config.get('JWT_ACCESS_SECRET'), expiresIn: this.config.get('JWT_ACCESS_EXPIRY') || '15m' });
    // jwtid hace único cada token aunque se emitan dos para el mismo usuario en el mismo segundo.
    const refreshToken = this.jwtService.sign(payload, {
      secret: this.config.get('JWT_REFRESH_SECRET'),
      expiresIn: this.config.get('JWT_REFRESH_EXPIRY') || '7d',
      jwtid: randomUUID(),
    });
    const { exp } = this.jwtService.decode(refreshToken) as { exp: number };
    await this.prisma.userSession.create({ data: { userId, tokenHash: hash(refreshToken), mfa, expiresAt: new Date(exp * 1000) } });
    return { accessToken, refreshToken };
  }
}
