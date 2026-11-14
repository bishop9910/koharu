// src/album/dto/album-list.dto.ts
import { ApiProperty } from '@nestjs/swagger';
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
}
