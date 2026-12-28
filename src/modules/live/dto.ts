import { ApiProperty } from '@nestjs/swagger';
import { LiveMode, Visibility } from '@prisma/client';
import { ArrayMaxSize, ArrayMinSize, Equals, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, Length, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { HOLD_CHOICES } from '../commerce/pricing';
import { MAX_COINS, MIN_LAUNCH, MIN_STAKE } from './challenges';

/** Quién vende en el LIVE: una tienda o, si tiene sucursales, una de ellas (sin branchId = todas). */
export class SellerDto {
  @IsString() @MaxLength(40) storeId: string;
  @IsOptional() @IsString() @MaxLength(40) branchId?: string | null;
}

export class SellersDto {
  @IsArray() @ArrayMinSize(1, { message: 'Deja al menos una tienda vendiendo' }) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => SellerDto) sellers: SellerDto[];
}

export class CreateLiveDto {
  @ApiProperty({ required: false, description: 'Programarlo en vez de abrirlo ya: entre 15 minutos y 30 días desde ahora' })
  @IsOptional() @IsISO8601({}, { message: 'Fecha inválida' }) scheduledAt?: string;
  @IsString() @Length(3, 80) title: string;
  @ApiProperty({ enum: LiveMode, description: 'SOCIAL: gratis, sin venta. COMMERCE: tienda aprobada y minutos' })
  @IsIn(Object.values(LiveMode)) mode: LiveMode;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
  @ApiProperty({ required: false, description: 'Miniatura: archivo subido con propósito «cover»' })
  @IsOptional() @IsString() @MaxLength(200) thumbnailPublicId?: string;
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
  @ApiProperty({ required: false, type: [SellerDto], description: 'LIVE de venta con varias tiendas o sucursales. La primera pone los minutos' })
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => SellerDto) sellers?: SellerDto[];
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
  @ApiProperty({ required: false, description: 'Quien mira puede lanzar retos con monedas' })
  @IsOptional() @IsBoolean() acceptsChallenges?: boolean;
}

export class LaunchDto {
  @ApiProperty({ example: 'Modela la casaca roja' })
  @IsString() @Length(5, 100, { message: 'El reto lleva de 5 a 100 letras' }) text: string;
  @IsInt() @Min(MIN_LAUNCH, { message: `Un reto empieza con ${MIN_LAUNCH} monedas` }) @Max(MAX_COINS) coins: number;
}

export class StakeDto {
  @IsInt() @Min(MIN_STAKE, { message: `Se suma desde ${MIN_STAKE} monedas` }) @Max(MAX_COINS) coins: number;
}

export class AcceptDto {
  @IsBoolean() accept: boolean;
}

export class FinishDto {
  @ApiProperty({ description: 'true = cumplido; false = me rindo (las monedas vuelven)' }) @IsBoolean() done: boolean;
}

export class StartChallengeDto {
  @IsString() @MaxLength(40) liveId: string;
}

class TierDto {
  @IsInt() @Min(1) @Max(1_000_000) viewers: number;
  @IsInt() @Min(1) @Max(5000) soles: number;
}

export class PlatformChallengeDto {
  @IsString() @Length(5, 100) title: string;
  @IsString() @Length(5, 500) description: string;
  @ApiProperty({ description: '1 básico, 2 intermedio (100 seguidores y nivel 2), 3 avanzado (1000 y nivel 4)' }) @IsInt() @Min(1) @Max(3) level: number;
  @ApiProperty({ type: [TierDto], description: 'Premio en soles según cuánta gente mire' })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(6) @ValidateNested({ each: true }) @Type(() => TierDto) tiers: TierDto[];
  @IsInt() @Min(1) @Max(1000) slots: number;
  @IsISO8601() endsAt: string;
}

export class ResolveChallengeDto {
  @ApiProperty({ description: 'true = anular: se quitan los puntos y vuelven las monedas' }) @IsBoolean() cancel: boolean;
  @IsString() @Length(3, 300) note: string;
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
  @ApiProperty({ required: false, description: 'Tienda que da el cupón, si en el LIVE venden varias. Sin ella, la primera' })
  @IsOptional() @IsString() @MaxLength(40) storeId?: string;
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
