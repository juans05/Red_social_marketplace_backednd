import { Body, Controller, Delete, Get, HttpCode, Module, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { OptionalAuth } from '../auth/guards/optional-jwt.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { MediaModule } from '../media/media.module';
import { CommunitiesService } from './communities.service';
import { CommentDto, CommunityDto, CommunityPaymentDto, CourseDto, EventDto, LessonDto, ListQuery, MembershipDto, PaymentReviewDto, PostDto, PostsQuery } from './dto';

@ApiTags('Comunidades')
@Controller()
class CommunitiesController {
  constructor(private readonly c: CommunitiesService) {}

  @Get('communities')
  list(@Query() q: ListQuery) { return this.c.list(q.q); }

  @Get('communities/mine') @Auth()
  mine(@CurrentUser('id') me: string) { return this.c.mine(me); }

  @Post('communities') @Auth()
  @ApiOperation({ summary: 'Crear una comunidad gratuita (hasta 3 por persona)' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CommunityDto) { return this.c.create(user, dto); }

  @Get('communities/:slug') @OptionalAuth()
  detail(@CurrentUser('id') me: string | undefined, @Param('slug') slug: string) { return this.c.detail(me ?? null, slug); }

  @Post('communities/:id/join') @Auth()
  join(@CurrentUser('id') me: string, @Param('id') id: string) { return this.c.join(me, id); }

  @Put('communities/:id/membership') @Auth()
  @ApiOperation({ summary: 'Dueño: gratis (price null) o precio mensual con Yape/Plin' })
  setMembership(@CurrentUser('id') me: string, @Param('id') id: string, @Body() dto: MembershipDto) { return this.c.setMembership(me, id, dto); }

  @Post('communities/:id/payments') @Auth()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Enviar el comprobante del pago mensual (lo aprueba el dueño)' })
  pay(@CurrentUser('id') me: string, @Param('id') id: string, @Body() dto: CommunityPaymentDto) { return this.c.pay(me, id, dto); }

  @Get('communities/:id/payments') @Auth()
  payments(@CurrentUser('id') me: string, @Param('id') id: string) { return this.c.payments(me, id); }

  @Post('community-payments/:id/review') @Auth() @HttpCode(200)
  @ApiOperation({ summary: 'Dueño: aprobar (30 días de acceso) o rechazar un pago' })
  review(@CurrentUser('id') me: string, @Param('id') id: string, @Body() dto: PaymentReviewDto) { return this.c.reviewPayment(me, id, dto.approve, dto.reason); }

  @Delete('communities/:id/join') @Auth()
  leave(@CurrentUser('id') me: string, @Param('id') id: string) { return this.c.leave(me, id); }

  @Get('communities/:id/posts') @Auth()
  posts(@CurrentUser('id') me: string, @Param('id') id: string, @Query() q: PostsQuery) { return this.c.posts(me, id, q.category, q.cursor); }

  @Post('communities/:id/posts') @Auth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  createPost(@CurrentUser('id') me: string, @Param('id') id: string, @Body() dto: PostDto) { return this.c.createPost(me, id, dto); }

  @Delete('posts/:id') @Auth()
  removePost(@CurrentUser('id') me: string, @Param('id') id: string) { return this.c.removePost(me, id); }

  @Post('posts/:id/pin') @Auth()
  @ApiOperation({ summary: 'Fijar o soltar una publicación (dueño o moderador)' })
  pin(@CurrentUser('id') me: string, @Param('id') id: string) { return this.c.pin(me, id); }

  @Post('posts/:id/like') @Auth()
  like(@CurrentUser('id') me: string, @Param('id') id: string) { return this.c.like(me, id, true); }

  @Delete('posts/:id/like') @Auth()
  unlike(@CurrentUser('id') me: string, @Param('id') id: string) { return this.c.like(me, id, false); }

  @Get('posts/:id/comments') @Auth()
  comments(@CurrentUser('id') me: string, @Param('id') id: string) { return this.c.comments(me, id); }

  @Post('posts/:id/comments') @Auth()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  comment(@CurrentUser('id') me: string, @Param('id') id: string, @Body() dto: CommentDto) { return this.c.comment(me, id, dto.body); }

  @Get('communities/:id/ranking') @Auth()
  ranking(@CurrentUser('id') me: string, @Param('id') id: string) { return this.c.ranking(me, id); }

  @Get('communities/:id/courses') @Auth()
  courses(@CurrentUser('id') me: string, @Param('id') id: string) { return this.c.courses(me, id); }

  @Post('communities/:id/courses') @Auth()
  createCourse(@CurrentUser('id') me: string, @Param('id') id: string, @Body() dto: CourseDto) { return this.c.createCourse(me, id, dto); }

  @Get('courses/:id') @Auth()
  course(@CurrentUser('id') me: string, @Param('id') id: string) { return this.c.course(me, id); }

  @Post('courses/:id/lessons') @Auth()
  addLesson(@CurrentUser('id') me: string, @Param('id') id: string, @Body() dto: LessonDto) { return this.c.addLesson(me, id, dto); }

  @Post('lessons/:id/complete') @Auth()
  complete(@CurrentUser('id') me: string, @Param('id') id: string) { return this.c.complete(me, id, true); }

  @Delete('lessons/:id/complete') @Auth()
  uncomplete(@CurrentUser('id') me: string, @Param('id') id: string) { return this.c.complete(me, id, false); }

  @Get('communities/:id/events') @Auth()
  events(@CurrentUser('id') me: string, @Param('id') id: string) { return this.c.events(me, id); }

  @Post('communities/:id/events') @Auth()
  createEvent(@CurrentUser('id') me: string, @Param('id') id: string, @Body() dto: EventDto) { return this.c.createEvent(me, id, dto); }

  @Post('events/:id/rsvp') @Auth()
  rsvp(@CurrentUser('id') me: string, @Param('id') id: string) { return this.c.rsvp(me, id, true); }

  @Delete('events/:id/rsvp') @Auth()
  unrsvp(@CurrentUser('id') me: string, @Param('id') id: string) { return this.c.rsvp(me, id, false); }
}

@Module({
  imports: [MediaModule],
  controllers: [CommunitiesController],
  providers: [CommunitiesService],
})
export class CommunitiesModule {}
