import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { memoryStorage } from 'multer';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { SessionUser } from '../auth/session.service';
import { DictsApiService } from './archaismdicts-api.service';
import type { UploadedMedia } from './archaismdicts-api.service';
import {
  CreateDictDto,
  CreateDictFormDto,
  DeleteResultDto,
  DictFiltersDto,
  FeedQueryDto,
  LikeDictDto,
  LikeResultDto,
  PublishDictDto,
} from './archaismdict.dto';
import { DictDetailDto, DictFeedDto, DictListPageDto, FeedInitDto } from './archaismdict.serializer';
import { FEED_COOKIE, FeedService } from './feed.service';

const MediaUpload = FileFieldsInterceptor(
  [
    { name: 'image', maxCount: 1 },
    { name: 'video', maxCount: 1 },
  ],
  {
    storage: memoryStorage(),
    limits: { fileSize: 50 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      const ok =
        file.fieldname === 'image'
          ? /^image\/(jpeg|png|webp|gif)$/.test(file.mimetype)
          : /^video\/(mp4|webm)$/.test(file.mimetype);
      cb(ok ? null : new BadRequestException(`Недопустимый тип файла в поле ${file.fieldname}`), ok);
    },
  },
);

@ApiTags('Словари архаизмов')
@Controller('dicts')
export class DictsApiController {
  constructor(
    private readonly service: DictsApiService,
    private readonly feeds: FeedService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Страница опубликованных словарей с фильтром по startDate',
    description:
      'Доступно гостю. Пагинация: page (с 1) и limit (до 100). Сортировка по нижней дате. ' +
      'В ответе total - всего словарей с учётом фильтра, timeMs - время запросов к БД. ' +
      'Для авторизованного пользователя isMine = 1 у его словарей.',
  })
  @ApiOkResponse({ type: DictListPageDto })
  list(@Query() filters: DictFiltersDto, @CurrentUser() user?: SessionUser) {
    return this.service.list(filters, user?.id);
  }

  @Post('feed')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Сформировать ленту сессии: 100 случайных неповторяющихся словарей в Redis',
    description:
      'Вызывается при загрузке приложения. Сессия ленты - кука feedId (выдаётся автоматически, ' +
      'авторизация не нужна). В Redis ключ feed:<feedId> - список id, индекс - порядковый номер карточки.',
  })
  @ApiOkResponse({ type: FeedInitDto })
  initFeed(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.service.initFeed(this.feedId(req, res));
  }

  @Get('feed')
  @ApiOperation({
    summary: 'Лента сессии из Redis: словарь по id, с next=true - следующий в ленте',
    description:
      'Доступно гостю. Без id - первая карточка ленты. После 100-й карточки next=true формирует новые 100. ' +
      'Для авторизованного пользователя liked = 1, если он поставил лайк.',
  })
  @ApiOkResponse({ type: DictFeedDto })
  @ApiBadRequestResponse({ description: 'id не целое число ≥ 1' })
  @ApiNotFoundResponse({ description: 'Словаря нет среди опубликованных' })
  feed(
    @Query() query: FeedQueryDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @CurrentUser() user?: SessionUser,
  ) {
    return this.service.feed(this.feedId(req, res), query.id, query.next, user?.id);
  }

  private feedId(req: Request, res: Response): string {
    let feedId: string | undefined = req.cookies?.[FEED_COOKIE];
    if (!feedId) {
      feedId = this.feeds.newFeedId();
      res.cookie(FEED_COOKIE, feedId, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: this.feeds.ttlSec * 1000 });
    }
    return feedId;
  }

  @Get('draft')
  @UseGuards(AuthGuard)
  @ApiCookieAuth()
  @ApiOperation({ summary: 'Черновик текущего пользователя' })
  @ApiOkResponse({ type: DictDetailDto })
  @ApiUnauthorizedResponse({ description: 'Нет действующей сессии' })
  @ApiNotFoundResponse({ description: 'Черновика нет' })
  draft(@CurrentUser() user: SessionUser) {
    return this.service.getDraft(user.id);
  }

  @Post()
  @UseGuards(AuthGuard)
  @UseInterceptors(MediaUpload)
  @ApiCookieAuth()
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: CreateDictFormDto })
  @ApiOperation({
    summary: 'Создать черновик (или обновить существующий) с изображением и видео',
    description: 'Создатель берётся из сессии. Для нового черновика оба файла обязательны.',
  })
  @ApiCreatedResponse({ type: DictDetailDto })
  @ApiUnauthorizedResponse({ description: 'Нет действующей сессии' })
  create(
    @Body() dto: CreateDictDto,
    @UploadedFiles() files: UploadedMedia,
    @CurrentUser() user: SessionUser,
  ) {
    return this.service.createDraft(dto, files, user.id);
  }

  @Put(':id/publish')
  @UseGuards(AuthGuard)
  @ApiCookieAuth()
  @ApiOperation({ summary: 'Опубликовать свой черновик (draft → published)' })
  @ApiOkResponse({ type: DictDetailDto })
  @ApiUnauthorizedResponse({ description: 'Нет действующей сессии' })
  @ApiForbiddenResponse({ description: 'Словарь принадлежит другому пользователю' })
  @ApiConflictResponse({ description: 'Словарь не в статусе черновик' })
  publish(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PublishDictDto,
    @CurrentUser() user: SessionUser,
  ) {
    return this.service.publish(id, dto, user.id);
  }

  @Delete(':id')
  @UseGuards(AuthGuard)
  @ApiCookieAuth()
  @ApiOperation({ summary: 'Удалить свой словарь (soft delete: status = deleted)' })
  @ApiOkResponse({ type: DeleteResultDto })
  @ApiUnauthorizedResponse({ description: 'Нет действующей сессии' })
  @ApiForbiddenResponse({ description: 'Словарь принадлежит другому пользователю' })
  remove(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: SessionUser) {
    return this.service.remove(id, user.id);
  }

  @Post(':id/like')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @ApiCookieAuth()
  @ApiOperation({ summary: 'Поставить (like = 1) или снять (like = 0) лайк' })
  @ApiOkResponse({ type: LikeResultDto })
  @ApiUnauthorizedResponse({ description: 'Нет действующей сессии' })
  like(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: LikeDictDto,
    @CurrentUser() user: SessionUser,
  ) {
    return this.service.setLike(id, dto, user.id);
  }
}
