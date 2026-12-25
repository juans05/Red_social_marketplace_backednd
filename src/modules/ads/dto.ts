import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { HOURS, KINDS, Kind, MAX_CREATORS, MAX_DEPOSIT, MAX_PRICE, MIN_PRICE } from './ads.rules';

const price = { message: `El precio va de S/ ${MIN_PRICE} a S/ ${MAX_PRICE}, sin decimales` };

export class CampaignDto {
  @ApiProperty() @IsIn(KINDS) kind: Kind;
  @ApiProperty({ required: false, description: 'Que Ventigo busque: cuántos creadores' }) @IsOptional() @IsInt() @Min(1) @Max(MAX_CREATORS) auto?: number;
  @ApiProperty() @IsString() @Matches(/\S.{2,}/, { message: 'Escribe el nombre del producto' }) @MaxLength(80) productName: string;
  @ApiProperty() @IsString() @MinLength(10, { message: 'Cuenta qué debe decir (mínimo 10 letras)' }) @MaxLength(500) say: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(300) show?: string;
  @ApiProperty({ required: false }) @IsOptional() @IsString() @MaxLength(300) noSay?: string;
  @ApiProperty() @IsBoolean() sendsProduct: boolean;
  @ApiProperty() @IsArray() @ArrayMinSize(1, { message: 'Sube al menos una foto' }) @ArrayMaxSize(3) @IsString({ each: true }) @MaxLength(200, { each: true }) photoIds: string[];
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
