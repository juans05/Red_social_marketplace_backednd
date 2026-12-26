import { Body, Controller, Get, HttpCode, Ip, Module, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { StoreAccessService } from '../commerce/store-access';
import { StoreId } from '../commerce/store-id.decorator';
import { MediaModule } from '../media/media.module';
import { AdsService } from './ads.service';
import { LiveModule } from '../live/live.module';
import { AnswerDto, CampaignDto, DecideDto, DeliverDto, DepositDto, RejectDepositDto, ResolveDto, ReviewDto, ChangesDto, PromoDto, RefundDto, ReviewRefundDto, SettingsDto } from './dto';
import { OptionalAuth } from '../auth/guards/optional-jwt.guard';

@ApiTags('Publicidad')
@Controller('ads')
@Auth()
class AdsController {
  constructor(private readonly ads: AdsService) {}

  @Post('offers/:id/changes')
  @HttpCode(200)
  changes(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: ChangesDto, @StoreId() storeId?: string) {
    return this.ads.changes(userId, storeId, id, dto.note);
  }

  @Post('refunds')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  refund(@CurrentUser('id') userId: string, @Body() dto: RefundDto, @StoreId() storeId?: string) {
    return this.ads.refund(userId, storeId, dto);
  }

  @Post('promos')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  promote(@CurrentUser('id') userId: string, @Body() dto: PromoDto, @StoreId() storeId?: string) {
    return this.ads.promote(userId, storeId, dto);
  }

  @Get('promotable')
  promotable(@CurrentUser('id') userId: string, @StoreId() storeId?: string) {
    return this.ads.promotable(userId, storeId);
  }

  @Post('promos/:id/stop')
  @HttpCode(200)
  stopPromo(@CurrentUser('id') userId: string, @Param('id') id: string, @StoreId() storeId?: string) {
    return this.ads.stopPromo(userId, storeId, id);
  }

  @Get('settings')
  settings(@CurrentUser('id') userId: string) {
    return this.ads.settings(userId);
  }

  @Put('settings')
  saveSettings(@CurrentUser('id') userId: string, @Body() dto: SettingsDto) {
    return this.ads.saveSettings(userId, dto);
  }

  @Get('creators/:id/stats')
  stats(@Param('id') id: string) {
    return this.ads.stats(id);
  }

  @Get('brand')
  brand(@CurrentUser('id') userId: string, @StoreId() storeId?: string) {
    return this.ads.brand(userId, storeId);
  }

  @Post('campaigns')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  create(@CurrentUser('id') userId: string, @Body() dto: CampaignDto, @StoreId() storeId?: string) {
    return this.ads.create(userId, storeId, dto);
  }

  @Post('offers/:id/decide')
  @HttpCode(200)
  decide(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: DecideDto, @StoreId() storeId?: string) {
    return this.ads.decide(userId, storeId, id, dto.accept);
  }

  @Post('offers/:id/review')
  @HttpCode(200)
  review(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: ReviewDto, @StoreId() storeId?: string) {
    return this.ads.review(userId, storeId, id, dto.ok, dto.reason);
  }

  @Post('offers/:id/mention')
  @HttpCode(200)
  mention(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.ads.mention(userId, id);
  }

  @Post('offers/:id/deliver')
  @HttpCode(200)
  deliver(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: DeliverDto) {
    return this.ads.deliver(userId, id, dto.videoId);
  }

  @Post('deposits')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  deposit(@CurrentUser('id') userId: string, @Body() dto: DepositDto, @StoreId() storeId?: string) {
    return this.ads.deposit(userId, storeId, dto.amount, dto.receiptPublicId, dto.offerId);
  }

  @Get('offers/mine')
  mine(@CurrentUser('id') userId: string) {
    return this.ads.mine(userId);
  }

  @Post('offers/:id/answer')
  @HttpCode(200)
  answer(@CurrentUser('id') userId: string, @Param('id') id: string, @Body() dto: AnswerDto) {
    return this.ads.answer(userId, id, dto);
  }

  @Post('offers/:id/cancel')
  @HttpCode(200)
  cancel(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.ads.cancel(userId, id);
  }
}

// Lo ve quien mira, también sin cuenta (sin cuenta no se cobra la vista).
@ApiTags('Publicidad')
@Controller('ads/live')
class AdsLiveController {
  constructor(private readonly ads: AdsService) {}

  @Get(':id')
  @OptionalAuth()
  liveAd(@Param('id') id: string, @CurrentUser('id') userId?: string) {
    return this.ads.liveAd(id, userId);
  }
}

@ApiTags('Admin')
@Controller('admin/ad-refunds')
@Auth(UserRole.ADMIN)
class AdminAdRefundsController {
  constructor(private readonly ads: AdsService) {}

  @Get()
  list() {
    return this.ads.adminRefunds();
  }

  @Post(':id')
  @HttpCode(200)
  review(@CurrentUser('id') actorId: string, @Param('id') id: string, @Body() dto: ReviewRefundDto, @Ip() ip: string) {
    return this.ads.reviewRefund(actorId, id, dto.ok, dto.operation, ip);
  }
}

@ApiTags('Admin')
@Controller('admin/ad-deposits')
@Auth(UserRole.ADMIN)
class AdminAdDepositsController {
  constructor(private readonly ads: AdsService) {}

  @Get()
  list() {
    return this.ads.adminDeposits();
  }

  @Post(':id/confirm')
  @HttpCode(200)
  confirm(@CurrentUser('id') actorId: string, @Param('id') id: string, @Ip() ip: string) {
    return this.ads.reviewDeposit(actorId, id, true, undefined, ip);
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(@CurrentUser('id') actorId: string, @Param('id') id: string, @Body() dto: RejectDepositDto, @Ip() ip: string) {
    return this.ads.reviewDeposit(actorId, id, false, dto.reason.trim(), ip);
  }
}

@ApiTags('Admin')
@Controller('admin/ad-disputes')
@Auth(UserRole.ADMIN)
class AdminAdDisputesController {
  constructor(private readonly ads: AdsService) {}

  @Get()
  list() {
    return this.ads.adminDisputes();
  }

  @Post(':id')
  @HttpCode(200)
  resolve(@CurrentUser('id') actorId: string, @Param('id') id: string, @Body() dto: ResolveDto, @Ip() ip: string) {
    return this.ads.resolveDispute(actorId, id, dto.pay, ip);
  }
}

@Module({
  imports: [MediaModule, LiveModule],
  controllers: [AdsController, AdsLiveController, AdminAdRefundsController, AdminAdDepositsController, AdminAdDisputesController],
  providers: [AdsService, StoreAccessService],
})
export class AdsModule {}
