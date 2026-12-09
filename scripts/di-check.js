// Corre después de `npm run build` (postbuild). Resuelve todo el grafo de dependencias de Nest sin crear
// servicios ni tocar la BD (preview). Si falta una dependencia (p. ej. por un import circular), la
// compilación falla y Railway mantiene la versión anterior en vez de desplegar un servidor que no arranca.
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../dist/app.module');

NestFactory.createApplicationContext(AppModule, { preview: true, abortOnError: false, logger: ['error'] })
  .then(() => console.log('Dependencias de Nest OK'))
  .catch((e) => {
    console.error('Dependencias de Nest ROTAS:', e.message);
    process.exit(1);
  });
