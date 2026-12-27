import { Body, Controller, Delete, Get, Header, HttpCode, Ip, Module, Param, ParseIntPipe, Patch, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { UserRole, VerificationStatus } from '@prisma/client';
import { Auth } from '../auth/decorators/auth.decorator';
import { OptionalAuth } from '../auth/guards/optional-jwt.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { MediaModule } from '../media/media.module';
import { nearestAgencies, places } from './places';
import { cache } from '../../common/cache';
import { CommerceService } from './commerce.service';
import { BranchService } from './branches';
import { StoreAccessService } from './store-access';
import { StoreId } from './store-id.decorator';
import {
  AppearanceDto, CatalogQuery, CheckoutDto, CreateBranchDto, PaymentsDto, UpdateBranchDto, HoldDto, InviteMemberDto, MemberDto, OrderStatusDto, OrdersQuery, ProductDto, ReceiptDto, ReviewDto, ReviewPaymentDto, StoreDocumentsDto, StoreDto, StoreProfileDto, TapDto, UpdateProductDto, VerificationDto,
} from './dto';

@ApiTags('Tiendas')
@Controller()
class StoresController {
  constructor(private readonly commerce: CommerceService, private readonly access: StoreAccessService, private readonly branches: BranchService) {}

  // «me» = la tienda elegida en la app (cabecera X-Store-Id) o, sin ella, la primera propia.
  @Get('stores/me') @Auth()
  myStore(@CurrentUser('id') userId: string, @StoreId() storeId?: string) {
    return this.commerce.myStore(userId, storeId);
  }

  @Put('stores/me') @Auth()
  @ApiOperation({ summary: 'Editar la tienda elegida (o abrir la primera). Yape/Plin son de la tienda: el pago no pasa por Ventigo' })
  saveStore(@CurrentUser() user: AuthUser, @Body() dto: StoreDto, @StoreId() storeId?: string) {
    return this.commerce.saveStore(user, storeId, dto);
  }

  @Get('stores/mine') @Auth()
  @ApiOperation({ summary: 'Mis tiendas, las que ayudo a llevar y las invitaciones pendientes' })
  mine(@CurrentUser('id') userId: string) {
    return this.access.mine(userId);
  }

  @Post('stores') @Auth()
  @ApiOperation({ summary: 'Abrir otra tienda (hasta 5 por persona)' })
  createStore(@CurrentUser() user: AuthUser, @Body() dto: StoreDto) {
    return this.commerce.createStore(user, dto);
  }

  // ---------- Sucursales y cobros ----------

  @Get('stores/sellers') @Auth()
  @ApiOperation({ summary: '«¿Quién vende en este LIVE?»: tiendas y sucursales con las que puedo transmitir, y qué le falta a cada una' })
  sellers(@CurrentUser('id') userId: string) {
    return this.branches.sellers(userId);
  }

  @Get('stores/me/branches') @Auth()
  listBranches(@CurrentUser('id') userId: string, @StoreId() storeId?: string) {
    return this.branches.list(userId, storeId);
  }

  @Post('stores/me/branches') @Auth()
  @ApiOperation({ summary: 'Abrir una sucursal (solo la dueña). La primera se queda con el stock que ya había' })
  createBranch(@CurrentUser('id') userId: string, @Body() dto: CreateBranchDto, @StoreId() storeId?: string) {
    return this.branches.create(userId, storeId, dto);
  }

  @Patch('stores/me/branches/:branchId') @Auth()
  updateBranch(@CurrentUser('id') userId: string, @Param('branchId') id: string, @Body() dto: UpdateBranchDto, @StoreId() storeId?: string) {
    return this.branches.update(userId, storeId, id, dto);
  }

  @Delete('stores/me/branches/:branchId') @Auth()
  @ApiOperation({ summary: 'Cerrar una sucursal: su stock pasa a la más antigua que quede' })
  closeBranch(@CurrentUser('id') userId: string, @Param('branchId') id: string, @StoreId() storeId?: string) {
    return this.branches.archive(userId, storeId, id);
  }

  @Put('stores/me/payments') @Auth()
  @ApiOperation({ summary: 'Yape, Plin y transferencia de la empresa, y si cada sucursal cobra aparte' })
  savePayments(@CurrentUser('id') userId: string, @Body() dto: PaymentsDto, @StoreId() storeId?: string) {
    return this.branches.savePayments(userId, storeId, dto);
  }

  @Get('stores/me/team') @Auth()
  team(@CurrentUser('id') userId: string, @StoreId() storeId?: string) {
    return this.access.team(userId, storeId);
  }

  @Post('stores/me/team') @Auth()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Invitar al equipo: administrador (solo la dueña) o presentador. Nadie da un permiso que no tiene' })
  invite(@CurrentUser('id') userId: string, @Body() dto: InviteMemberDto, @StoreId() storeId?: string) {
    return this.access.invite(userId, storeId, dto);
  }

  @Patch('stores/me/team/:memberId') @Auth()
  updateMember(@CurrentUser('id') userId: string, @Param('memberId') memberId: string, @Body() dto: MemberDto, @StoreId() storeId?: string) {
    return this.access.update(userId, storeId, memberId, dto);
  }

  @Delete('stores/me/team/:memberId') @Auth()
  @ApiOperation({ summary: 'Quitar a alguien del equipo, o salir uno mismo' })
  removeMember(@CurrentUser('id') userId: string, @Param('memberId') memberId: string, @StoreId() storeId?: string) {
    return this.access.remove(userId, storeId, memberId);
  }

  @Post('stores/:id/team/accept') @Auth() @HttpCode(200)
  accept(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.access.accept(userId, id);
  }

  @Post('stores/:id/team/decline') @Auth() @HttpCode(200)
  decline(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.access.decline(userId, id);
  }

  @Put('stores/me/documents') @Auth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Enviar documentos para verificar mi tienda: selfie con DNI, fotos del negocio y RUC opcional' })
  submitDocuments(@CurrentUser() user: AuthUser, @Body() dto: StoreDocumentsDto, @StoreId() storeId?: string) {
    return this.commerce.submitDocuments(user, storeId, dto);
  }

  @Put('stores/me/appearance') @Auth()
  @ApiOperation({ summary: 'Portada, logo, color (se oscurece si la letra blanca no se lee) y hasta 3 destacados' })
  saveAppearance(@CurrentUser('id') userId: string, @Body() dto: AppearanceDto, @StoreId() storeId?: string) {
    return this.commerce.saveAppearance(userId, storeId, dto);
  }

  @Put('stores/me/profile') @Auth()
  @ApiOperation({ summary: 'Información de la página: qué se muestra, horario, cambios, preguntas, pestañas y mensaje de WhatsApp' })
  saveProfile(@CurrentUser('id') userId: string, @Body() dto: StoreProfileDto, @StoreId() storeId?: string) {
    return this.commerce.saveProfile(userId, storeId, dto);
  }

  @Get('stores/:slug') @OptionalAuth()
  store(@Param('slug') slug: string, @CurrentUser('id') viewerId?: string) {
    // Con sesión va directo: «Siguiendo» es de cada quien.
    return viewerId ? this.commerce.store(slug, viewerId) : cache().get(`store:${slug}`, 30, () => this.commerce.store(slug));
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
    const key = `catalog:${JSON.stringify([q.q?.trim(), q.cursor, q.categoryId, q.district, q.minPrice, q.maxPrice])}`;
    return cache().get(key, 30, () => this.commerce.catalog(q.q?.trim() || undefined, q.cursor, q));
  }

  @Get('ubigeo')
  @ApiOperation({ summary: 'Departamentos, provincias y distritos' })
  ubigeo() {
    return places();
  }

  @Get('agencies')
  @ApiOperation({ summary: 'Agencias Shalom más cercanas a un distrito' })
  agencies(@Query('ubigeo') ubigeo: string) {
    return nearestAgencies(String(ubigeo));
  }

  @Get('products/mine') @Auth()
  myProducts(@CurrentUser('id') userId: string, @StoreId() storeId?: string) {
    return this.commerce.myProducts(userId, storeId);
  }

  @Post('products') @Auth()
  createProduct(@CurrentUser('id') userId: string, @Body() dto: ProductDto, @StoreId() storeId?: string) {
    return this.commerce.createProduct(userId, storeId, dto);
  }

  @Patch('products/:id') @Auth()
  updateProduct(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: UpdateProductDto, @StoreId() storeId?: string) {
    return this.commerce.updateProduct(userId, storeId, id, dto);
  }

  @Get('products/:id')
  product(@Param('id') id: string) {
    // El stock mostrado puede tener 30 s; al separar manda Postgres.
    return cache().get(`product:${id}`, 30, () => this.commerce.product(id));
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
  storeOrders(@CurrentUser('id') userId: string, @Query() q: OrdersQuery, @StoreId() storeId?: string) {
    return this.commerce.storeOrders(userId, storeId, q.status);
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
  providers: [CommerceService, StoreAccessService, BranchService],
  exports: [CommerceService, StoreAccessService],
})
export class CommerceModule {}
