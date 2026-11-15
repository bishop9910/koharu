// src/album/album-reaction.service.ts
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AlbumLike } from '../entities/album-like.entity.js';
import { AlbumFavorite } from '../entities/album-favorite.entity.js';
import { Album } from '../entities/album.entity.js';

export interface AlbumReactionSummary {
  likeCount: number;
  favoriteCount: number;
  likedByMe: boolean;
  favoritedByMe: boolean;
}

function emptySummary(): AlbumReactionSummary {
  return { likeCount: 0, favoriteCount: 0, likedByMe: false, favoritedByMe: false };
}

/**
 * 图集点赞与收藏。
 *
 * 写操作幂等：重复点赞/收藏不会报错，也不会产生第二行（唯一约束兜底）；
 * 取消一个本来就不存在的点赞同样按成功处理，前端无需先查状态。
 *
 * 计数冗余在 albums.likeCount / favoriteCount 上，列表与详情不再对
 * album_likes / album_favorites 做 GROUP BY COUNT；点赞/取消在同一个事务里
 * 同时改关系表与计数，避免高并发下计费漂移。
 */
@Injectable()
export class AlbumReactionService {
  constructor(
    @InjectRepository(AlbumLike)
    private readonly likeRepository: Repository<AlbumLike>,
    @InjectRepository(AlbumFavorite)
    private readonly favoriteRepository: Repository<AlbumFavorite>,
    @InjectRepository(Album)
    private readonly albumRepository: Repository<Album>,
  ) {}

  async like(albumId: string, userId: string): Promise<AlbumReactionSummary> {
    await this.likeRepository.manager.transaction(async (manager) => {
      // ON CONFLICT DO NOTHING 避免并发双击时唯一约束报错把事务打成 aborted；
      // 没有 RETURNING 行说明本来就点过，计数不动。
      const inserted: Array<{ id: string }> = await manager.query(
        'INSERT INTO album_likes ("albumId", "userId") VALUES ($1, $2) '
          + 'ON CONFLICT ("albumId", "userId") DO NOTHING RETURNING id',
        [albumId, userId],
      );
      if (inserted.length === 0) return;

      await manager
        .createQueryBuilder()
        .update(Album)
        .set({ likeCount: () => '"likeCount" + 1' })
        .where('id = :albumId', { albumId })
        .execute();
    });

    return this.getOne(albumId, userId);
  }

  async unlike(albumId: string, userId: string): Promise<AlbumReactionSummary> {
    await this.likeRepository.manager.transaction(async (manager) => {
      const deleted = await manager.delete(AlbumLike, { albumId, userId });
      if (!deleted.affected) return;

      await manager
        .createQueryBuilder()
        .update(Album)
        .set({ likeCount: () => 'GREATEST("likeCount" - 1, 0)' })
        .where('id = :albumId', { albumId })
        .execute();
    });

    return this.getOne(albumId, userId);
  }

  async favorite(albumId: string, userId: string): Promise<AlbumReactionSummary> {
    await this.favoriteRepository.manager.transaction(async (manager) => {
      const inserted: Array<{ id: string }> = await manager.query(
        'INSERT INTO album_favorites ("albumId", "userId") VALUES ($1, $2) '
          + 'ON CONFLICT ("albumId", "userId") DO NOTHING RETURNING id',
        [albumId, userId],
      );
      if (inserted.length === 0) return;

      await manager
        .createQueryBuilder()
        .update(Album)
        .set({ favoriteCount: () => '"favoriteCount" + 1' })
        .where('id = :albumId', { albumId })
        .execute();
    });

    return this.getOne(albumId, userId);
  }

  async unfavorite(albumId: string, userId: string): Promise<AlbumReactionSummary> {
    await this.favoriteRepository.manager.transaction(async (manager) => {
      const deleted = await manager.delete(AlbumFavorite, { albumId, userId });
      if (!deleted.affected) return;

      await manager
        .createQueryBuilder()
        .update(Album)
        .set({ favoriteCount: () => 'GREATEST("favoriteCount" - 1, 0)' })
        .where('id = :albumId', { albumId })
        .execute();
    });

    return this.getOne(albumId, userId);
  }

  async getOne(albumId: string, userId?: string): Promise<AlbumReactionSummary> {
    const map = await this.getMany([albumId], userId);
    return map.get(albumId) ?? emptySummary();
  }

  /**
   * 批量取一页图集的点赞/收藏计数与当前用户状态。
   * 计数直接读 albums 的冗余列，额外只有两次“我是否点过”的查询，避免 N+1。
   */
  async getMany(albumIds: string[], userId?: string): Promise<Map<string, AlbumReactionSummary>> {
    const result = new Map<string, AlbumReactionSummary>();
    for (const albumId of albumIds) result.set(albumId, emptySummary());
    if (albumIds.length === 0) return result;

    const albums = await this.albumRepository.find({
      where: { id: In(albumIds) },
      select: { id: true, likeCount: true, favoriteCount: true },
    });
    for (const album of albums) {
      const item = result.get(album.id);
      if (!item) continue;
      item.likeCount = album.likeCount ?? 0;
      item.favoriteCount = album.favoriteCount ?? 0;
    }

    if (userId) {
      const likedRows = await this.likeRepository.find({
        where: { albumId: In(albumIds), userId },
        select: { albumId: true },
      });
      for (const row of likedRows) {
        const item = result.get(row.albumId);
        if (item) item.likedByMe = true;
      }

      const favoritedRows = await this.favoriteRepository.find({
        where: { albumId: In(albumIds), userId },
        select: { albumId: true },
      });
      for (const row of favoritedRows) {
        const item = result.get(row.albumId);
        if (item) item.favoritedByMe = true;
      }
    }

    return result;
  }
}
