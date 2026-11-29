import { Body, Controller, Get, Patch, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { UsersService } from './users.service';
import { UpdateUserDto } from './dto/update-user.dto';
import { PublicIdDto } from './dto/avatar.dto';

@ApiTags('Users')
@Controller('users')
@Auth()
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('me')
  @ApiOperation({ summary: 'Perfil del usuario autenticado' })
  getMe(@CurrentUser('id') userId: string) {
    return this.users.getMe(userId);
  }

  @Patch('me')
  @ApiOperation({ summary: 'Actualizar perfil' })
  updateMe(@CurrentUser('id') userId: string, @Body() dto: UpdateUserDto) {
    return this.users.updateMe(userId, dto);
  }

  @Put('me/avatar')
  @ApiOperation({ summary: 'Fijar avatar subido a Cloudinary (purpose=avatar). Se valida en Cloudinary y se borra el anterior' })
  setAvatar(@CurrentUser('id') userId: string, @Body() dto: PublicIdDto) {
    return this.users.setAvatar(userId, dto.publicId);
  }
}
