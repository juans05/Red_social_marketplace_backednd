import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import { UsersController } from './users.controller';
import { AdminUsersController } from './admin-users.controller';
import { UsersService } from './users.service';
import { SocialService } from './social.service';
import { MeSocialController, ProfilePageController, ProfilesController } from './profiles.controller';
import { VideosModule } from '../videos/videos.module';
import { PayoutsModule } from '../payouts/payouts.module';

@Module({
  imports: [MediaModule, VideosModule, PayoutsModule],
  // El orden importa: /users/me/* antes que /users/:username.
  controllers: [UsersController, MeSocialController, AdminUsersController, ProfilesController, ProfilePageController],
  providers: [UsersService, SocialService],
})
export class UsersModule {}
