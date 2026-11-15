// src/album/dto/album-report-list.dto.ts
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AlbumReportItemDto } from './album-report-response.dto.js';

export class AlbumReportListDto {
  @ApiProperty({ type: [AlbumReportItemDto] })
  data: AlbumReportItemDto[];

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
