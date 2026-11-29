import { Body, Controller, Delete, Get, HttpCode, Ip, Module, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { MediaModule } from '../media/media.module';
import { CommerceService } from './commerce.service';
import {
  CheckoutDto, HoldDto, OrdersQuery, ProductDto, ReceiptDto, ReviewPaymentDto, StoreDto, UpdateProductDto, VerificationDto,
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
  @ApiOperation({ summary: 'Abrir o editar mi tienda (la cuenta pasa a vendedora). Yape/Plin son de la tienda: el pago no pasa por LIVEZA' })
  saveStore(@CurrentUser() user: AuthUser, @Body() dto: StoreDto) {
    return this.commerce.saveStore(user, dto);
  }

  @Get('stores/:slug')
  store(@Param('slug') slug: string) {
    return this.commerce.store(slug);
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
