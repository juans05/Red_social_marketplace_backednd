import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { DeliveryMethod, OrderStatus, PaymentMethod, ProductStatus, StoreRole, VerificationStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsDefined, IsIn, IsInt, IsNumber, IsOptional, IsString, Length, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested,
} from 'class-validator';
import { AUTO_FAQS, MAX_FAQS, TAP_KINDS } from './store-page';

const PHONE = /^\+?\d{9,15}$/; // celular peruano (9 dígitos) o con código de país
const FEE = /^\d{1,4}(\.\d{1,2})?$/; // soles; "0" = gratis

const clean = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') || null : value);
const digits = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.replace(/[\s-]/g, '') || null : value);

/** Opcional, pero si viene no puede ser null (la columna no lo acepta). */
const NotNull = () => ValidateIf((_, v) => v !== undefined);

/** Dónde cobra la empresa o una sucursal. Ausente = no cambia; null = se quita. */
class PayFieldsDto {
  @IsOptional() @Transform(digits) @Matches(PHONE, { message: 'Número de Yape inválido' }) yapeNumber?: string | null;
  @ApiPropertyOptional({ description: 'A nombre de quién está el Yape: quien compra lo compara antes de pagar' })
  @IsOptional() @Transform(clean) @IsString() @MaxLength(80) yapeName?: string | null;
  @IsOptional() @Transform(digits) @Matches(PHONE, { message: 'Número de Plin inválido' }) plinNumber?: string | null;
  @IsOptional() @Transform(clean) @IsString() @MaxLength(80) plinName?: string | null;
  @ApiPropertyOptional({ example: 'BCP' }) @IsOptional() @Transform(clean) @IsString() @MaxLength(40) bankName?: string | null;
  @ApiPropertyOptional({ description: 'Número de cuenta o CCI' })
  @IsOptional() @Transform(digits) @Matches(/^\d{10,20}$/, { message: 'La cuenta o CCI debe tener de 10 a 20 números' }) bankAccount?: string | null;
  @IsOptional() @Transform(clean) @IsString() @MaxLength(80) bankHolder?: string | null;
}

export class PaymentsDto extends PayFieldsDto {
  @ApiPropertyOptional({ description: 'true: cada sucursal cobra con lo suyo. false: un solo cobro para toda la empresa' })
  @NotNull() @IsBoolean() branchPayments?: boolean;
}

class BranchFieldsDto extends PayFieldsDto {
  @IsOptional() @Matches(PHONE, { message: 'Número de WhatsApp inválido' }) whatsappNumber?: string | null;
  @IsOptional() @Transform(clean) @IsString() @MaxLength(200) pickupAddress?: string | null;
  @IsOptional() @Matches(FEE, { message: 'Costo de delivery inválido' }) deliveryFee?: string | null;
  @IsOptional() @Transform(clean) @IsString() @MaxLength(120) deliveryArea?: string | null;
  @IsOptional() @Matches(FEE, { message: 'Costo de envío inválido' }) shippingFee?: string | null;
  @IsOptional() @Transform(clean) @IsString() @MaxLength(80) hours?: string | null;
  @ApiPropertyOptional({ description: 'Descuento a todo en los días elegidos. 0 = sin descuento' })
  @NotNull() @IsInt() @Min(0) @Max(70) discountPercent?: number;
  @ApiPropertyOptional({ example: [5], description: '0 = lunes … 6 = domingo; vacío = todos los días' })
  @NotNull() @IsArray() @ArrayMaxSize(7) @ArrayUnique() @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true }) discountDays?: number[];
  @IsOptional() @Transform(digits) @Matches(/^[A-Za-z0-9]{3,20}$/, { message: 'El cupón lleva de 3 a 20 letras o números' }) couponCode?: string | null;
  @IsOptional() @Matches(FEE, { message: 'Monto del cupón inválido' }) couponAmount?: string | null;
  @IsOptional() @Matches(FEE, { message: 'Compra mínima inválida' }) couponMin?: string | null;
}

export class UpdateBranchDto extends BranchFieldsDto {
  @NotNull() @Transform(clean) @IsString({ message: 'Escribe el nombre de la sucursal' }) @Length(2, 60) name?: string;
}

export class CreateBranchDto extends BranchFieldsDto {
  @Transform(clean) @IsString({ message: 'Escribe el nombre de la sucursal' }) @Length(2, 60) name: string;
}

export class StoreDto {
  @IsString() @Length(2, 60) name: string;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
  @IsOptional() @IsString() @MaxLength(60) district?: string | null;
  @ApiPropertyOptional({ description: 'Número de WhatsApp para coordinar la entrega' })
  @IsOptional() @Matches(PHONE, { message: 'Número de WhatsApp inválido' }) whatsappNumber?: string;
  @ApiPropertyOptional({ description: 'Celular donde la tienda recibe Yape (el pago va directo a la tienda)' })
  @IsOptional() @Matches(PHONE, { message: 'Número de Yape inválido' }) yapeNumber?: string;
  @IsOptional() @Matches(PHONE, { message: 'Número de Plin inválido' }) plinNumber?: string;
  @IsOptional() @IsString() @MaxLength(200) pickupAddress?: string | null;
  @IsOptional() @Matches(FEE, { message: 'Costo de delivery inválido' }) deliveryFee?: string | null;
  @IsOptional() @IsString() @MaxLength(120) deliveryArea?: string | null;
  @IsOptional() @Matches(FEE, { message: 'Costo de envío inválido' }) shippingFee?: string | null;
}

// Apariencia de la página de la tienda. Ausente = no cambia; null = se quita.
export class AppearanceDto {
  @ApiPropertyOptional({ description: 'public_id de una foto subida con purpose=avatar; null quita el logo' })
  @IsOptional() @IsString() @MaxLength(200) logoPublicId?: string | null;
  @ApiPropertyOptional({ description: 'public_id de una foto subida con purpose=cover; null quita la portada' })
  @IsOptional() @IsString() @MaxLength(200) coverPublicId?: string | null;
  @ApiPropertyOptional({ example: '#7C3AED', description: 'Se oscurece si la letra blanca no se lee; la respuesta trae el color guardado' })
  @IsOptional() @Matches(/^#[0-9A-Fa-f]{6}$/, { message: 'Color inválido: usa el formato #RRGGBB' }) themeColor?: string | null;
  @ApiPropertyOptional({ description: 'Hasta 3 productos de la tienda, en orden' })
  @IsOptional() @IsArray() @ArrayMaxSize(3, { message: 'Puedes destacar hasta 3 productos' }) @ArrayUnique() @IsString({ each: true }) @MaxLength(40, { each: true }) featuredProductIds?: string[];
}

class ShowDto {
  @IsBoolean() badges: boolean;
  @IsBoolean() live: boolean;
  @IsBoolean() featured: boolean;
  @IsBoolean() faq: boolean;
  @IsBoolean() hours: boolean;
  @IsBoolean() followers: boolean;
  @IsBoolean() owner: boolean;
}
class HoursDto {
  @ApiProperty({ example: [0, 1, 2, 3, 4, 5], description: '0 = lunes … 6 = domingo' })
  @IsArray() @ArrayMaxSize(7) @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true }) days: number[];
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Hora inválida' }) open: string;
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Hora inválida' }) close: string;
}
class FaqDto {
  @Transform(clean) @IsString({ message: 'Escribe la pregunta' }) @MaxLength(60) q: string;
  @Transform(clean) @IsString({ message: 'Escribe la respuesta' }) @MaxLength(200) a: string;
}
class TabsDto {
  @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) @MaxLength(30, { each: true }) order: string[];
  @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) @MaxLength(30, { each: true }) hidden: string[];
}

// Información de la página de la tienda: se manda completa cada vez.
export class StoreProfileDto {
  @ValidateNested() @Type(() => ShowDto) @IsDefined() show: ShowDto;
  @IsOptional() @ValidateNested() @Type(() => HoursDto) hours?: HoursDto | null;
  @IsOptional() @Transform(clean) @IsString() @MaxLength(200) returns?: string | null;
  @IsArray() @IsIn(AUTO_FAQS as unknown as string[], { each: true }) faqOff: string[];
  @IsArray() @ArrayMaxSize(MAX_FAQS, { message: `Puedes tener hasta ${MAX_FAQS} preguntas` }) @ValidateNested({ each: true }) @Type(() => FaqDto) faqs: FaqDto[];
  @ValidateNested() @Type(() => TabsDto) @IsDefined() tabs: TabsDto;
  @IsOptional() @Transform(clean) @IsString() @MaxLength(160) waTemplate?: string | null;
}

export class TapDto {
  @IsIn(TAP_KINDS) kind: string;
}

export class VariantGroupDto {
  @ApiProperty({ example: 'Color' }) @IsString() @Length(1, 20) name: string;
  @ApiProperty({ example: ['Rojo', 'Azul'] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(12) @IsString({ each: true }) @Length(1, 20, { each: true }) values: string[];
}

export class BranchStockDto {
  @IsString() @MaxLength(40) branchId: string;
  @ApiPropertyOptional({ example: 'Rojo / M', description: 'Combinación; sin ella, producto sin variantes' })
  @IsOptional() @IsString() @MaxLength(70) label?: string;
  @IsInt() @Min(0) @Max(10000) stock: number;
}

export class VariantStockDto {
  @ApiProperty({ example: 'Rojo / M' }) @IsString() @Length(1, 70) label: string;
  @IsInt() @Min(0) @Max(10000) stock: number;
}

// Comunes a crear y editar: variantes con stock propio y fotos en orden.
class ProductExtrasDto {
  @ApiPropertyOptional({ type: [VariantGroupDto], description: 'Hasta 3 grupos (Color, Talla…). [] quita las variantes. Con variantes, stock y options se calculan' })
  @IsOptional() @IsArray() @ArrayMaxSize(3) @ValidateNested({ each: true }) @Type(() => VariantGroupDto) variantGroups?: VariantGroupDto[];
  @ApiPropertyOptional({ type: [VariantStockDto], description: 'Stock de cada combinación; la que falte queda en 0' })
  @IsOptional() @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => VariantStockDto) variants?: VariantStockDto[];
  @ApiPropertyOptional({ type: [BranchStockDto], description: 'Empresa con sucursales: stock de cada una. Solo cambia lo que se envía; los totales se calculan' })
  @IsOptional() @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => BranchStockDto) branchStock?: BranchStockDto[];
  @ApiPropertyOptional({ description: 'Fotos en orden (la primera es la portada): URL de una foto actual del producto o public_id de una nueva' })
  @IsOptional() @IsArray() @ArrayMaxSize(6) @IsString({ each: true }) @MaxLength(300, { each: true }) photos?: string[];
  @ApiPropertyOptional({ example: 'Casacas', description: 'Pestaña en la página de la tienda; null la quita' })
  @IsOptional() @Transform(clean) @IsString() @MaxLength(30, { message: 'La pestaña puede tener hasta 30 letras' }) collection?: string | null;
  @ApiPropertyOptional({ description: 'id de GET /categories; null la quita' })
  @IsOptional() @IsString() @MaxLength(40) categoryId?: string | null;
}

export class ProductDto extends ProductExtrasDto {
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

export class UpdateProductDto extends ProductExtrasDto {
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
  @IsOptional() @IsString() @MaxLength(70) option?: string;
  @ApiPropertyOptional({ description: 'LIVE desde donde se separa: aplica la oferta relámpago vigente' })
  @IsOptional() @IsString() @MaxLength(40) liveSessionId?: string;
  @ApiPropertyOptional({ description: 'Sucursal de donde sale. Sin ella, la primera que tenga stock' })
  @IsOptional() @IsString() @MaxLength(40) branchId?: string;
}

export class AddressDto {
  @IsString() @Length(2, 80) name: string;
  @Transform(digits) @Matches(PHONE, { message: 'Celular inválido' }) phone: string;
  @IsString() @Length(5, 200) line: string;
  // Con ubigeo, distrito y ciudad salen del código. Sin él es una app anterior, que los escribe.
  @IsOptional() @Matches(/^\d{6}$/, { message: 'Elige departamento, provincia y distrito' }) ubigeo?: string;
  @ValidateIf((o) => o.ubigeo === undefined) @IsString() @Length(2, 80) district?: string;
  @ValidateIf((o) => o.ubigeo === undefined) @IsString() @Length(2, 80) city?: string;
  @IsOptional() @IsInt({ message: 'Elige la agencia Shalom' }) agencyId?: number;
  @IsOptional() @IsString() @MaxLength(200) reference?: string;
}

export class DeliveryDto {
  @IsIn(Object.values(DeliveryMethod)) method: DeliveryMethod;
  @ValidateIf((o) => o.method !== DeliveryMethod.PICKUP)
  @IsDefined({ message: 'Agrega la dirección de entrega' })
  @ValidateNested()
  @Type(() => AddressDto)
  address?: AddressDto;
}

export class OrderStatusDto {
  @IsIn([OrderStatus.PROCESSING, OrderStatus.SHIPPED, OrderStatus.FULFILLED]) status: OrderStatus;
  @IsOptional() @IsString() @MaxLength(80) trackingCode?: string;
}

export class ReviewDto {
  @IsString() @MaxLength(40) orderItemId: string;
  @IsInt() @Min(1) @Max(5) rating: number;
  @IsOptional() @IsString() @MaxLength(500) comment?: string;
}

export class CatalogQuery {
  @IsOptional() @IsString() @MaxLength(50) q?: string;
  @IsOptional() @IsString() @MaxLength(40) cursor?: string;
  @IsOptional() @IsString() @MaxLength(40) categoryId?: string;
  @IsOptional() @IsString() @MaxLength(60) district?: string;
  @IsOptional() @IsNumber() @Min(0) minPrice?: number;
  @IsOptional() @IsNumber() @Min(0) maxPrice?: number;
}

export class CheckoutDto {
  @IsString() @MaxLength(40) storeId: string;
  @ApiPropertyOptional({ description: 'Sucursal que se paga. Sin ella, la del separado más antiguo de esa tienda' })
  @IsOptional() @IsString() @MaxLength(40) branchId?: string;
  @ApiProperty({ enum: [PaymentMethod.YAPE, PaymentMethod.PLIN, PaymentMethod.TRANSFER] })
  @IsIn([PaymentMethod.YAPE, PaymentMethod.PLIN, PaymentMethod.TRANSFER]) method: PaymentMethod;
  @ApiPropertyOptional({ description: 'Cupón con código de la sucursal' })
  @IsOptional() @IsString() @MaxLength(20) couponCode?: string;
  @ApiProperty({ description: 'Clave única por intento de pago (doble toque = mismo pedido)' })
  @Matches(/^[\w-]{16,64}$/) idempotencyKey: string;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
  @ApiPropertyOptional({ description: 'Obligatorio si la tienda ofrece alguna forma de entrega' })
  @IsOptional() @ValidateNested() @Type(() => DeliveryDto) delivery?: DeliveryDto;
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

/** Documentos para que el equipo verifique la tienda (los archivos se suben antes con purpose=kyc). */
export class StoreDocumentsDto {
  @ApiPropertyOptional({ description: 'RUC (11 dígitos, empieza en 10 o 20). Solo si es negocio formal' })
  @IsOptional() @Matches(/^(10|20)\d{9}$/, { message: 'RUC inválido: son 11 dígitos y empieza en 10 o 20' }) ruc?: string | null;
  @ApiProperty({ description: 'public_id de la selfie sosteniendo el DNI' })
  @IsString() @MaxLength(200) selfiePublicId: string;
  @ApiProperty({ description: 'public_id de 1 a 3 fotos del negocio o la mercadería' })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(3) @IsString({ each: true }) @MaxLength(200, { each: true }) businessPhotoIds: string[];
}

export class VerificationDto {
  @IsIn(Object.values(VerificationStatus)) status: VerificationStatus;
  @IsString() @Length(3, 300) reason: string;
}

// Equipo de la tienda. Los permisos posibles dependen del rol (ver store-access.ts).
export class MemberDto {
  @ApiProperty({ enum: StoreRole }) @IsIn(Object.values(StoreRole)) role: StoreRole;
  @IsArray() @ArrayMaxSize(12) @IsString({ each: true }) @MaxLength(20, { each: true }) permissions: string[];
  @ApiPropertyOptional({ description: 'Presentador: tope de descuento de la oferta relámpago' })
  @IsOptional() @IsInt() @Min(5) @Max(70) maxOfferPercent?: number | null;
  @ApiPropertyOptional({ description: 'Presentador: tope del premio de la trivia' })
  @IsOptional() @IsInt() @Min(5) @Max(50) maxPrizePercent?: number | null;
  @ApiPropertyOptional({ description: 'Sucursales que lleva; vacío = todas' })
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ArrayUnique() @IsString({ each: true }) @MaxLength(40, { each: true }) branchIds?: string[];
}

export class InviteMemberDto extends MemberDto {
  @IsString() @Length(2, 31) username: string;
}
