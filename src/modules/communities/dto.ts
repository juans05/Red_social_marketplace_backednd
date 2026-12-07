import { EventKind, PostCategory } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsBoolean, IsEmail, IsISO8601, IsIn, IsInt, IsNumber, IsOptional, IsString, Length, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';

const PHONE = /^\+?\d{9,15}$/;

export class CommunityDto {
  @IsString() @Length(3, 60) name: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() @MaxLength(200) coverPublicId?: string;
}

// Gratis (price null) o de pago mensual; para cobrar hace falta Yape o Plin.
export class MembershipDto {
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(1) @Max(9999) price?: number | null;
  @IsOptional() @Matches(PHONE, { message: 'Número de Yape inválido' }) yapeNumber?: string | null;
  @IsOptional() @Matches(PHONE, { message: 'Número de Plin inválido' }) plinNumber?: string | null;
}

export class CommunityPaymentDto {
  @IsIn(['YAPE', 'PLIN']) method: 'YAPE' | 'PLIN';
  @IsString() @MaxLength(200) receiptPublicId: string;
  @IsOptional() @Matches(/^[\w-]{4,40}$/, { message: 'Código de operación inválido' }) operationCode?: string;
}

export class PaymentReviewDto {
  @IsBoolean() approve: boolean;
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}

export class ListQuery {
  @IsOptional() @IsString() @MaxLength(50) q?: string;
}

export class PostsQuery {
  @IsOptional() @IsIn(Object.values(PostCategory)) category?: PostCategory;
  @IsOptional() @IsString() @MaxLength(40) cursor?: string;
}

export class PostDto {
  @IsString() @Length(3, 120) title: string;
  @IsString() @Length(1, 5000) body: string;
  @IsOptional() @IsIn(Object.values(PostCategory)) category?: PostCategory;
  @IsOptional() @IsString() @MaxLength(200) imagePublicId?: string;
}

export class CommentDto {
  @IsString() @Length(1, 2000) body: string;
}

export class CourseDto {
  @IsString() @Length(3, 120) title: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
  @IsOptional() @IsInt() @Min(1) @Max(9) minLevel?: number;
  @IsOptional() @IsString() @MaxLength(200) coverPublicId?: string;
}

export class LessonDto {
  @IsString() @Length(3, 120) title: string;
  @IsOptional() @IsString() @MaxLength(5000) body?: string;
  @IsOptional() @IsString() @MaxLength(40) videoId?: string;
}

export class EventDto {
  @IsString() @Length(3, 120) title: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
  @IsIn(Object.values(EventKind)) kind: EventKind;
  @IsISO8601() startsAt: string;
  @IsOptional() @IsInt() @Min(15) @Max(600) durationMinutes?: number;
}

export class CulqiKeysDto {
  @IsString() @Matches(/^pk_(test|live)_\w{6,}$/, { message: 'Llave pública inválida' }) publicKey: string;
  @IsString() @Matches(/^sk_(test|live)_\w{6,}$/, { message: 'Llave secreta inválida' }) secretKey: string;
}

class Auth3dsDto {
  @IsOptional() @IsString() @MaxLength(10) eci?: string;
  @IsOptional() @IsString() @MaxLength(200) xid?: string;
  @IsOptional() @IsString() @MaxLength(200) cavv?: string;
  @IsOptional() @IsString() @MaxLength(20) protocolVersion?: string;
  @IsOptional() @IsString() @MaxLength(100) directoryServerTransactionId?: string;
}

export class CulqiChargeDto {
  @Matches(/^(tkn|ype)_\w{6,}$/, { message: 'Token de Culqi inválido' }) tokenId: string;
  @IsEmail() @MaxLength(200) email: string;
  @IsOptional() @IsString() @MaxLength(100) device?: string;
  @IsOptional() @ValidateNested() @Type(() => Auth3dsDto) auth3ds?: Auth3dsDto;
}
