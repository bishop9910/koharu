// src/album/dto/album-review-list.dto.ts
import { ApiProperty } from '@nestjs/swagger';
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
}
