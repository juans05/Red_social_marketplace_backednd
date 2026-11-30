import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Visibility } from '@prisma/client';
import { ArrayMaxSize, Equals, IsArray, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class CreateVideoDto {
  @ApiProperty({ description: 'public_id del video subido con purpose=video' })
  @IsString()
  @MaxLength(200)
  publicId: string;

  @ApiProperty({ description: 'Declaro que el video, la música y las imágenes son míos o tengo licencia para usarlos, y que respeta los términos y las normas de comunidad' })
  @Equals(true, { message: 'Debes confirmar que tienes los derechos del contenido' })
  rightsConfirmed: boolean;

  @ApiPropertyOptional({ description: 'public_id de la portada (purpose=cover). Sin portada se usa el primer cuadro' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  coverPublicId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  caption?: string;

  @ApiPropertyOptional({ example: ['moda', 'vintage'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @Matches(/^[\p{L}\p{N}_]{1,30}$/u, { each: true, message: 'Cada etiqueta: letras, números o _ (máx. 30)' })
  tags?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  categoryId?: string;

  @ApiPropertyOptional({ enum: [Visibility.PUBLIC, Visibility.FOLLOWERS, Visibility.PRIVATE], default: Visibility.PUBLIC })
  @IsOptional()
  @IsIn([Visibility.PUBLIC, Visibility.FOLLOWERS, Visibility.PRIVATE])
  visibility?: Visibility;
}
