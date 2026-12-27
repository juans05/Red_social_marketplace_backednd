import { Body, Controller, Delete, HttpCode, Module, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PushService } from './push.service';

class PushTokenDto {
  @IsString() @MaxLength(4096) token!: string;
}

@ApiTags('Users')
@Controller('users/me/push-token')
@Auth()
class PushController {
  constructor(private readonly push: PushService) {}

  @Put()
  @ApiOperation({ summary: 'Registrar el token de Firebase de este teléfono para recibir notificaciones push' })
  register(@CurrentUser('id') me: string, @Body() dto: PushTokenDto) {
    return this.push.register(me, dto.token);
  }

  @Delete()
  @HttpCode(200)
  @ApiOperation({ summary: 'Dejar de mandar push a este teléfono (al cerrar sesión)' })
  unregister(@CurrentUser('id') me: string, @Body() dto: PushTokenDto) {
    return this.push.unregister(me, dto.token);
  }
}

@Module({ controllers: [PushController], providers: [PushService], exports: [PushService] })
export class PushModule {}
