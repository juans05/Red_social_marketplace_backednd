import { ApiProperty } from '@nestjs/swagger';
import { LiveMode, Visibility } from '@prisma/client';
import { ArrayMaxSize, ArrayMinSize, Equals, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import { Transform } from 'class-transformer';
import { HOLD_CHOICES } from '../commerce/pricing';

export class CreateLiveDto {
  @IsString() @Length(3, 80) title: string;
  @ApiProperty({ enum: LiveMode, description: 'SOCIAL: gratis, sin venta. COMMERCE: tienda aprobada y minutos' })
  @IsIn(Object.values(LiveMode)) mode: LiveMode;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
  @ApiProperty({
    enum: [Visibility.PUBLIC, Visibility.FRIENDS, Visibility.CLOSE_FRIENDS], required: false,
    description: 'PUBLIC: comunidad (todos). FRIENDS: quienes se siguen mutuamente contigo. CLOSE_FRIENDS: tu lista de súper amigos. Los dos últimos solo en LIVE social',
  })
  @IsOptional() @IsIn([Visibility.PUBLIC, Visibility.FRIENDS, Visibility.CLOSE_FRIENDS]) visibility?: Visibility;
  // Opcional para no romper versiones viejas de la app; las que muestran el aviso lo envían.
  @ApiProperty({ required: false, description: 'Quien transmite vio el aviso de normas (sin música ajena) antes de empezar' })
  @IsOptional() @Equals(true) rulesAccepted?: boolean;
  @ApiProperty({ required: false, description: 'LIVE de venta: con qué tienda (la propia o una donde presenta). Sin él, la primera propia' })
  @IsOptional() @IsString() @MaxLength(40) storeId?: string;
}

export class LiveQuery {
  @IsOptional() @IsIn(Object.values(LiveMode)) mode?: LiveMode;
}

export class ProductRefDto {
  @IsString() @MaxLength(40) productId: string;
  @IsOptional() @IsString() @MaxLength(70) option?: string;
}

/** Opciones del LIVE que elige quien transmite. Solo se cambia lo que se envía. */
export class LiveSettingsDto {
  @ApiProperty({ required: false, description: 'Separar escribiendo «lo quiero», «mío», «separo» o el número del producto' })
  @IsOptional() @IsBoolean() commentToHold?: boolean;
  @ApiProperty({ required: false, description: 'Palabra clave para separar en este LIVE («la llevo», «yo»…). Vacía = «lo quiero», «mío» y «separo»' })
  @IsOptional() @IsString() @Transform(({ value }) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value))
  @Matches(/^[\p{L} ]{0,20}$/u, { message: 'La palabra clave solo puede tener letras (hasta 20)' })
  keyword?: string;
  @ApiProperty({ required: false, description: 'Avisar a todos «Alguien separó…» (sin nombre)' })
  @IsOptional() @IsBoolean() announce?: boolean;
  @ApiProperty({ required: false, description: 'Comentarios sobre el video para quien mira (apagado: detrás de un botón)' })
  @IsOptional() @IsBoolean() showChat?: boolean;
  @ApiProperty({ required: false, description: 'Lista de quién separó encima del video de quien transmite' })
  @IsOptional() @IsBoolean() showHolds?: boolean;
  @ApiProperty({ required: false, description: 'Yapa: cuántos pedidos del LIVE hacen falta para el premio. 0 = sin yapa' })
  @IsOptional() @IsInt() @Min(0) @Max(999) yapaGoal?: number;
  @ApiProperty({ required: false, enum: HOLD_CHOICES, description: 'Minutos que se guarda lo separado en este LIVE (30 si no se elige)' })
  @IsOptional() @IsIn(HOLD_CHOICES as unknown as number[], { message: 'Elige 10, 15 o 30 minutos, 1 hora, 2 horas o 24 horas' }) holdMinutes?: number;
  @ApiProperty({ required: false, description: 'Yapa: lo que la tienda regala al llegar a la meta («un scrunchie en cada pedido», «canto un vals»)' })
  @IsOptional() @IsString() @Transform(({ value }) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value)) @MaxLength(80)
  yapaPrize?: string;
}

export class OfferDto {
  @IsString() @MaxLength(40) productId: string;
  @IsInt() @Min(5) @Max(70) percent: number;
  @ApiProperty({ enum: [1, 3, 5] }) @IsIn([1, 3, 5]) minutes: number;
  @IsInt() @Min(1) @Max(500) units: number;
}

export class GameDto {
  @IsString() @Length(5, 140) question: string;
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(4) @IsString({ each: true }) @Length(1, 40, { each: true }) options: string[];
  @IsInt() @Min(0) @Max(3) correctIndex: number;
  @ApiProperty({ description: 'Descuento del cupón para quienes acierten (lo asume la tienda)' })
  @IsInt() @Min(5) @Max(50) prizePercent: number;
}

export class AnswerDto {
  @IsInt() @Min(0) @Max(3) choice: number;
}

export class GrantCreditsDto {
  @IsString() @MaxLength(40) userId: string;
  @IsInt() @Min(-360000) @Max(360000) seconds: number;
  @IsString() @Length(3, 300) note: string;
}

export class GiftDto {
  @IsString() @MaxLength(20) giftId: string;
  @ApiProperty({ enum: [1, 5, 10] }) @IsIn([1, 5, 10]) count: number;
}

export class AdjustCoinsDto {
  @IsString() @Length(1, 31) username: string;
  @IsInt() @Min(-100000) @Max(100000) coins: number;
  @IsString() @Length(3, 300) note: string;
}
