import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Logger, ValidationPipe } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { AllExceptionsFilter, JsonLogger, httpBasics } from './common/http';

async function bootstrap() {
  const prod = process.env.NODE_ENV === 'production';
  // JSON en producción (para el colector de logs); legible en local.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, prod ? { logger: new JsonLogger() } : {});
  // Railway sits behind one proxy: without this every request shares the proxy IP and the rate limit locks everyone out.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(httpBasics);
  app.useGlobalFilters(new AllExceptionsFilter());

  // Sin prefijo: /u/:usuario (página pública del QR), /legal (términos, privacidad, etc.) y /lista (enlaces de los correos de la lista de espera).
  app.setGlobalPrefix('api/v1', { exclude: ['u/:username', 'v/:id', 'legal', 'legal/:page', 'lista/confirmar/:token', 'lista/baja/:token'] });
  app.enableShutdownHooks();
  app.enableCors({
    origin: process.env.CORS_ORIGIN?.split(',') || ['http://localhost:3000'],
    credentials: true,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  const config = new DocumentBuilder()
    .setTitle('Ventigo API')
    .setDescription('API para plataforma Ventigo - Social Video, Live Streaming y Live Commerce')
    .setVersion('1.0')
    .addBearerAuth()
    .addTag('auth', 'Autenticación y registro')
    .addTag('users', 'Usuarios y perfiles')
    .addTag('content', 'Videos y contenido')
    .addTag('live', 'Transmisiones en vivo')
    .addTag('commerce', 'Tienda, productos y pedidos')
    .addTag('packages', 'Paquetes de horas comerciales')
    .addTag('chat', 'Chat y moderación')
    .addTag('notifications', 'Notificaciones')
    .addTag('analytics', 'Analíticas y métricas')
    .addTag('admin', 'Backoffice y administración')
    .build();

  const swagger = !prod || process.env.SWAGGER_ENABLED === 'true';
  if (swagger) SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, config));

  const port = process.env.PORT || 3001;
  await app.listen(port);
  Logger.log(`Ventigo API escuchando en :${port}${swagger ? ' · Swagger en /docs' : ''}`, 'Bootstrap');
}

bootstrap();