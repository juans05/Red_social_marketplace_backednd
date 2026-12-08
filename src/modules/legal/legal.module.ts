import { Controller, Get, Header, Module, NotFoundException, Param } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { MailService } from '../mail/mail.service';
import { AdminComplaintsController, ComplaintsPageController, ComplaintsService } from './complaints';
import { PAGES, renderIndex, renderPage } from './legal.texts';

// Páginas públicas sin prefijo /api/v1: la app las abre en el navegador y Google Play pide sus URLs.
@ApiExcludeController()
@Controller('legal')
export class LegalController {
  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
  index() { return renderIndex(); }

  @Get(':page')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
  page(@Param('page') page: string) {
    if (!Object.prototype.hasOwnProperty.call(PAGES, page)) throw new NotFoundException('Página no encontrada');
    return renderPage(PAGES[page]);
  }
}

// ComplaintsPageController va antes: /legal/reclamaciones no debe caer en /legal/:page.
@Module({ controllers: [ComplaintsPageController, LegalController, AdminComplaintsController], providers: [ComplaintsService, MailService] })
export class LegalModule {}
