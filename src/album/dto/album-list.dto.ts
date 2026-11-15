// src/album/dto/album-list.dto.ts
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AlbumSummaryDto } from './album-response.dto.js';

export class AlbumListDto {
  @ApiProperty({ type: [AlbumSummaryDto] })
  data: AlbumSummaryDto[];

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
    description: '下一页游标；为 null 表示没有更多。传 cursor 时忽略 page',
  })
  nextCursor?: string | null;
}
