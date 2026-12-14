import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { Repository } from 'typeorm';
import { ArchaismDicts, DictStatus } from './entities/archaism_dict.entity';

export const FEED_COOKIE = 'feedId';
export const FEED_SIZE = 100;

@Injectable()
export class FeedService implements OnModuleDestroy {
  private readonly logger = new Logger(FeedService.name);
  private readonly redis: Redis;
  readonly ttlSec: number;

  constructor(
    config: ConfigService,
    @InjectRepository(ArchaismDicts) private readonly dicts: Repository<ArchaismDicts>,
  ) {
    this.ttlSec = Number(config.get('SESSION_TTL', 3600));
    this.redis = new Redis({
      host: config.get<string>('REDIS_HOST', 'localhost'),
      port: Number(config.get('REDIS_PORT', 6379)),
      password: config.get<string>('REDIS_PASSWORD') || undefined,
      maxRetriesPerRequest: 2,
    });
    this.redis.on('error', (e) => this.logger.error(`Redis: ${e.message}`));
  }

  newFeedId() {
    return randomUUID();
  }

  private key(feedId: string) {
    return `feed:${feedId}`;
  }

    async create(feedId: string): Promise<number[]> {
    const rows: { id: number }[] = await this.dicts.query(
      `SELECT id FROM archaism_dicts WHERE status = $1 ORDER BY random() LIMIT $2`,
      [DictStatus.PUBLISHED, FEED_SIZE],
    );
    const ids = rows.map((r) => r.id);
    const key = this.key(feedId);
    const tx = this.redis.multi().del(key);
    if (ids.length) tx.rpush(key, ...ids.map(String)).expire(key, this.ttlSec);
    await tx.exec();
    return ids;
  }

    async get(feedId: string): Promise<number[]> {
    const ids = (await this.redis.lrange(this.key(feedId), 0, -1)).map(Number);
    if (ids.length) {
      await this.redis.expire(this.key(feedId), this.ttlSec);
      return ids;
    }
    return this.create(feedId);
  }

  async onModuleDestroy() {
    await this.redis.quit().catch(() => undefined);
  }
}
