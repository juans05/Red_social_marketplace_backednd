import { applyDecorators } from '@nestjs/common';
import { Equals, IsDateString, IsEmail, IsString, MinLength, MaxLength, Matches } from 'class-validator';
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

/** Mismo formato que al editar el perfil. */
export const USERNAME = /^[a-zA-Z0-9_.]{3,30}$/;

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

  @ApiProperty({ example: 'juanperez' })
  @IsString()
  @Matches(USERNAME, { message: 'Usuario: entre 3 y 30 letras, números, punto o guion bajo' })
  username: string;

  // Ventigo es solo para mayores de 18: el servicio rechaza a los menores.
  @ApiProperty({ example: '2000-01-31' })
  @IsDateString({ strict: true }, { message: 'Fecha de nacimiento inválida' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Fecha de nacimiento inválida' })
  birthDate: string;

  // RF-001: aceptación explícita de términos y privacidad.
  @ApiProperty({ example: true })
  @Equals(true, { message: 'Debes aceptar los términos y la política de privacidad' })
  acceptTerms: boolean;
}
