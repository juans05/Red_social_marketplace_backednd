import { Body, Controller, Delete, Get, Header, HttpCode, Ip, Module, Param, ParseIntPipe, Patch, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { UserRole, VerificationStatus } from '@prisma/client';
import { Auth } from '../auth/decorators/auth.decorator';
import { OptionalAuth } from '../auth/guards/optional-jwt.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { MediaModule } from '../media/media.module';
import { CommerceService } from './commerce.service';
import {
  AppearanceDto, CatalogQuery, CheckoutDto, HoldDto, OrderStatusDto, OrdersQuery, ProductDto, ReceiptDto, ReviewDto, ReviewPaymentDto, StoreDocumentsDto, StoreDto, StoreProfileDto, TapDto, UpdateProductDto, VerificationDto,
} from './dto';

@ApiTags('Tiendas')
@Controller()
class StoresController {
  constructor(private readonly commerce: CommerceService) {}

  @Get('stores/me') @Auth()
  myStore(@CurrentUser('id') userId: string) {
    return this.commerce.myStore(userId);
  }

  @Put('stores/me') @Auth()
  @ApiOperation({ summary: 'Abrir o editar mi tienda (la cuenta pasa a vendedora). Yape/Plin son de la tienda: el pago no pasa por Ventigo' })
  saveStore(@CurrentUser() user: AuthUser, @Body() dto: StoreDto) {
    return this.commerce.saveStore(user, dto);
  }

  @Put('stores/me/documents') @Auth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Enviar documentos para verificar mi tienda: selfie con DNI, fotos del negocio y RUC opcional' })
  submitDocuments(@CurrentUser() user: AuthUser, @Body() dto: StoreDocumentsDto) {
    return this.commerce.submitDocuments(user, dto);
  }

  @Put('stores/me/appearance') @Auth()
  @ApiOperation({ summary: 'Portada, logo, color (se oscurece si la letra blanca no se lee) y hasta 3 destacados' })
  saveAppearance(@CurrentUser('id') userId: string, @Body() dto: AppearanceDto) {
    return this.commerce.saveAppearance(userId, dto);
  }

  @Put('stores/me/profile') @Auth()
  @ApiOperation({ summary: 'Información de la página: qué se muestra, horario, cambios, preguntas, pestañas y mensaje de WhatsApp' })
  saveProfile(@CurrentUser('id') userId: string, @Body() dto: StoreProfileDto) {
    return this.commerce.saveProfile(userId, dto);
  }

  @Get('stores/:slug') @OptionalAuth()
  store(@Param('slug') slug: string, @CurrentUser('id') viewerId?: string) {
    return this.commerce.store(slug, viewerId);
  }

  @Post('stores/:slug/tap') @HttpCode(204)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Cuenta un toque en una pregunta rápida o en WhatsApp (solo informativo)' })
  async tap(@Param('slug') slug: string, @Body() dto: TapDto) {
    await this.commerce.tap(slug, dto.kind);
  }

  @Get('stores/:slug/reviews')
  storeReviews(@Param('slug') slug: string) {
    return this.commerce.storeReviews(slug);
  }

  @Get('products')
  @ApiOperation({ summary: 'Catálogo de todas las tiendas (con stock), con búsqueda' })
  catalog(@Query() q: CatalogQuery) {
    return this.commerce.catalog(q.q?.trim() || undefined, q.cursor);
  }

  @Get('products/mine') @Auth()
  myProducts(@CurrentUser('id') userId: string) {
    return this.commerce.myProducts(userId);
  }

  @Post('products') @Auth()
  createProduct(@CurrentUser('id') userId: string, @Body() dto: ProductDto) {
    return this.commerce.createProduct(userId, dto);
  }

  @Patch('products/:id') @Auth()
  updateProduct(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: UpdateProductDto) {
    return this.commerce.updateProduct(userId, id, dto);
  }

  @Get('products/:id')
  product(@Param('id') id: string) {
    return this.commerce.product(id);
  }
}

@ApiTags('Separados y pedidos')
@Controller()
@Auth()
class OrdersController {
  constructor(private readonly commerce: CommerceService) {}

  @Post('holds')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Separar una unidad por 30 min (descuenta stock; respeta la oferta del LIVE)' })
  hold(@CurrentUser('id') userId: string, @Body() dto: HoldDto) {
    return this.commerce.hold(userId, dto);
  }

  @Get('holds')
  @ApiOperation({ summary: 'Mis separados vigentes agrupados por tienda, con cupón y total' })
  holds(@CurrentUser('id') userId: string) {
    return this.commerce.myHolds(userId);
  }

  @Delete('holds/:id')
  cancelHold(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.commerce.cancelHold(userId, id);
  }

  @Post('orders')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Pagar los separados de una tienda: crea el pedido y devuelve a qué Yape/Plin pagar' })
  checkout(@CurrentUser('id') userId: string, @Body() dto: CheckoutDto) {
    return this.commerce.checkout(userId, dto);
  }

  @Get('orders')
  myOrders(@CurrentUser('id') userId: string) {
    return this.commerce.myOrders(userId);
  }

  @Get('orders/store')
  @ApiOperation({ summary: 'Pedidos de mi tienda' })
  storeOrders(@CurrentUser('id') userId: string, @Query() q: OrdersQuery) {
    return this.commerce.storeOrders(userId, q.status);
  }

  @Get('orders/:id')
  order(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.commerce.order(userId, id);
  }

  @Post('orders/:id/receipt') @HttpCode(200)
  @ApiOperation({ summary: 'Subir el comprobante. Queda en revisión hasta que la tienda lo confirme' })
  receipt(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: ReceiptDto) {
    return this.commerce.submitReceipt(userId, id, dto);
  }

  @Post('orders/:id/review') @HttpCode(200)
  @ApiOperation({ summary: 'La tienda confirma o rechaza el comprobante' })
  review(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: ReviewPaymentDto) {
    return this.commerce.reviewPayment(userId, id, dto.approve, dto.reason);
  }

  @Post('orders/:id/fulfill') @HttpCode(200)
  fulfill(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.commerce.fulfill(userId, id);
  }

  @Post('orders/:id/status') @HttpCode(200)
  @ApiOperation({ summary: 'La tienda avanza el pedido: preparando, enviado o listo para recoger, entregado' })
  setStatus(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: OrderStatusDto) {
    return this.commerce.setStatus(userId, id, dto);
  }

  @Post('reviews')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Reseñar un producto de un pedido entregado (1 a 5 estrellas)' })
  addReview(@CurrentUser('id') userId: string, @Body() dto: ReviewDto) {
    return this.commerce.review(userId, dto);
  }

  @Post('orders/:id/cancel') @HttpCode(200)
  cancel(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.commerce.cancel(userId, id);
  }
}

@ApiTags('Admin')
@Controller('admin/stores')
@Auth(UserRole.ADMIN)
class AdminStoresController {
  constructor(private readonly commerce: CommerceService) {}

  @Get()
  @ApiOperation({ summary: 'Tiendas por estado de verificación, con productos y minutos de LIVE' })
  list(@Query('status') status?: string) {
    return this.commerce.adminStores(Object.values(VerificationStatus).includes(status as VerificationStatus) ? (status as VerificationStatus) : undefined);
  }

  // La imagen pasa por el servidor: el enlace firmado de Cloudinary nunca sale de aquí, así que no se puede copiar ni reenviar.
  @Get(':id/documents/:n')
  @Header('Content-Type', 'image/jpeg')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Documento de verificación (0 = selfie con DNI, 1-3 = fotos del negocio); cada vista queda auditada' })
  async document(@CurrentUser('id') actorId: string, @Param('id') id: string, @Param('n', ParseIntPipe) n: number, @Ip() ip: string) {
    return new StreamableFile(await this.commerce.storeDocument(actorId, id, n, ip));
  }

  @Put(':id/verification')
  @ApiOperation({ summary: 'Aprobar o rechazar una tienda para vender en LIVE (auditado)' })
  verify(@CurrentUser('id') actorId: string, @Param('id') id: string, @Body() dto: VerificationDto, @Ip() ip: string) {
    return this.commerce.setVerification(actorId, id, dto.status, dto.reason, ip);
  }
}

@Module({
  imports: [MediaModule],
  controllers: [StoresController, OrdersController, AdminStoresController],
  providers: [CommerceService],
  exports: [CommerceService],
})
export class CommerceModule {}
