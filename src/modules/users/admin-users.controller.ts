import { Body, Controller, Ip, Param, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { UsersService } from './users.service';
import { SetRolesDto } from './dto/set-roles.dto';

@ApiTags('Admin')
@Controller('admin/users')
@Auth(UserRole.ADMIN)
export class AdminUsersController {
  constructor(private readonly users: UsersService) {}

  @Put(':id/roles')
  @ApiOperation({ summary: 'Reemplazar los roles de un usuario (auditado; VIEWER siempre se conserva)' })
  setRoles(@CurrentUser('id') actorId: string, @Param('id') id: string, @Body() dto: SetRolesDto, @Ip() ip: string) {
    return this.users.setRoles(actorId, id, dto, ip);
  }
}
