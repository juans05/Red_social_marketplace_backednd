import { Body, Controller, Get, Header, Ip, Module, Param, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { UserRole, WithdrawalStatus } from '@prisma/client';
import { Equals, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { MediaModule } from '../media/media.module';
import { MailService } from '../mail/mail.service';
import { BANKS, PayoutsService } from './payouts.service';

class PayoutAccountDto {
  @ApiProperty({ description: 'Nombre completo como figura en el DNI' })
  @IsString() @MinLength(5) @MaxLength(120)
  fullName: string;

  @ApiProperty() @Matches(/^\d{8}$/, { message: 'El DNI tiene 8 dígitos' })
  dni: string;

  @ApiProperty({ enum: BANKS }) @IsIn(BANKS, { message: 'Elige tu banco de la lista' })
  bank: string;

  @ApiProperty({ description: 'Código de cuenta interbancario (CCI), 20 dígitos' })
  @Matches(/^\d{20}$/, { message: 'El CCI tiene 20 dígitos. Lo encuentras en la app de tu banco' })
  accountNumber: string;

  @ApiProperty({ required: false, description: 'Selfie con DNI subida con purpose kyc (obligatoria la primera vez)' })
  @IsOptional() @IsString() @MaxLength(200)
  selfiePublicId?: string;

  @ApiProperty({ description: 'Contraseña de Ventigo: una sesión abierta no basta para cambiar a dónde se paga' })
  @IsString() @MinLength(1) @MaxLength(128)
  password: string;

  @ApiProperty({ description: 'La cuenta está a mi nombre' })
  @Equals(true, { message: 'La cuenta debe estar a tu nombre' })
  holder: boolean;
}

class PayDto {
  @ApiProperty({ description: 'Número de operación de la transferencia' })
  @IsString() @MinLength(3) @MaxLength(40)
  operationNumber: string;
}

class RejectWithdrawalDto {
  @ApiProperty({ description: 'Motivo que verá quien pidió el retiro' })
  @IsString() @MinLength(5) @MaxLength(300)
  reason: string;
}

@ApiTags('Payouts')
@Controller('payouts/me')
@Auth()
class PayoutsController {
  constructor(private readonly payouts: PayoutsService) {}

  @Get()
  @ApiOperation({ summary: 'Mis ganancias: puntos disponibles y en espera, cuenta bancaria y retiros' })
  me(@CurrentUser('id') userId: string) {
    return this.payouts.me(userId);
  }

  @Put('account')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Registrar o cambiar la cuenta bancaria (a nombre propio) y la selfie con DNI' })
  account(@CurrentUser('id') userId: string, @Body() dto: PayoutAccountDto) {
    return this.payouts.saveAccount(userId, dto);
  }

  @Post('withdrawals')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Retirar todos los puntos disponibles (mínimo S/ 380); lo paga el equipo en 2 a 3 días hábiles' })
  request(@CurrentUser('id') userId: string) {
    return this.payouts.request(userId);
  }
}

@ApiTags('Admin')
@Controller('admin/withdrawals')
@Auth(UserRole.ADMIN)
class AdminWithdrawalsController {
  constructor(private readonly payouts: PayoutsService) {}

  @Get()
  @ApiOperation({ summary: 'Retiros por estado (por defecto los pedidos), con de quién vienen los regalos' })
  list(@Query('status') status?: string) {
    return this.payouts.adminList(Object.values(WithdrawalStatus).includes(status as WithdrawalStatus) ? (status as WithdrawalStatus) : undefined);
  }

  @Get(':id/selfie')
  @Header('Content-Type', 'image/jpeg')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Selfie con DNI del retiro (pasa por el servidor; cada vista queda auditada)' })
  async selfie(@CurrentUser('id') actorId: string, @Param('id') id: string, @Ip() ip: string) {
    return new StreamableFile(await this.payouts.selfie(actorId, id, ip));
  }

  @Post(':id/pay')
  @ApiOperation({ summary: 'Marcar pagado con el número de operación (auditado)' })
  pay(@CurrentUser('id') actorId: string, @Param('id') id: string, @Body() dto: PayDto, @Ip() ip: string) {
    return this.payouts.resolve(actorId, id, true, dto.operationNumber.trim(), ip);
  }

  @Post(':id/reject')
  @ApiOperation({ summary: 'Rechazar: los puntos vuelven al saldo (auditado)' })
  reject(@CurrentUser('id') actorId: string, @Param('id') id: string, @Body() dto: RejectWithdrawalDto, @Ip() ip: string) {
    return this.payouts.resolve(actorId, id, false, dto.reason.trim(), ip);
  }
}

@Module({
  imports: [MediaModule],
  controllers: [PayoutsController, AdminWithdrawalsController],
  providers: [PayoutsService, MailService],
  exports: [PayoutsService],
})
export class PayoutsModule {}
