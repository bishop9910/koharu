// src/album/dto/album-report-list.dto.ts
import { ApiProperty } from '@nestjs/swagger';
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
}
