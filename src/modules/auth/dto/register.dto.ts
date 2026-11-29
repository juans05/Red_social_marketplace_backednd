import { applyDecorators } from '@nestjs/common';
import { Equals, IsEmail, IsString, MinLength, MaxLength, Matches, IsOptional } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export const StrongPassword = () =>
  applyDecorators(
    ApiProperty({ example: 'Password123!' }),
    IsString(),
    MinLength(8),
    MaxLength(50),
    Matches(/((?=.*\d)|(?=.*\W+))(?![.\n])(?=.*[A-Z])(?=.*[a-z]).*$/, {
      message: 'Password must contain uppercase, lowercase, number or special character',
    }),
  );

export class RegisterDto {
  @ApiProperty({ example: 'usuario@ejemplo.com' })
  @IsEmail()
  email: string;

  @StrongPassword()
  password: string;

  @ApiProperty({ example: 'Juan Pérez' })
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  fullName: string;

  @ApiProperty({ example: 'juanperez', required: false })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(30)
  @Matches(/^[a-zA-Z0-9_]+$/)
  username?: string;

  // RF-001: aceptación explícita de términos y privacidad.
  @ApiProperty({ example: true })
  @Equals(true, { message: 'Debes aceptar los términos y la política de privacidad' })
  acceptTerms: boolean;
}
