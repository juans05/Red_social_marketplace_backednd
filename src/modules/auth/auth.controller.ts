import { Controller, Post, Body, Get, HttpCode, HttpStatus, Query, Ip } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './auth.service';
import { RegisterDto, USERNAME } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { CodeDto, ForgotPasswordDto, PasswordDto, ResetPasswordDto } from './dto/codes.dto';
import { Auth } from './decorators/auth.decorator';
import { CurrentUser } from './decorators/current-user.decorator';
import { AuthUser } from './strategies/jwt.strategy';

// Fuerza bruta / abuso de OTP: mucho más estricto que el límite global (TC-AUTH-002).
const STRICT = { default: { limit: 5, ttl: 60_000 } };

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(private authService: AuthService) {}

  @Post('register')
  @Throttle(STRICT)
  @ApiOperation({ summary: 'Crear cuenta (envía código de verificación al correo)' })
  register(@Body() dto: RegisterDto, @Ip() ip: string) {
    return this.authService.register(dto, ip);
  }

  @Get('username-available')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: '¿El usuario tiene formato válido y está libre? (al escribirlo en el registro)' })
  async usernameAvailable(@Query('username') username = '') {
    return { available: USERNAME.test(username) && !(await this.authService.usernameTaken(username)) };
  }

  @Post('login')
  @Throttle(STRICT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Iniciar sesión. Con MFA activo exige twoFactorCode (401 code=MFA_REQUIRED)' })
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }

  @Post('refresh')
  @Throttle(STRICT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Renovar tokens (rota el refresh token)' })
  refresh(@Body() dto: RefreshTokenDto) {
    return this.authService.refresh(dto);
  }

  @Post('logout')
  @Auth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cerrar sesión' })
  async logout(@CurrentUser('id') userId: string, @Body() dto: RefreshTokenDto) {
    await this.authService.logout(userId, dto.refreshToken);
    return { message: 'Logged out successfully' };
  }

  @Post('logout-all')
  @Auth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cerrar sesión en todos los dispositivos, incluido este' })
  async logoutAll(@CurrentUser('id') userId: string) {
    await this.authService.logoutAll(userId);
    return { message: 'Se cerró la sesión en todos los dispositivos' };
  }

  @Get('me')
  @Auth()
  @ApiOperation({ summary: 'Usuario actual' })
  me(@CurrentUser() user: AuthUser) {
    return user;
  }

  @Post('verify-email')
  @Auth()
  @Throttle(STRICT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verificar el correo con el código de 6 dígitos' })
  verifyEmail(@CurrentUser('id') userId: string, @Body() dto: CodeDto) {
    return this.authService.verifyEmail(userId, dto.code);
  }

  @Post('verify-email/resend')
  @Auth()
  @Throttle(STRICT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reenviar el código de verificación' })
  resendVerification(@CurrentUser('id') userId: string) {
    return this.authService.resendVerification(userId);
  }

  @Post('forgot-password')
  @Throttle(STRICT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Enviar código de recuperación (misma respuesta exista o no el correo)' })
  forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.authService.forgotPassword(dto.email);
  }

  @Post('reset-password')
  @Throttle(STRICT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Nueva contraseña con el código; cierra todas las sesiones' })
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.authService.resetPassword(dto);
  }

  @Post('mfa/setup')
  @Auth()
  @Throttle(STRICT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Generar secreto TOTP (escanear otpauthUrl en la app autenticadora)' })
  mfaSetup(@CurrentUser('id') userId: string, @Body() dto: PasswordDto) {
    return this.authService.mfaSetup(userId, dto.password);
  }

  @Post('mfa/enable')
  @Auth()
  @Throttle(STRICT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirmar MFA con un código; devuelve tokens nuevos con MFA' })
  mfaEnable(@CurrentUser('id') userId: string, @Body() dto: CodeDto) {
    return this.authService.mfaEnable(userId, dto.code);
  }
}
