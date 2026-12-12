// src/album/album.service.ts
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import { decodeCursor, encodeCursor } from '../common/utils/cursor.util.js';
import { Album } from '../entities/album.entity.js';
import { Tag } from '../entities/tag.entity.js';
import { Image } from '../entities/image.entity.js';
import { User } from '../entities/user.entity.js';
import { AlbumReport } from '../entities/album-report.entity.js';
import { AlbumVisibility } from '../enums/album-visibility.enum.js';
import { AlbumReviewStatus } from '../enums/album-review-status.enum.js';
import { ReportStatus } from '../enums/report-status.enum.js';
import { ImageStatus } from '../enums/image-status.enum.js';
import { Role } from '../enums/role.enum.js';
import { canManageTarget, isStaff, isAtLeast } from '../common/utils/role.util.js';
import { API_PREFIX } from '../common/constants.js';
import { ReviewExemptionService } from '../review/review-exemption.service.js';
import { AlbumReactionService } from './album-reaction.service.js';
import type { AlbumReactionSummary } from './album-reaction.service.js';
import { CreateAlbumDto } from './dto/create-album.dto.js';
import { UpdateAlbumDto } from './dto/update-album.dto.js';
import { ListAlbumsQueryDto } from './dto/list-albums-query.dto.js';
import { SearchAlbumsQueryDto } from './dto/search-albums-query.dto.js';
import { ReviewAlbumDto } from './dto/review-album.dto.js';
import { AlbumReactionDto } from './dto/album-reaction.dto.js';
import type { AuthenticatedUser } from '../auth/interfaces/jwt-payload.interface.js';

const EMPTY_REACTION: AlbumReactionSummary = {
  likeCount: 0,
  favoriteCount: 0,
  likedByMe: false,
  favoritedByMe: false,
};

@Injectable()
export class AlbumService {
  private readonly logger = new Logger(AlbumService.name);

  constructor(
    @InjectRepository(Album)
    private albumRepository: Repository<Album>,
    @InjectRepository(Tag)
    private tagRepository: Repository<Tag>,
    @InjectRepository(Image)
    private imageRepository: Repository<Image>,
    @InjectRepository(User)
    private userRepository: Repository<User>,
    @InjectRepository(AlbumReport)
    private reportRepository: Repository<AlbumReport>,
    private reactionService: AlbumReactionService,
    private reviewExemption: ReviewExemptionService,
  ) {}

  async create(dto: CreateAlbumDto, currentUser: any) {
    const tags = await this.resolveTags(dto.tags ?? []);

    const album = this.albumRepository.create({
      title: dto.title,
      description: dto.description ?? null,
      visibility: dto.visibility ?? AlbumVisibility.PUBLIC,
      ownerId: currentUser.id,
      locked: false,
      tags,
    });

    const saved = await this.albumRepository.save(album);
    this.logger.log(`用户 ${currentUser.id} 创建图集: ${saved.id}`);
    return this.detailDto(await this.loadDetail(saved.id), currentUser);
  }

  async findAll(query: ListAlbumsQueryDto, currentUser: any) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const totalQb = this.albumRepository.createQueryBuilder('album');
    this.applyVisibility(totalQb, currentUser);
    const total = await totalQb.getCount();

    const qb = this.albumRepository.createQueryBuilder('album')
      .leftJoinAndSelect('album.tags', 'tag')
      .leftJoinAndSelect('album.owner', 'owner')
      .loadRelationIdAndMap('album.imageIds', 'album.images');
    this.applyVisibility(qb, currentUser);

    let albums: Album[];
    let nextCursor: string | null = null;
    if (query.cursor) {
      const cursor = decodeCursor(query.cursor);
      const rows = await qb
        .andWhere(
          '(album.createdAt < :cursorAt OR (album.createdAt = :cursorAt AND album.id < :cursorId))',
          { cursorAt: cursor.createdAt, cursorId: cursor.id },
        )
        .orderBy('album.createdAt', 'DESC')
        .addOrderBy('album.id', 'DESC')
        .take(limit + 1)
        .getMany();
      const hasMore = rows.length > limit;
      albums = hasMore ? rows.slice(0, limit) : rows;
      const last = albums[albums.length - 1];
      nextCursor = hasMore && last ? encodeCursor(last.createdAt, last.id) : null;
    } else {
      albums = await qb
        .skip((page - 1) * limit)
        .take(limit)
        .orderBy('album.createdAt', 'DESC')
        .addOrderBy('album.id', 'DESC')
        .getMany();
    }

    const reactions = await this.reactionService.getMany(
      albums.map((a) => a.id),
      currentUser?.id,
    );
    const coverIds = await this.resolveCoverImageIds(albums);

    return {
      data: albums.map((a) => this.toSummaryDto(a, reactions.get(a.id), coverIds.get(a.id) ?? null)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      nextCursor,
    };
  }

  async search(query: SearchAlbumsQueryDto, currentUser: any) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    let tagAlbumIds: string[] | null = null;
    if (query.tags && query.tags.length > 0) {
      const tagRows = await this.albumRepository.createQueryBuilder('album')
        .innerJoin('album.tags', 't')
        .where('t.name IN (:...tags)', { tags: query.tags })
        .groupBy('album.id')
        .having('COUNT(DISTINCT t.id) = :tagCount', { tagCount: query.tags.length })
        .select('album.id', 'id')
        .getRawMany();
      tagAlbumIds = tagRows.map((r) => r.id);
      if (tagAlbumIds.length === 0) {
        return { data: [], total: 0, page, limit, totalPages: 0, nextCursor: null };
      }
    }

    const totalQb = this.albumRepository.createQueryBuilder('album');
    this.applyVisibility(totalQb, currentUser);
    if (query.q) {
      totalQb.andWhere('(album.title ILIKE :q OR album.description ILIKE :q)', { q: `%${query.q}%` });
    }
    if (tagAlbumIds) {
      totalQb.andWhere('album.id IN (:...tagAlbumIds)', { tagAlbumIds });
    }
    const total = await totalQb.getCount();

    const qb = this.albumRepository.createQueryBuilder('album')
      .leftJoinAndSelect('album.tags', 'tag')
      .leftJoinAndSelect('album.owner', 'owner')
      .loadRelationIdAndMap('album.imageIds', 'album.images');
    this.applyVisibility(qb, currentUser);
    if (query.q) {
      qb.andWhere('(album.title ILIKE :q OR album.description ILIKE :q)', { q: `%${query.q}%` });
    }
    if (tagAlbumIds) {
      qb.andWhere('album.id IN (:...tagAlbumIds)', { tagAlbumIds });
    }

    if (query.cursor) {
      const decoded = decodeCursor(query.cursor);
      qb.andWhere('(album.createdAt < :cursorAt OR (album.createdAt = :cursorAt AND album.id < :cursorId))', {
        cursorAt: decoded.createdAt,
        cursorId: decoded.id,
      }).take(limit + 1);
    } else {
      qb.skip((page - 1) * limit).take(limit);
    }

    const rows = await qb
      .orderBy('album.createdAt', 'DESC')
      .addOrderBy('album.id', 'DESC')
      .getMany();

    const hasMore = Boolean(query.cursor) && rows.length > limit;
    const albums = hasMore ? rows.slice(0, limit) : rows;
    const last = albums[albums.length - 1];
    const nextCursor = hasMore && last ? encodeCursor(last.createdAt, last.id) : null;

    const reactions = await this.reactionService.getMany(
      albums.map((a) => a.id),
      currentUser?.id,
    );
    const coverIds = await this.resolveCoverImageIds(albums);

    return {
      data: albums.map((a) => this.toSummaryDto(a, reactions.get(a.id), coverIds.get(a.id) ?? null)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      nextCursor,
    };
  }

  async findOne(id: string, currentUser: any) {
    const album = await this.loadDetail(id);
    if (album.visibility === AlbumVisibility.PRIVATE
      && album.ownerId !== currentUser?.id
      && !isStaff(currentUser?.role)) {
      throw new NotFoundException('图集不存在');
    }
    if (this.isHiddenByReview(album, currentUser)) {
      throw new NotFoundException('图集不存在');
    }
    return this.detailDto(album, currentUser);
  }

  async update(id: string, dto: UpdateAlbumDto, currentUser: any) {
    const album = await this.albumRepository.findOne({
      where: { id },
      relations: { owner: true, tags: true },
    });
    if (!album) throw new NotFoundException('图集不存在');

    const isOwner = await this.assertCanEdit(album, currentUser);

    const hasChanges =
      dto.title !== undefined
      || dto.description !== undefined
      || dto.visibility !== undefined
      || dto.tags !== undefined;
    if (hasChanges) this.consumeReviewEdit(album, isOwner);

    if (dto.title !== undefined) album.title = dto.title;
    if (dto.description !== undefined) album.description = dto.description;
    if (dto.visibility !== undefined) {
      if (!isOwner && !isAtLeast(currentUser.role, Role.ADMIN)) {
        throw new ForbiddenException('仅管理员及以上可修改图集可见性');
      }
      album.visibility = dto.visibility;
      if (!isOwner) {
        album.locked = dto.visibility === AlbumVisibility.PRIVATE;
      }
    }
    if (dto.tags !== undefined) {
      album.tags = await this.resolveTags(dto.tags);
    }
    if (dto.coverImageId !== undefined) {
      if (dto.coverImageId === null) {
        album.coverImageId = null;
      } else {
        // 只接受图集内的图片，避免把别人的图片或任意 id 挂成封面
        const inAlbum = await this.albumRepository
          .createQueryBuilder('album')
          .innerJoin('album.images', 'image', 'image.id = :imageId', {
            imageId: dto.coverImageId,
          })
          .where('album.id = :id', { id })
          .getCount();
        if (!inAlbum) throw new BadRequestException('封面图片必须先加入该图集');
        album.coverImageId = dto.coverImageId;
      }
    }

    await this.albumRepository.save(album);
    return this.detailDto(await this.loadDetail(id), currentUser);
  }

  async unlock(id: string, currentUser: any) {
    const album = await this.albumRepository.findOne({
      where: { id },
      relations: { owner: true },
    });
    if (!album) throw new NotFoundException('图集不存在');

    if (!isAtLeast(currentUser.role, Role.ADMIN)) {
      throw new ForbiddenException('仅管理员及以上可解锁图集');
    }

    let ownerRole: Role | undefined = album.owner?.role;
    if (!ownerRole) {
      const owner = await this.userRepository.findOne({ where: { id: album.ownerId } });
      ownerRole = owner?.role;
    }
    if (!ownerRole || !canManageTarget(currentUser.role, ownerRole)) {
      throw new ForbiddenException('无权解锁该图集');
    }

    album.locked = false;
    album.visibility = AlbumVisibility.PUBLIC;
    await this.albumRepository.save(album);
    this.logger.log(`管理员 ${currentUser.id} 解锁图集 ${id}`);
    return this.detailDto(await this.loadDetail(id), currentUser);
  }

  async remove(id: string, currentUser: any): Promise<void> {
    const album = await this.albumRepository.findOne({
      where: { id },
      relations: { owner: true },
    });
    if (!album) throw new NotFoundException('图集不存在');

    await this.assertCanEdit(album, currentUser);

    await this.albumRepository.remove(album);
    this.logger.log(`图集 ${id} 已被删除`);
  }

  async addImages(id: string, imageIds: string[], currentUser: any) {
    const album = await this.albumRepository.findOne({
      where: { id },
      relations: { owner: true, images: true },
    });
    if (!album) throw new NotFoundException('图集不存在');

    const isOwner = await this.assertCanEdit(album, currentUser);

    const images = await this.imageRepository.find({ where: { id: In(imageIds) } });
    if (images.length !== imageIds.length) {
      throw new BadRequestException('部分图片不存在');
    }

    for (const image of images) {
      if (image.status === ImageStatus.REJECTED) {
        throw new BadRequestException(`图片 ${image.id} 已被拒绝，无法归档`);
      }
      // 待审图片只允许进入图集所有者自己的图集：图集评审是「他人复核」，
      // 别人的待审图混进来会让自审检查失去意义。
      if (image.status === ImageStatus.PENDING && image.userId !== album.ownerId) {
        throw new BadRequestException(`图片 ${image.id} 不属于图集创建者，无法归档待审图片`);
      }
      if (isOwner && image.userId !== album.ownerId) {
        throw new BadRequestException(`图片 ${image.id} 不属于当前用户，无法归档`);
      }
    }

    const existingIds = new Set(album.images.map((i) => i.id));
    const newImages = images.filter((i) => !existingIds.has(i.id));
    if (newImages.length > 0) {
      this.consumeReviewEdit(album, isOwner);
      album.images = [...album.images, ...newImages];

      // 归档待审图片说明图集内容变了，自动送进整集评审，审核台才能在
      // 待评审名单里看到图集内的图片；已驳回的图集仍走 submit-review，
      // 给所有者留出集中修改的余地。
      const hasNewPending = newImages.some((i) => i.status === ImageStatus.PENDING);
      const shouldEnterReview = hasNewPending
        && (album.reviewStatus === AlbumReviewStatus.NONE
          || album.reviewStatus === AlbumReviewStatus.APPROVED);
      if (shouldEnterReview) this.enterReview(album);
    }

    await this.albumRepository.save(album);
    return this.detailDto(await this.loadDetail(id), currentUser);
  }

  async removeImages(id: string, imageIds: string[], currentUser: any) {
    const album = await this.albumRepository.findOne({
      where: { id },
      relations: { owner: true, images: true },
    });
    if (!album) throw new NotFoundException('图集不存在');

    const isOwner = await this.assertCanEdit(album, currentUser);

    const remainingImages = album.images.filter((i) => !imageIds.includes(i.id));
    if (remainingImages.length !== album.images.length) this.consumeReviewEdit(album, isOwner);
    album.images = remainingImages;
    // 封面图被移出图集后不能再指向它，否则缩略图会 404
    if (album.coverImageId && imageIds.includes(album.coverImageId)) {
      album.coverImageId = null;
    }

    await this.albumRepository.save(album);
    return this.detailDto(await this.loadDetail(id), currentUser);
  }

  async createTag(name: string): Promise<Tag> {
    const existing = await this.tagRepository.findOne({ where: { name } });
    if (existing) {
      throw new ConflictException('标签已存在');
    }
    const tag = this.tagRepository.create({ name });
    return await this.tagRepository.save(tag);
  }

  async findAllTags(): Promise<Tag[]> {
    return await this.tagRepository.find({ order: { name: 'ASC' } });
  }

  async removeTag(id: string): Promise<void> {
    const tag = await this.tagRepository.findOne({ where: { id } });
    if (!tag) throw new NotFoundException('标签不存在');

    const albums = await this.albumRepository
      .createQueryBuilder('album')
      .leftJoinAndSelect('album.tags', 'tag')
      .where('tag.id = :tagId', { tagId: id })
      .getMany();

    for (const album of albums) {
      album.tags = album.tags.filter((t) => t.id !== id);
      await this.albumRepository.save(album);
    }

    await this.tagRepository.remove(tag);
    this.logger.log(`标签 ${tag.name} 已被删除`);
  }

  async removeAllByUser(userId: string): Promise<void> {
    const albums = await this.albumRepository.find({ where: { ownerId: userId } });
    for (const album of albums) {
      await this.albumRepository.remove(album);
    }
    this.logger.log(`已清理用户 ${userId} 的 ${albums.length} 个图集`);
  }

  private async resolveTags(names: string[]): Promise<Tag[]> {
    if (!names || names.length === 0) return [];
    const unique = [...new Set(names)];
    const tags = await this.tagRepository.find({ where: { name: In(unique) } });
    const found = new Set(tags.map((t) => t.name));
    const missing = unique.filter((n) => !found.has(n));
    if (missing.length > 0) {
      throw new BadRequestException(`标签不存在: ${missing.join(', ')}`);
    }
    return tags;
  }

  private async assertCanEdit(album: Album, currentUser: any): Promise<boolean> {
    const isOwner = album.ownerId === currentUser.id;
    if (isOwner) {
      if (album.locked) {
        throw new ForbiddenException('图集已被管理员锁定，无法修改');
      }
      return true;
    }

    let ownerRole: Role | undefined = album.owner?.role;
    if (!ownerRole) {
      const owner = await this.userRepository.findOne({ where: { id: album.ownerId } });
      ownerRole = owner?.role;
    }
    if (!ownerRole || !canManageTarget(currentUser.role, ownerRole)) {
      throw new ForbiddenException('无权修改该图集');
    }
    return false;
  }

  private applyVisibility(qb: any, currentUser: any) {
    if (isStaff(currentUser?.role)) return;
    // 用 andWhere：可见性只是筛选条件之一，调用方后续还会追加 title/tag 等 andWhere，
    // 用 where 会把已有条件整段覆盖掉。
    const hiddenReview = [AlbumReviewStatus.PENDING, AlbumReviewStatus.REJECTED];
    if (currentUser) {
      qb.andWhere('(album.visibility = :pub OR album.ownerId = :uid)', {
        pub: AlbumVisibility.PUBLIC,
        uid: currentUser.id,
      });
      // 待评审 / 已驳回的图集对非所有者隐藏：图集一旦因举报核实或新增待审图
      // 进入评审，就先从公开列表下线，评审通过后再出现。
      qb.andWhere('(album.ownerId = :uid OR album.reviewStatus NOT IN (:...hiddenReview))', {
        uid: currentUser.id,
        hiddenReview,
      });
    } else {
      qb.andWhere('album.visibility = :pub', { pub: AlbumVisibility.PUBLIC });
      qb.andWhere('album.reviewStatus NOT IN (:...hiddenReview)', { hiddenReview });
    }
  }

  private async loadDetail(id: string): Promise<Album> {
    const album = await this.albumRepository.findOne({
      where: { id },
      relations: { owner: true, tags: true, images: true },
    });
    if (!album) throw new NotFoundException('图集不存在');
    return album;
  }

  async findFavorites(query: ListAlbumsQueryDto, currentUser: AuthenticatedUser) {
    return this.findAlbumsByReaction('favorites', query, currentUser);
  }

  async findLiked(query: ListAlbumsQueryDto, currentUser: AuthenticatedUser) {
    return this.findAlbumsByReaction('likes', query, currentUser);
  }

  async likeAlbum(id: string, currentUser: AuthenticatedUser): Promise<AlbumReactionDto> {
    await this.findVisibleAlbum(id, currentUser);
    const summary = await this.reactionService.like(id, currentUser.id);
    return { albumId: id, ...summary };
  }

  async unlikeAlbum(id: string, currentUser: AuthenticatedUser): Promise<AlbumReactionDto> {
    await this.findVisibleAlbum(id, currentUser);
    const summary = await this.reactionService.unlike(id, currentUser.id);
    return { albumId: id, ...summary };
  }

  async favoriteAlbum(id: string, currentUser: AuthenticatedUser): Promise<AlbumReactionDto> {
    await this.findVisibleAlbum(id, currentUser);
    const summary = await this.reactionService.favorite(id, currentUser.id);
    return { albumId: id, ...summary };
  }

  async unfavoriteAlbum(id: string, currentUser: AuthenticatedUser): Promise<AlbumReactionDto> {
    await this.findVisibleAlbum(id, currentUser);
    const summary = await this.reactionService.unfavorite(id, currentUser.id);
    return { albumId: id, ...summary };
  }

  async findPendingReviews(
    query: ListAlbumsQueryDto,
    currentUser?: AuthenticatedUser,
  ) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const total = await this.albumRepository.count({
      where: { reviewStatus: AlbumReviewStatus.PENDING },
    });

    let albums: Album[];
    let nextCursor: string | null = null;

    if (query.cursor) {
      const decoded = decodeCursor(query.cursor);
      const rows = await this.albumRepository
        .createQueryBuilder('album')
        .leftJoinAndSelect('album.owner', 'owner')
        .leftJoinAndSelect('album.tags', 'tags')
        .leftJoinAndSelect('album.images', 'images')
        .where('album.reviewStatus = :status', { status: AlbumReviewStatus.PENDING })
        .andWhere(
          '(album.reviewSubmittedAt > :cursorAt OR (album.reviewSubmittedAt = :cursorAt AND album.id > :cursorId))',
          { cursorAt: decoded.createdAt, cursorId: decoded.id },
        )
        .orderBy('album.reviewSubmittedAt', 'ASC')
        .addOrderBy('album.id', 'ASC')
        .take(limit + 1)
        .getMany();
      const hasMore = rows.length > limit;
      albums = hasMore ? rows.slice(0, limit) : rows;
      const last = albums[albums.length - 1];
      nextCursor = hasMore && last
        ? encodeCursor(last.reviewSubmittedAt ?? last.createdAt, last.id)
        : null;
    } else {
      albums = await this.albumRepository.find({
        where: { reviewStatus: AlbumReviewStatus.PENDING },
        relations: { owner: true, tags: true, images: true },
        order: { reviewSubmittedAt: 'ASC', id: 'ASC' },
        skip: (page - 1) * limit,
        take: limit,
      });
    }

    const albumIds = albums.map((a) => a.id);
    const reactions = await this.reactionService.getMany(albumIds, currentUser?.id);

    const reports = albumIds.length
      ? await this.reportRepository.find({
          where: { albumId: In(albumIds), status: ReportStatus.VERIFIED },
          relations: { reporter: true },
          order: { createdAt: 'DESC' },
        })
      : [];
    const reportsByAlbum = new Map<string, AlbumReport[]>();
    for (const report of reports) {
      const list = reportsByAlbum.get(report.albumId) ?? [];
      list.push(report);
      reportsByAlbum.set(report.albumId, list);
    }

    return {
      data: albums.map((album) => {
        const albumImages = [...(album.images ?? [])].sort((a, b) => {
          const pendingRank = Number(a.status !== ImageStatus.PENDING)
            - Number(b.status !== ImageStatus.PENDING);
          if (pendingRank !== 0) return pendingRank;
          return a.createdAt.getTime() - b.createdAt.getTime();
        });
        return {
          ...this.toSummaryDto(
            album,
            reactions.get(album.id),
            this.pickCoverImageId(album, album.images ?? []),
          ),
          pendingImageCount: albumImages.filter(
            (image) => image.status === ImageStatus.PENDING,
          ).length,
          // 审核台要在名单页直接看到图集里的图，不能只给一个数量再去详情接口翻
          images: albumImages.map((image) => this.toImageDto(image)),
          reports: (reportsByAlbum.get(album.id) ?? []).map((report) => ({
            id: report.id,
            reason: report.reason,
            detail: report.detail,
            status: report.status,
            reporter: report.reporter
              ? { id: report.reporter.id, username: report.reporter.username }
              : null,
            createdAt: report.createdAt,
          })),
        };
      }),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      nextCursor,
    };
  }

  async submitReview(id: string, currentUser: AuthenticatedUser) {
    const album = await this.albumRepository.findOne({ where: { id } });
    if (!album) throw new NotFoundException('图集不存在');
    if (album.ownerId !== currentUser.id) {
      throw new ForbiddenException('只有图集所有者可以提交评审');
    }
    if (album.reviewStatus === AlbumReviewStatus.PENDING) {
      throw new ConflictException('图集已在待评审名单中，请耐心等待审核');
    }
    if (album.reviewStatus !== AlbumReviewStatus.REJECTED) {
      throw new BadRequestException('只有被驳回的图集需要重新提交评审');
    }

    const result = await this.albumRepository.update(
      { id, reviewStatus: AlbumReviewStatus.REJECTED },
      {
        reviewStatus: AlbumReviewStatus.PENDING,
        reviewSubmittedAt: new Date(),
        reviewRound: () => '"reviewRound" + 1',
        reviewEditUsed: false,
        reviewedBy: null,
        reviewedAt: null,
        reviewRejectReason: null,
      },
    );
    if (!result.affected) {
      throw new ConflictException('图集状态已变更，请刷新后重试');
    }
    this.logger.log(`图集 ${id} 重新提交评审`);
    return this.detailDto(await this.loadDetail(id), currentUser);
  }

  async reviewAlbum(
    id: string,
    dto: ReviewAlbumDto,
    currentUser: AuthenticatedUser,
  ) {
    if (
      dto.status !== AlbumReviewStatus.APPROVED
      && dto.status !== AlbumReviewStatus.REJECTED
    ) {
      throw new BadRequestException('评审结果只能是 approved 或 rejected');
    }
    const reason = dto.reason?.trim();
    if (dto.status === AlbumReviewStatus.REJECTED && !reason) {
      throw new BadRequestException('驳回图集时必须提供原因');
    }
    const rejectImageIds = dto.rejectImageIds ?? [];
    if (dto.status === AlbumReviewStatus.APPROVED && rejectImageIds.length > 0) {
      throw new BadRequestException('通过评审时不能同时下架图片');
    }

    const album = await this.albumRepository.findOne({
      where: { id },
      relations: { owner: true, images: true },
    });
    if (!album) throw new NotFoundException('图集不存在');
    if (album.reviewStatus !== AlbumReviewStatus.PENDING) {
      throw new ConflictException('该图集不在待评审名单中');
    }

    const exempt = await this.reviewExemption.isSelfReviewExempt(
      currentUser.id,
      currentUser.role,
    );
    if (album.ownerId === currentUser.id && !exempt) {
      throw new ForbiddenException('不能审核自己的图集');
    }

    const images = album.images ?? [];
    const imageById = new Map(images.map((image) => [image.id, image]));
    // rejectImageIds 只对「已过审」图片生效：待审图片本来就随整集结果一起处理，
    // 已驳回图片无需重复处理。先校验归属，避免审核员误删别的图集里的图。
    const extraRejectIds = new Set<string>();
    for (const imageId of rejectImageIds) {
      const image = imageById.get(imageId);
      if (!image) {
        throw new BadRequestException(`图片 ${imageId} 不属于该图集`);
      }
      if (image.status === ImageStatus.APPROVED) {
        extraRejectIds.add(imageId);
      }
    }

    const pendingImages = images.filter(
      (image) => image.status === ImageStatus.PENDING,
    );

    // 逐张结论只对待审图片生效；未列出的待审图片沿用整集结果。
    const decisions = new Map<string, AlbumReviewStatus>();
    for (const decision of dto.imageDecisions ?? []) {
      const image = imageById.get(decision.id);
      if (!image) {
        throw new BadRequestException(`图片 ${decision.id} 不属于该图集`);
      }
      if (image.status !== ImageStatus.PENDING) {
        throw new BadRequestException(
          `图片 ${decision.id} 不是待审图片，已过审图片请用 rejectImageIds`,
        );
      }
      decisions.set(decision.id, decision.status);
    }

    const approvedPendingIds: string[] = [];
    const rejectedPendingIds: string[] = [];
    for (const image of pendingImages) {
      const decision = decisions.get(image.id) ?? dto.status;
      if (decision === AlbumReviewStatus.APPROVED) {
        approvedPendingIds.push(image.id);
      } else {
        rejectedPendingIds.push(image.id);
      }
    }

    if (rejectedPendingIds.length > 0 && !reason) {
      throw new BadRequestException('驳回图片时必须填写原因');
    }

    if (!exempt) {
      if (pendingImages.some((image) => image.userId === currentUser.id)) {
        throw new ForbiddenException('待审图片中包含你自己上传的图片，无法整集审核');
      }
      for (const imageId of extraRejectIds) {
        if (imageById.get(imageId)?.userId === currentUser.id) {
          throw new ForbiddenException('不能下架自己上传的图片');
        }
      }
    }

    const now = new Date();
    const rejectReason = reason ?? null;
    // 整集结果为 rejected 时，逐张通过的图片仍然写入 APPROVED，但图集本身保持驳回；
    // 反过来整集通过时逐张驳回的图片会从公开列表中移除。两者互不覆盖。
    const result = await this.albumRepository.manager.transaction(async (manager) => {
      const albumResult = await manager.update(
        Album,
        { id, reviewStatus: AlbumReviewStatus.PENDING },
        {
          reviewStatus: dto.status,
          reviewedBy: currentUser.id,
          reviewedAt: now,
          reviewRejectReason:
            dto.status === AlbumReviewStatus.REJECTED ? rejectReason : null,
        },
      );
      if (!albumResult.affected) {
        throw new ConflictException('图集评审状态已被其他审核员变更，请刷新后重试');
      }

      let approvedImages = 0;
      let rejectedImages = 0;
      if (approvedPendingIds.length > 0) {
        // 带 status: PENDING 作为并发条件：同一张图可能刚被单图审核处理过，
        // 不能被整集结果覆盖。affected 也是本次真正改动的图片数。
        const approvedResult = await manager.update(
          Image,
          { id: In(approvedPendingIds), status: ImageStatus.PENDING },
          {
            status: ImageStatus.APPROVED,
            reviewedBy: currentUser.id,
            rejectReason: null,
          },
        );
        approvedImages += approvedResult.affected ?? 0;
      }
      if (rejectedPendingIds.length > 0) {
        const rejectedResult = await manager.update(
          Image,
          { id: In(rejectedPendingIds), status: ImageStatus.PENDING },
          {
            status: ImageStatus.REJECTED,
            reviewedBy: currentUser.id,
            rejectReason,
          },
        );
        rejectedImages += rejectedResult.affected ?? 0;
      }

      if (extraRejectIds.size > 0) {
        const extraResult = await manager.update(
          Image,
          { id: In([...extraRejectIds]), status: ImageStatus.APPROVED },
          {
            status: ImageStatus.REJECTED,
            reviewedBy: currentUser.id,
            rejectReason,
          },
        );
        rejectedImages += extraResult.affected ?? 0;
      }

      // 一次评审把图集上所有未结举报一并结案：已核实的转 resolved，
      // 未核实的转 dismissed。否则残留的 pending 举报可以在评审结束后
      // 再次被 verify，把已经处置过的图集重新拉回队列。
      const resolutionNote =
        dto.status === AlbumReviewStatus.APPROVED
          ? '图集评审通过'
          : `图集评审驳回：${rejectReason}`;
      await manager.update(
        AlbumReport,
        { albumId: id, status: ReportStatus.VERIFIED },
        {
          status: ReportStatus.RESOLVED,
          handledBy: currentUser.id,
          handledAt: now,
          resolutionNote: resolutionNote.slice(0, 500),
        },
      );
      await manager.update(
        AlbumReport,
        { albumId: id, status: ReportStatus.PENDING },
        {
          status: ReportStatus.DISMISSED,
          handledBy: currentUser.id,
          handledAt: now,
          resolutionNote: '图集评审已结束，未核实的举报自动驳回',
        },
      );

      return { approvedImages, rejectedImages };
    });

    this.logger.log(`图集 ${id} 整集评审: ${dto.status}`);
    return {
      message:
        dto.status === AlbumReviewStatus.APPROVED ? '图集评审通过' : '图集评审未通过',
      approvedImages: result.approvedImages,
      rejectedImages: result.rejectedImages,
      album: await this.detailDto(await this.loadDetail(id), currentUser),
    };
  }

  private async findAlbumsByReaction(
    relation: 'favorites' | 'likes',
    query: ListAlbumsQueryDto,
    currentUser: AuthenticatedUser,
  ) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const countQb = this.albumRepository
      .createQueryBuilder('album')
      .innerJoin(`album.${relation}`, 'reaction', 'reaction.userId = :userId', {
        userId: currentUser.id,
      });
    this.applyVisibility(countQb, currentUser);
    const total = await countQb.getCount();

    // 不能直接对实体分页并按 reaction.createdAt 排序：skip/take 会让 TypeORM 生成
    // distinctAlias 子查询，而 reaction.createdAt 是 join 别名、不在子查询列里，
    // 会报 `字段 distinctAlias.reaction_createdAt 不存在`。这里先取分页 id，再按 id 加载实体。
    const idQb = this.albumRepository
      .createQueryBuilder('album')
      .innerJoin(`album.${relation}`, 'reaction', 'reaction.userId = :userId', {
        userId: currentUser.id,
      })
      .select('album.id', 'id')
      .addSelect('reaction.createdAt', 'reactionCreatedAt');
    this.applyVisibility(idQb, currentUser);

    if (query.cursor) {
      const decoded = decodeCursor(query.cursor);
      idQb
        .andWhere(
          '(reaction.createdAt < :cursorAt OR (reaction.createdAt = :cursorAt AND album.id < :cursorId))',
          { cursorAt: decoded.createdAt, cursorId: decoded.id },
        )
        .take(limit + 1);
    } else {
      idQb.skip((page - 1) * limit).take(limit);
    }

    const rows = await idQb
      .orderBy('reaction.createdAt', 'DESC')
      .addOrderBy('album.id', 'DESC')
      .getRawMany<{ id: string; reactionCreatedAt: string }>();
    const hasMore = Boolean(query.cursor) && rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const ids = pageRows.map((row) => row.id);
    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor = hasMore && lastRow
      ? encodeCursor(lastRow.reactionCreatedAt, lastRow.id)
      : null;

    let albums: Album[] = [];
    if (ids.length > 0) {
      const loaded = await this.albumRepository
        .createQueryBuilder('album')
        .leftJoinAndSelect('album.tags', 'tag')
        .leftJoinAndSelect('album.owner', 'owner')
        .loadRelationIdAndMap('album.imageIds', 'album.images')
        .where('album.id IN (:...ids)', { ids })
        .getMany();
      const byId = new Map(loaded.map((album) => [album.id, album]));
      albums = ids
        .map((id) => byId.get(id))
        .filter((album): album is Album => !!album);
    }

    const reactions = await this.reactionService.getMany(
      albums.map((a) => a.id),
      currentUser.id,
    );
    const coverIds = await this.resolveCoverImageIds(albums);

    return {
      data: albums.map((a) => this.toSummaryDto(a, reactions.get(a.id), coverIds.get(a.id) ?? null)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      nextCursor,
    };
  }

  private async findVisibleAlbum(id: string, currentUser?: AuthenticatedUser) {
    const album = await this.albumRepository.findOne({
      where: { id },
      select: { id: true, visibility: true, ownerId: true, reviewStatus: true },
    });
    if (!album) throw new NotFoundException('图集不存在');
    const isStaffViewer = !!currentUser && isStaff(currentUser.role);
    if (
      album.visibility === AlbumVisibility.PRIVATE
      && album.ownerId !== currentUser?.id
      && !isStaffViewer
    ) {
      throw new NotFoundException('图集不存在');
    }
    if (this.isHiddenByReview(album, currentUser)) {
      throw new NotFoundException('图集不存在');
    }
    return album;
  }

  private consumeReviewEdit(album: Album, isOwner: boolean): void {
    if (!isOwner) return;
    if (album.reviewStatus === AlbumReviewStatus.PENDING) {
      album.reviewEditUsed = true;
      return;
    }
    if (album.reviewStatus === AlbumReviewStatus.REJECTED) {
      if (album.reviewEditUsed) {
        throw new ForbiddenException('本次评审的修改机会已用完，请重新提交评审');
      }
      album.reviewEditUsed = true;
    }
  }

  /** 图集进入待评审：重置本轮修改机会与审核结论，并递增轮次。 */
  private enterReview(album: Album): void {
    album.reviewStatus = AlbumReviewStatus.PENDING;
    album.reviewSubmittedAt = new Date();
    album.reviewRound += 1;
    album.reviewEditUsed = false;
    album.reviewedBy = null;
    album.reviewedAt = null;
    album.reviewRejectReason = null;
  }

  /**
   * 待评审 / 已驳回的图集只对所有者与 staff 可见。
   * 图集因举报核实或新增待审图进入评审后先下线，评审通过再回到公开列表。
   */
  private isHiddenByReview(
    album: Pick<Album, 'ownerId' | 'reviewStatus'>,
    currentUser?: AuthenticatedUser,
  ): boolean {
    if (currentUser && isStaff(currentUser.role)) return false;
    if (currentUser?.id && album.ownerId === currentUser.id) return false;
    return album.reviewStatus === AlbumReviewStatus.PENDING
      || album.reviewStatus === AlbumReviewStatus.REJECTED;
  }

  /** 图集里图片的统一投影，详情与待评审名单共用。 */
  private toImageDto(image: Image) {
    return {
      id: image.id,
      filename: image.filename,
      thumbnailPath: image.thumbnailPath,
      thumbnailUrl: `/${API_PREFIX}/images/${image.id}/thumbnail`,
      status: image.status,
    };
  }

  private async detailDto(album: Album, currentUser?: AuthenticatedUser) {
    const reaction = await this.reactionService.getOne(album.id, currentUser?.id);
    return this.toDetailDto(album, currentUser, reaction);
  }

  /**
   * 封面解析规则：所有者自选的封面优先（且必须还在图集里），
   * 否则回退到图集内最早的一张已过审图片；都没有就返回 null，由前端显示占位封面。
   */
  private pickCoverImageId(album: { coverImageId?: string | null }, images: Image[]): string | null {
    const cover = album.coverImageId ?? null;
    if (cover && images.some((image) => image.id === cover)) return cover;
    const ordered = [...images].sort((a, b) => {
      const diff = a.createdAt.getTime() - b.createdAt.getTime();
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });
    return ordered.find((image) => image.status === ImageStatus.APPROVED)?.id ?? null;
  }

  /** 列表接口没有加载整组图片，批量查一次每个图集最早的一张已过审图片作为回退封面。 */
  private async resolveCoverImageIds(albums: Album[]): Promise<Map<string, string | null>> {
    const result = new Map<string, string | null>();
    if (!albums.length) return result;

    const ids = albums.map((album) => album.id);
    const rows = await this.albumRepository
      .createQueryBuilder('album')
      .innerJoin('album.images', 'image')
      .select('album.id', 'albumId')
      .addSelect('image.id', 'imageId')
      .where('album.id IN (:...ids)', { ids })
      .andWhere('image.status = :approved', { approved: ImageStatus.APPROVED })
      .orderBy('image.createdAt', 'ASC')
      .addOrderBy('image.id', 'ASC')
      .getRawMany<{ albumId: string; imageId: string }>();

    const firstApproved = new Map<string, string>();
    for (const row of rows) {
      if (!firstApproved.has(row.albumId)) firstApproved.set(row.albumId, row.imageId);
    }
    for (const album of albums) {
      const cover = (album as any).coverImageId as string | null | undefined;
      result.set(album.id, cover && cover.length > 0 ? cover : firstApproved.get(album.id) ?? null);
    }
    return result;
  }

  private toSummaryDto(
    album: any,
    reaction?: AlbumReactionSummary,
    coverImageId?: string | null,
  ) {
    const stats = reaction ?? EMPTY_REACTION;
    return {
      id: album.id,
      title: album.title,
      description: album.description,
      visibility: album.visibility,
      locked: album.locked,
      ownerId: album.ownerId,
      owner: album.owner ? { id: album.owner.id, username: album.owner.username } : null,
      tags: (album.tags ?? []).map((t: Tag) => ({ id: t.id, name: t.name })),
      imageCount: album.imageIds?.length ?? album.images?.length ?? 0,
      coverImageId: coverImageId ?? null,
      ...stats,
      reviewStatus: album.reviewStatus,
      reviewEditUsed: album.reviewEditUsed,
      reviewSubmittedAt: album.reviewSubmittedAt,
      reviewRound: album.reviewRound,
      reviewedAt: album.reviewedAt,
      reviewRejectReason: album.reviewRejectReason,
      createdAt: album.createdAt,
      updatedAt: album.updatedAt,
    };
  }

  private toDetailDto(
    album: Album,
    currentUser?: any,
    reaction?: AlbumReactionSummary,
  ) {
    // 图集里的图片会因改稿重新回到待审核，游客与无关用户不应从图集里看到未过审的图片
    const canSeeAllImages =
      isStaff(currentUser?.role) || (!!currentUser?.id && currentUser.id === album.ownerId);
    const stats = reaction ?? EMPTY_REACTION;
    const visibleImages = (album.images ?? []).filter(
      (i) => canSeeAllImages || i.status === ImageStatus.APPROVED,
    );
    const coverImageId = this.pickCoverImageId(album, canSeeAllImages ? album.images ?? [] : visibleImages);
    const coverImage = coverImageId
      ? visibleImages.find((image) => image.id === coverImageId) ?? null
      : null;
    return {
      id: album.id,
      title: album.title,
      description: album.description,
      visibility: album.visibility,
      locked: album.locked,
      ownerId: album.ownerId,
      owner: album.owner ? { id: album.owner.id, username: album.owner.username } : null,
      tags: (album.tags ?? []).map((t) => ({ id: t.id, name: t.name })),
      images: visibleImages.map((i) => this.toImageDto(i)),
      coverImageId: coverImage ? coverImage.id : null,
      coverImage: coverImage ? this.toImageDto(coverImage) : null,
      ...stats,
      reviewStatus: album.reviewStatus,
      reviewEditUsed: album.reviewEditUsed,
      reviewSubmittedAt: album.reviewSubmittedAt,
      reviewRound: album.reviewRound,
      reviewedAt: album.reviewedAt,
      reviewRejectReason: album.reviewRejectReason,
      createdAt: album.createdAt,
      updatedAt: album.updatedAt,
    };
  }
}
