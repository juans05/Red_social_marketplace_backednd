import { ApiProperty } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { ArrayUnique, IsArray, IsEnum, IsString, Length } from 'class-validator';

export class SetRolesDto {
  @ApiProperty({ enum: UserRole, isArray: true, example: [UserRole.CREATOR] })
  @IsArray()
  @ArrayUnique()
  @IsEnum(UserRole, { each: true })
  roles: UserRole[];

  // RF-012: toda acción administrativa lleva motivo y queda auditada.
  @ApiProperty({ example: 'Vendedor verificado por soporte' })
  @IsString()
  @Length(5, 300)
  reason: string;
}
