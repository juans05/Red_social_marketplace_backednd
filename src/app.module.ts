import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { UserThrottlerGuard } from './common/user-throttler.guard';
import { ThrottlerModule } from '@nestjs/throttler';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { PushModule } from './modules/push/push.module';
import { MediaModule } from './modules/media/media.module';
import { VideosModule } from './modules/videos/videos.module';
import { ModerationModule } from './modules/moderation/moderation.module';
import { CommerceModule } from './modules/commerce/commerce.module';
import { LiveModule } from './modules/live/live.module';
import { CoinsModule } from './modules/coins/coins.module';
import { CommunitiesModule } from './modules/communities/communities.module';
import { ChatModule } from './modules/chat/chat.module';
import { LegalModule } from './modules/legal/legal.module';
import { PayoutsModule } from './modules/payouts/payouts.module';
import { AdsModule } from './modules/ads/ads.module';
import { WaitlistModule } from './modules/waitlist/waitlist.module';
import { HealthController } from './health.controller';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env.local', '.env'],
    }),
    // ponytail: in-memory counters, per instance. Move to Redis storage when the API scales past one replica.
    ThrottlerModule.forRoot([
      {
        ttl: 60000,
        limit: 100,
      },
    ]),
    PrismaModule,
    AuthModule,
    PushModule, // antes que UsersModule: /users/me/push-token no debe caer en /users/:username
    UsersModule,
    MediaModule,
    VideosModule,
    ModerationModule,
    CommerceModule,
    LiveModule,
    CommunitiesModule,
    CoinsModule,
    ChatModule,
    LegalModule,
    PayoutsModule,
    AdsModule,
    WaitlistModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: UserThrottlerGuard }],
})
export class AppModule {}
