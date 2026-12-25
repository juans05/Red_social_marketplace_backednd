import { Body, Controller, Get, Header, HttpCode, Module, Param, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsInt } from 'class-validator';
import { Request } from 'express';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { CulqiChargeDto } from '../communities/dto';
import { MailService } from '../mail/mail.service';
import { CoinsService } from './coins.service';

class CoinCheckoutDto {
  @ApiProperty({ description: 'Monedas del paquete: 70, 350, 1400 o 7000' }) @IsInt() coins: number;
}

const base = (req: Request) => `${req.protocol}://${req.get('host')}/api/v1`;

// Compra de monedas con la cuenta Culqi de Ventigo. Solo la usa la web (apps/web/monedas).
@ApiTags('Monedas')
@Controller()
class CoinsController {
  constructor(private readonly coins: CoinsService) {}

  @Get('coins') @Auth()
  mine(@CurrentUser('id') userId: string) {
    return this.coins.mine(userId);
  }

  @Post('coins/checkout') @Auth() @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'URL de la página de pago (30 min) para un paquete' })
  checkout(@CurrentUser('id') userId: string, @Body() dto: CoinCheckoutDto, @Req() req: Request) {
    return this.coins.checkout(userId, dto.coins, base(req));
  }

  // Igual que pay/culqi: la autoriza el token firmado de la URL y Culqi carga sus propios scripts.
  @Get('pay/coins/:token')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Content-Security-Policy', "frame-ancestors 'none'")
  @Header('Cache-Control', 'no-store')
  page(@Param('token') token: string, @Req() req: Request) {
    return this.coins.page(token, `${base(req)}/pay/coins/${token}`);
  }

  @Post('pay/coins/:token/charge') @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  charge(@Param('token') token: string, @Body() dto: CulqiChargeDto) {
    return this.coins.charge(token, dto);
  }
}

@Module({ controllers: [CoinsController], providers: [CoinsService, MailService] })
export class CoinsModule {}
