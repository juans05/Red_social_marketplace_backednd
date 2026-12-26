import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { HOURS, KINDS, Kind, MAX_CREATORS, MAX_DEPOSIT, MAX_PRICE, MAX_PROMO, MAX_TIMES, MIN_PRICE, MIN_PROMO, OBJECTIVES } from './ads.rules';

const price = { message: `El precio va de S/ ${MIN_PRICE} a S/ ${MAX_PRICE}, sin decimales` };

export class CampaignDto {
  @ApiProperty() @IsIn(KINDS) kind: Kind;
  @ApiProperty({ required: false, description: 'Que Ventigo busque: cuántos creadores' }) @IsOptional() @IsInt() @Min(1) @Max(MAX_CREATORS) auto?: number;
  @ApiProperty() @IsString() @MaxLength(40) productId: string;
  @ApiProperty({ required: false }) @IsOptional() @IsInt() @Min(1) @Max(MAX_TIMES) times?: number;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(40) niche?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsIn(OBJECTIVES) objective?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsBoolean() perView?: boolean;
  @ApiProperty() @IsString() @MinLength(10, { message: 'Cuenta qué debe decir (mínimo 10 letras)' }) @MaxLength(500) say: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(300) show?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(300) noSay?: string;
  @ApiProperty() @IsBoolean() sendsProduct: boolean;
  @ApiProperty({ required: false, description: 'Sin fotos se usan las del producto' }) @IsOptional() @IsArray() @ArrayMaxSize(3) @IsString({ each: true }) @MaxLength(200, { each: true }) photoIds?: string[];
  @ApiProperty() @IsIn(HOURS) liveHours: number;
  @ApiProperty() @IsInt(price) @Min(MIN_PRICE, price) @Max(MAX_PRICE, price) price: number;
  @ApiProperty({ required: false }) @IsOptional() @IsArray() @ArrayMaxSize(MAX_CREATORS) @IsString({ each: true }) creatorIds?: string[];
}

export class AnswerDto {
  @ApiProperty() @IsIn(['ACCEPT', 'COUNTER', 'REJECT']) action: 'ACCEPT' | 'COUNTER' | 'REJECT';
  @ApiProperty({ required: false }) @IsOptional() @IsInt(price) @Min(MIN_PRICE, price) @Max(MAX_PRICE, price) price?: number;
  @ApiProperty({ required: false }) @IsOptional() @IsISO8601() liveAt?: string;
}

export class DeliverDto {
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(40) videoId?: string;
}

export class ReviewDto {
  @ApiProperty() @IsBoolean() ok: boolean;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(300) reason?: string;
}

export class ResolveDto {
  @ApiProperty() @IsBoolean() pay: boolean;
}

export class DecideDto {
  @ApiProperty() @IsBoolean() accept: boolean;
}

export class DepositDto {
  @ApiProperty() @IsInt({ message: 'El monto va en soles, sin decimales' }) @Min(1, { message: 'El monto debe ser mayor que cero' }) @Max(MAX_DEPOSIT) amount: number;
  @ApiProperty() @IsString() @MaxLength(200) receiptPublicId: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(40) offerId?: string;
}

export class RejectDepositDto {
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(300) reason: string;
}

export class ChangesDto {
  @ApiProperty() @IsString() @MinLength(10, { message: 'Cuenta qué cambiar (mínimo 10 letras)' }) @MaxLength(300) note: string;
}

export class SettingsDto {
  @ApiProperty() @IsInt() @Min(1) @Max(3) maxActive: number;
  @ApiProperty() @IsBoolean() receiving: boolean;
  @ApiProperty() @IsBoolean() autoAds: boolean;
}

export class RefundDto {
  @ApiProperty() @IsInt({ message: 'El monto va en soles, sin decimales' }) @Min(1, { message: 'El monto debe ser mayor que cero' }) @Max(MAX_DEPOSIT) amount: number;
  @ApiProperty() @IsString() @Matches(/\S{2,}/, { message: 'Escribe el banco' }) @MaxLength(40) bank: string;
  @ApiProperty() @Matches(/^[0-9 -]{8,30}$/, { message: 'La cuenta o CCI son solo números (8 a 30)' }) account: string;
  @ApiProperty() @IsString() @Matches(/\S.{2,}/, { message: 'Escribe a nombre de quién está la cuenta' }) @MaxLength(80) holder: string;
}

export class ReviewRefundDto {
  @ApiProperty() @IsBoolean() ok: boolean;
  @ApiProperty() @IsString() @MinLength(3, { message: 'Escribe el N.º de operación o el motivo' }) @MaxLength(80) operation: string;
}

export class PromoDto {
  @ApiProperty() @IsString() @MaxLength(40) productId: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(40) videoId?: string;
  @ApiProperty() @IsInt({ message: 'El tope va en soles, sin decimales' }) @Min(MIN_PROMO, { message: `Mínimo S/ ${MIN_PROMO}` }) @Max(MAX_PROMO) budget: number;
  @ApiProperty() @IsBoolean() inShorts: boolean;
  @ApiProperty() @IsBoolean() inSearch: boolean;
  @ApiProperty() @IsBoolean() inLive: boolean;
}
