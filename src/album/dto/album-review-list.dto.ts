// src/album/dto/album-review-list.dto.ts
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AlbumReviewItemDto } from './album-review-item.dto.js';

export class AlbumReviewListDto {
  @ApiProperty({ type: [AlbumReviewItemDto] })
  data: AlbumReviewItemDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  limit: number;

  @ApiProperty()
  totalPages: number;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: '下一页游标；为 null 表示没有更多',
  })
  nextCursor?: string | null;
}
