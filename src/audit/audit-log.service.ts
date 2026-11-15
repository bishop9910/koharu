// src/audit/audit-log.service.ts
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Between, LessThanOrEqual, MoreThanOrEqual, Like } from 'typeorm';
import { AuditLog } from '../entities/audit-log.entity.js';
import { ListAuditLogsQueryDto } from './dto/list-audit-logs-query.dto.js';
import { decodeCursor, encodeCursor } from '../common/utils/cursor.util.js';

@Injectable()
export class AuditLogService {
  private readonly logger = new Logger(AuditLogService.name);

  constructor(
    @InjectRepository(AuditLog)
    private auditLogRepository: Repository<AuditLog>,
  ) {}

  async record(data: Partial<AuditLog>): Promise<void> {
    try {
      const log = this.auditLogRepository.create(data);
      await this.auditLogRepository.save(log);
    } catch (error) {
      this.logger.warn(`审计日志写入失败: ${(error as Error)?.message}`);
    }
  }

  async findAll(query: ListAuditLogsQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;

    const where: Record<string, any> = {};

    if (query.actorId) {
      where.actorId = query.actorId;
    }
    if (query.action) {
      where.action = Like(`%${query.action}%`);
    }
    if (query.from && query.to) {
      where.createdAt = Between(new Date(query.from), new Date(query.to));
    } else if (query.from) {
      where.createdAt = MoreThanOrEqual(new Date(query.from));
    } else if (query.to) {
      where.createdAt = LessThanOrEqual(new Date(query.to));
    }

    const [total, data, nextCursor] = await (async () => {
      const count = await this.auditLogRepository.count({ where });

      const qb = this.auditLogRepository.createQueryBuilder('log');
      if (query.actorId) {
        qb.andWhere('log.actorId = :actorId', { actorId: query.actorId });
      }
      if (query.action) {
        qb.andWhere('log.action ILIKE :action', { action: `%${query.action}%` });
      }
      if (query.from && query.to) {
        qb.andWhere('log.createdAt BETWEEN :from AND :to', {
          from: new Date(query.from),
          to: new Date(query.to),
        });
      } else if (query.from) {
        qb.andWhere('log.createdAt >= :from', { from: new Date(query.from) });
      } else if (query.to) {
        qb.andWhere('log.createdAt <= :to', { to: new Date(query.to) });
      }

      if (query.cursor) {
        const decoded = decodeCursor(query.cursor);
        qb.andWhere('(log.createdAt < :cursorAt OR (log.createdAt = :cursorAt AND log.id < :cursorId))', {
          cursorAt: decoded.createdAt,
          cursorId: decoded.id,
        }).take(limit + 1);
      } else {
        qb.skip(skip).take(limit);
      }

      const rows = await qb
        .orderBy('log.createdAt', 'DESC')
        .addOrderBy('log.id', 'DESC')
        .getMany();
      const hasMore = Boolean(query.cursor) && rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const last = pageRows[pageRows.length - 1];
      return [
        count,
        pageRows,
        hasMore && last ? encodeCursor(last.createdAt, last.id) : null,
      ] as const;
    })();

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      nextCursor,
    };
  }
}
