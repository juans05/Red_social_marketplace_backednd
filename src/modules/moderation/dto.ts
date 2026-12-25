import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ReportReason, ReportTargetType } from '@prisma/client';
import { Type } from 'class-transformer';
import { Equals, IsBoolean, IsDefined, IsEmail, IsEnum, IsIn, IsOptional, IsString, IsUrl, MaxLength, MinLength, ValidateIf, ValidateNested } from 'class-validator';

// Datos mínimos de un aviso de retiro por derechos de autor (identidad, obra, contacto y declaraciones).
export class CopyrightClaimDto {
  @ApiProperty({ description: 'Nombre del titular o de su representante' })
  @IsString()
  @MinLength(3)
  @MaxLength(120)
  claimantName: string;

  @ApiProperty()
  @IsEmail()
  contactEmail: string;

  @ApiProperty({ description: 'Qué obra se infringe (canción, película, video, imagen…)' })
  @IsString()
  @MinLength(10)
  @MaxLength(1000)
  workDescription: string;

  @ApiPropertyOptional({ description: 'Dónde está publicada la obra original' })
  @IsOptional()
  @IsUrl({ protocols: ['https', 'http'], require_protocol: true })
  originalUrl?: string;

  @ApiProperty({ description: 'Soy el titular de los derechos o estoy autorizado a actuar en su nombre' })
  @Equals(true, { message: 'Debes ser el titular o su representante autorizado' })
  isRightsHolder: boolean;

  @ApiProperty({ description: 'Creo de buena fe que el uso no está autorizado y la información es exacta' })
  @Equals(true, { message: 'Debes declarar que la denuncia es de buena fe y exacta' })
  goodFaith: boolean;
}

export class CreateReportDto {
  // ponytail: USER y CHAT_MESSAGE (chat del LIVE) llegan con sus módulos.
  @ApiProperty({ enum: [ReportTargetType.VIDEO, ReportTargetType.DIRECT_MESSAGE, ReportTargetType.LIVE, ReportTargetType.PRODUCT, ReportTargetType.CHALLENGE] })
  @IsIn([ReportTargetType.VIDEO, ReportTargetType.DIRECT_MESSAGE, ReportTargetType.LIVE, ReportTargetType.PRODUCT, ReportTargetType.CHALLENGE], { message: 'Eso no se puede denunciar' })
  targetType: ReportTargetType;

  @ApiProperty()
  @IsString()
  @MaxLength(40)
  targetId: string;

  @ApiProperty({ enum: ReportReason })
  @IsEnum(ReportReason)
  reason: ReportReason;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  details?: string;

  // En un video es un aviso de retiro del titular. En un LIVE o un producto cualquiera puede avisar
  // (p. ej. música de fondo); si es el titular, puede adjuntar sus datos.
  @ApiPropertyOptional({ type: CopyrightClaimDto, description: 'Obligatorio si reason = COPYRIGHT sobre un VIDEO' })
  @ValidateIf((o) => (o.reason === ReportReason.COPYRIGHT && o.targetType === ReportTargetType.VIDEO) || o.copyrightClaim !== undefined)
  @IsDefined({ message: 'Para denunciar derechos de autor completa los datos del titular' })
  @ValidateNested()
  @Type(() => CopyrightClaimDto)
  copyrightClaim?: CopyrightClaimDto;
}

export class ApproveDto {
  @ApiPropertyOptional({ default: false, description: 'Aprobar limitado: visible en el perfil y para seguidores, fuera de Para ti y Explorar' })
  @IsOptional()
  @IsBoolean()
  limited?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ResolveReportDto {
  @ApiProperty({ description: 'true: cortar el LIVE o retirar el producto y sumar strike; false: descartar las denuncias' })
  @IsBoolean()
  remove: boolean;

  @ApiPropertyOptional({ enum: ReportReason })
  @ValidateIf((o) => o.remove === true)
  @IsEnum(ReportReason)
  reason?: ReportReason;

  @ApiPropertyOptional({ description: 'Motivo que verá el autor (obligatorio al retirar)' })
  @ValidateIf((o) => o.remove === true)
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  note?: string;
}

export class RejectDto {
  @ApiProperty({ enum: ReportReason })
  @IsEnum(ReportReason)
  reason: ReportReason;

  @ApiProperty({ description: 'Motivo que verá el autor' })
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  note: string;

  @ApiPropertyOptional({ default: true, description: 'Suma un strike al autor (3 en 90 días suspenden la cuenta)' })
  @IsOptional()
  @IsBoolean()
  strike?: boolean;
}
