import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Visibility } from '@prisma/client';
import { ArrayMaxSize, Equals, IsArray, IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export const MAX_VIDEO_PRODUCTS = 3;

/** Público de un short: todos, seguidores, solo yo o mi lista de súper amigos. */
export const VIDEO_AUDIENCES = [Visibility.PUBLIC, Visibility.FOLLOWERS, Visibility.PRIVATE, Visibility.CLOSE_FRIENDS];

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

  @ApiPropertyOptional({ enum: VIDEO_AUDIENCES, default: Visibility.PUBLIC })
  @IsOptional()
  @IsIn(VIDEO_AUDIENCES)
  visibility?: Visibility;

  @ApiPropertyOptional({ description: `Hasta ${MAX_VIDEO_PRODUCTS} productos activos de mi tienda, en orden` })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_VIDEO_PRODUCTS)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  productIds?: string[];

  @ApiPropertyOptional({ description: 'Desactivar comentarios' })
  @IsOptional()
  @IsBoolean()
  commentsOff?: boolean;

  @ApiPropertyOptional({ description: 'Solo el autor ve cuántos me gusta tiene' })
  @IsOptional()
  @IsBoolean()
  hideLikes?: boolean;

  @ApiPropertyOptional({ description: 'Solo el autor ve cuántas veces se compartió' })
  @IsOptional()
  @IsBoolean()
  hideShares?: boolean;

  @ApiPropertyOptional({ description: 'Publicar sin sonido (el autor avisó que suena música ajena)' })
  @IsOptional()
  @IsBoolean()
  muteAudio?: boolean;
}
