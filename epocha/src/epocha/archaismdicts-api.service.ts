import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ArchaismDicts, DictStatus } from './entities/archaism_dict.entity';
import { DictLikes } from './entities/dict_like.entity';
import { DictSerializer } from './archaismdict.serializer';
import { CreateDictDto, DictFiltersDto, LikeDictDto, PublishDictDto } from './archaismdict.dto';
import { MinioService } from './minio.service';
import { FeedService } from './feed.service';

export interface UploadedMedia {
  image?: Express.Multer.File[];
  video?: Express.Multer.File[];
}

@Injectable()
export class DictsApiService {
  constructor(
    @InjectRepository(ArchaismDicts) private readonly dicts: Repository<ArchaismDicts>,
    @InjectRepository(DictLikes) private readonly likes: Repository<DictLikes>,
    private readonly minio: MinioService,
    private readonly serializer: DictSerializer,
    private readonly feeds: FeedService,
  ) {}

  async list(filters: DictFiltersDto, userId?: number) {
    const page = filters.page ?? 1;
    const limit = filters.limit ?? 12;
    const query = this.dicts
      .createQueryBuilder('d')
      .where('d.status = :status', { status: DictStatus.PUBLISHED });
    if (filters.startDate) query.andWhere('d.startDate >= :startDate', { startDate: filters.startDate });

    const started = performance.now();
    const total = await query.getCount();
    const items = await query
      .clone()
      .orderBy('d.startDate', 'ASC')
      .addOrderBy('d.id', 'ASC')
      .offset((page - 1) * limit)
      .limit(limit)
      .getMany();

    const counts = new Map<number, number>();
    if (items.length) {
      const rows: { dictId: number; count: string }[] = await this.likes
        .createQueryBuilder('l')
        .select('l.dictId', 'dictId')
        .addSelect('COUNT(*)', 'count')
        .where('l.dictId IN (:...ids)', { ids: items.map((d) => d.id) })
        .groupBy('l.dictId')
        .getRawMany();
      rows.forEach((r) => counts.set(Number(r.dictId), Number(r.count)));
    }
    const timeMs = Math.round((performance.now() - started) * 10) / 10;

    return { total, page, limit, timeMs, data: items.map((d) => this.serializer.list(Object.assign(d, { likesCount: counts.get(d.id) ?? 0 }), userId)) };
  }

  async feed(feedId: string, id?: number, next = false, userId?: number) {
    let ids = await this.feeds.get(feedId);
    if (ids.length === 0) throw new NotFoundException('Лента пуста');

    let position = id === undefined ? 0 : ids.indexOf(id);
    let dictId = id ?? ids[0];
    if (next) {
      if (position < 0) position = 0;
      else if (position + 1 >= ids.length) {
        ids = await this.feeds.create(feedId);
        position = 0;
      } else position += 1;
      dictId = ids[position];
    }

    const dict = await this.dicts.findOne({
      where: { id: dictId, status: DictStatus.PUBLISHED },
      relations: { likes: true },
    });
    if (!dict) throw new NotFoundException(`Словарь с ID ${dictId} не найден в ленте`);

    const nextId = position >= 0 && position + 1 < ids.length ? ids[position + 1] : ids[0];
    return this.serializer.feed(dict, nextId, position >= 0 ? position : null, ids.length, userId);
  }

  async initFeed(feedId: string) {
    const ids = await this.feeds.create(feedId);
    if (ids.length === 0) throw new NotFoundException('Лента пуста');
    return { feedSize: ids.length, firstId: ids[0] };
  }

  async getDraft(userId: number) {
    const draft = await this.dicts.findOne({ where: { userId, status: DictStatus.DRAFT } });
    if (!draft) throw new NotFoundException('Черновик не найден');
    return this.serializer.detail(draft, userId);
  }

  async createDraft(dto: CreateDictDto, files: UploadedMedia, userId: number) {
    const image = files?.image?.[0];
    const video = files?.video?.[0];

    const existing = await this.dicts.findOne({ where: { userId, status: DictStatus.DRAFT } });
    if (!existing && (!image || !video)) {
      throw new BadRequestException('Для нового словаря нужны файлы image и video');
    }

    const newImage = image ? await this.minio.upload(image, 'img') : undefined;
    const newVideo = video ? await this.minio.upload(video, 'vid') : undefined;
    const oldImage = existing?.imageUrl;
    const oldVideo = existing?.videoUrl;

    let saved: ArchaismDicts;
    try {
      if (existing) {
        existing.title = dto.title;
        if (newImage) existing.imageUrl = newImage;
        if (newVideo) existing.videoUrl = newVideo;
        saved = await this.dicts.save(existing);
      } else {
        saved = await this.dicts.save(
          this.dicts.create({
            title: dto.title,
            description: null,
            startDate: null,
            endDate: null,
            imageUrl: newImage,
            videoUrl: newVideo,
            status: DictStatus.DRAFT,
            userId,
          }),
        );
      }
    } catch (e) {
      await this.minio.remove(newImage);
      await this.minio.remove(newVideo);
      throw e;
    }

    if (newImage) await this.minio.remove(oldImage);
    if (newVideo) await this.minio.remove(oldVideo);
    return this.serializer.detail(saved, userId);
  }

  async publish(id: number, dto: PublishDictDto, userId: number) {
    const dict = await this.getOwned(id, userId);
    if (dict.status !== DictStatus.DRAFT) {
      throw new ConflictException('Опубликовать можно только черновик');
    }

    const startDate = dto.startDate ?? dict.startDate;
    const endDate = dto.endDate ?? dict.endDate;
    if (startDate && endDate && endDate < startDate) {
      throw new BadRequestException('Конечная дата не может быть раньше начальной');
    }

    dict.title = dto.title;
    if (dto.description !== undefined) dict.description = dto.description;
    dict.startDate = startDate;
    dict.endDate = endDate;
    dict.status = DictStatus.PUBLISHED;
    dict.publishedAt = new Date();

    return this.serializer.detail(await this.dicts.save(dict), userId);
  }

  async remove(id: number, userId: number) {
    const dict = await this.getOwned(id, userId);
    await this.dicts.update(dict.id, { status: DictStatus.DELETED });
    return { id, message: `Словарь с ID ${id} удалён` };
  }

  async setLike(id: number, dto: LikeDictDto, userId: number) {
    const dict = await this.dicts.findOne({ where: { id } });
    if (!dict || dict.status !== DictStatus.PUBLISHED) {
      throw new NotFoundException(`Опубликованный словарь с ID ${id} не найден`);
    }

    const existing = await this.likes.findOne({ where: { userId, dictId: id } });
    if (dto.like === 1 && !existing) {
      await this.likes.save(this.likes.create({ userId, dictId: id }));
    } else if (dto.like === 0 && existing) {
      await this.likes.delete({ userId, dictId: id });
    }

    const likesCount = await this.likes.count({ where: { dictId: id } });
    return { dictId: id, liked: dto.like, likesCount };
  }

  private async getOwned(id: number, userId: number): Promise<ArchaismDicts> {
    const dict = await this.dicts.findOne({ where: { id } });
    if (!dict || dict.status === DictStatus.DELETED) {
      throw new NotFoundException(`Словарь с ID ${id} не найден`);
    }
    if (dict.userId !== userId) {
      throw new ForbiddenException('Это не ваш словарь');
    }
    return dict;
  }
}
