// src/common/utils/cursor.util.ts
import { BadRequestException } from '@nestjs/common';

export interface CursorPayload {
  createdAt: string;
  id: string;
}

/**
 * 游标里只放排序键（createdAt + id），不暴露偏移量。
 * 深翻页时 `WHERE (createdAt, id) < (cursor)` 能稳定走索引，
 * 不会像 OFFSET 那样越翻越慢。
 */
export function encodeCursor(createdAt: Date | string, id: string): string {
  const iso = createdAt instanceof Date ? createdAt.toISOString() : createdAt;
  return Buffer.from(JSON.stringify({ createdAt: iso, id }), 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): CursorPayload {
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as Partial<CursorPayload>;
    if (typeof parsed.createdAt !== 'string' || typeof parsed.id !== 'string') {
      throw new Error('missing fields');
    }
    if (Number.isNaN(new Date(parsed.createdAt).getTime())) {
      throw new Error('invalid date');
    }
    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch {
    throw new BadRequestException('分页游标无效');
  }
}
