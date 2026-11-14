// src/album/dto/review-album.dto.ts
import {
  ArrayUnique,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AlbumReviewStatus } from '../../enums/album-review-status.enum.js';

const REVIEW_STATUSES = [AlbumReviewStatus.APPROVED, AlbumReviewStatus.REJECTED];

export class ReviewAlbumDto {
  @ApiProperty({
    description: '整集评审结果：approved 通过（同图集内待审图片一并过审）/ rejected 驳回（同图集内待审图片一并驳回）',
    enum: REVIEW_STATUSES,
  })
  @IsIn(REVIEW_STATUSES)
  status: AlbumReviewStatus;

  @ApiPropertyOptional({ description: '驳回原因（status=rejected 时必填）', maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  reason?: string;

  @ApiPropertyOptional({
    description:
      '驳回时可一并下架的「已过审」图片 ID。仅 status=rejected 时可用，图片必须属于该图集；'
      + '待审图片已随整集结果处理，不会重复处理',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  @ArrayUnique()
  rejectImageIds?: string[];
}
