import { applyDecorators, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { RolesGuard } from '../guards/roles.guard';
import { Roles } from './roles.decorator';

// @Auth() = cualquier usuario autenticado; @Auth(UserRole.ADMIN) = además ese rol (ADMIN exige MFA).
export const Auth = (...roles: UserRole[]) =>
  applyDecorators(
    UseGuards(JwtAuthGuard, RolesGuard),
    Roles(...roles),
    ApiBearerAuth(),
    ApiUnauthorizedResponse({ description: 'Sin sesión' }),
    ...(roles.length ? [ApiForbiddenResponse({ description: 'Rol insuficiente o falta MFA' })] : []),
  );
