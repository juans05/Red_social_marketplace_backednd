import { Body, Controller, HttpCode, HttpStatus, Module, Post } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { Throttle } from '@nestjs/throttler';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { CloudinaryService, MEDIA_RULES, MediaPurpose } from './cloudinary.service';

class SignatureDto {
  @ApiProperty({ enum: Object.keys(MEDIA_RULES) })
  @IsIn(Object.keys(MEDIA_RULES))
  purpose: MediaPurpose;
}

@ApiTags('Media')
@Controller('media')
class MediaController {
  constructor(private readonly cloudinary: CloudinaryService) {}

  @Post('signature')
  @Auth()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Firma para subir un archivo directo a Cloudinary (multipart con `fields` + `file` a `uploadUrl`)' })
  signature(@CurrentUser('id') userId: string, @Body() dto: SignatureDto) {
    return this.cloudinary.signUpload(userId, dto.purpose);
  }
}

@Module({
  controllers: [MediaController],
  providers: [CloudinaryService],
  exports: [CloudinaryService],
})
export class MediaModule {}
