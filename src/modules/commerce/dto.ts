import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OrderStatus, PaymentMethod, ProductStatus, VerificationStatus } from '@prisma/client';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Length, Matches, Max, MaxLength, Min,
} from 'class-validator';

const PHONE = /^\+?\d{9,15}$/; // celular peruano (9 dígitos) o con código de país

export class StoreDto {
  @IsString() @Length(2, 60) name: string;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
  @ApiPropertyOptional({ description: 'Número de WhatsApp para coordinar la entrega' })
  @IsOptional() @Matches(PHONE, { message: 'Número de WhatsApp inválido' }) whatsappNumber?: string;
  @ApiPropertyOptional({ description: 'Celular donde la tienda recibe Yape (el pago va directo a la tienda)' })
  @IsOptional() @Matches(PHONE, { message: 'Número de Yape inválido' }) yapeNumber?: string;
  @IsOptional() @Matches(PHONE, { message: 'Número de Plin inválido' }) plinNumber?: string;
}

export class ProductDto {
  @IsString() @Length(2, 80) title: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
  @ApiProperty({ example: '89.90', description: 'Precio en soles con hasta 2 decimales' })
  @Matches(/^\d{1,7}(\.\d{1,2})?$/, { message: 'Precio inválido' }) price: string;
  @IsInt() @Min(0) @Max(10000) stock: number;
  @ApiPropertyOptional({ example: ['S', 'M', 'L'], description: 'Tallas o variantes; el comprador elige una al separar' })
  @IsOptional() @IsArray() @ArrayMaxSize(12) @IsString({ each: true }) @Length(1, 20, { each: true }) options?: string[];
  @ApiPropertyOptional({ description: 'public_id de fotos subidas con purpose=product (reemplazan las anteriores)' })
  @IsOptional() @IsArray() @ArrayMaxSize(6) @IsString({ each: true }) @MaxLength(200, { each: true }) imagePublicIds?: string[];
  @IsOptional() @IsIn(Object.values(ProductStatus)) status?: ProductStatus;
}

export class UpdateProductDto {
  @IsOptional() @IsString() @Length(2, 80) title?: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
  @IsOptional() @Matches(/^\d{1,7}(\.\d{1,2})?$/, { message: 'Precio inválido' }) price?: string;
  @IsOptional() @IsInt() @Min(0) @Max(10000) stock?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(12) @IsString({ each: true }) @Length(1, 20, { each: true }) options?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(6) @IsString({ each: true }) @MaxLength(200, { each: true }) imagePublicIds?: string[];
  @IsOptional() @IsIn(Object.values(ProductStatus)) status?: ProductStatus;
}

export class HoldDto {
  @IsString() @MaxLength(40) productId: string;
  @IsOptional() @IsString() @MaxLength(20) option?: string;
  @ApiPropertyOptional({ description: 'LIVE desde donde se separa: aplica la oferta relámpago vigente' })
  @IsOptional() @IsString() @MaxLength(40) liveSessionId?: string;
}

export class CheckoutDto {
  @IsString() @MaxLength(40) storeId: string;
  @ApiProperty({ enum: [PaymentMethod.YAPE, PaymentMethod.PLIN] })
  @IsIn([PaymentMethod.YAPE, PaymentMethod.PLIN]) method: PaymentMethod;
  @ApiProperty({ description: 'Clave única por intento de pago (doble toque = mismo pedido)' })
  @Matches(/^[\w-]{16,64}$/) idempotencyKey: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

export class ReceiptDto {
  @ApiProperty({ description: 'public_id de la captura subida con purpose=receipt' })
  @IsString() @MaxLength(200) receiptPublicId: string;
  @ApiPropertyOptional({ description: 'Número de operación que muestra Yape/Plin' })
  @IsOptional() @Matches(/^[\w-]{4,30}$/) operationCode?: string;
}

export class ReviewPaymentDto {
  @IsBoolean() approve: boolean;
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}

export class OrdersQuery {
  @IsOptional() @IsIn(Object.values(OrderStatus)) status?: OrderStatus;
}

export class VerificationDto {
  @IsIn(Object.values(VerificationStatus)) status: VerificationStatus;
  @IsString() @Length(3, 300) reason: string;
}
