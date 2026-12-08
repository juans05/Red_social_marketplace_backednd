import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';

export class DeleteMeDto {
  @ApiProperty() @IsString() @MaxLength(200) password: string;
}

export class PublicIdDto {
  @ApiProperty({ description: 'public_id que devolvió Cloudinary al subir' })
  @IsString()
  @MaxLength(200)
  publicId: string;
}
