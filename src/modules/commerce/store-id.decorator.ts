import { createParamDecorator, ExecutionContext } from '@nestjs/common';

/** Tienda con la que trabaja la app (cabecera X-Store-Id). Sin ella, la primera tienda propia. */
export const StoreId = createParamDecorator((_: unknown, ctx: ExecutionContext): string | undefined => {
  const v = ctx.switchToHttp().getRequest().headers['x-store-id'];
  return typeof v === 'string' && /^[a-z0-9]{10,40}$/i.test(v) ? v : undefined;
});
