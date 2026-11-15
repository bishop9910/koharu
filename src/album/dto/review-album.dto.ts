// src/album/dto/review-album.dto.ts
import {
  ArrayUnique,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AlbumReviewStatus } from '../../enums/album-review-status.enum.js';

const REVIEW_STATUSES = [AlbumReviewStatus.APPROVED, AlbumReviewStatus.REJECTED];

export class AlbumImageDecisionDto {
  @ApiProperty({ format: 'uuid', description: '待审图片 id' })
  @IsUUID('4')
  id: string;

  @ApiProperty({ enum: REVIEW_STATUSES, description: '该图片的结论' })
  @IsIn(REVIEW_STATUSES)
  status: AlbumReviewStatus;
}

export class ReviewAlbumDto {
  @ApiProperty({
    description: '整集评审结果：approved 通过（同图集内待审图片一并过审）/ rejected 驳回（同图集内待审图片一并驳回）',
    enum: REVIEW_STATUSES,
  })
  @IsIn(REVIEW_STATUSES)
  status: AlbumReviewStatus;

  @ApiPropertyOptional({
    description: '驳回原因：整集驳回或逐张驳回待审图片时必填',
    maxLength: 255,
  })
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

  @ApiPropertyOptional({
    type: [AlbumImageDecisionDto],
    description:
      '逐张结论：只对待审图片生效，未列出的待审图片沿用 status。'
      + '已过审图片请用 rejectImageIds 下架',
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AlbumImageDecisionDto)
  imageDecisions?: AlbumImageDecisionDto[];
}
