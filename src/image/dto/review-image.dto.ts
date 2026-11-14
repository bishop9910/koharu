// src/image/dto/review-image.dto.ts
import { IsIn, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ImageStatus } from '../../enums/image-status.enum.js';

const REVIEW_STATUSES = [ImageStatus.APPROVED, ImageStatus.REJECTED];

export class ReviewImageDto {
  @ApiProperty({
    enum: REVIEW_STATUSES,
    description: '审核状态 (approved / rejected)',
    example: ImageStatus.APPROVED,
  })
  @IsIn(REVIEW_STATUSES)
  status: ImageStatus;

  @ApiPropertyOptional({
    description: '拒绝原因 (当状态为 rejected 时必填)',
    example: "涉及社会敏感话题，引流等等...",
  })
  @IsOptional()
  @IsString()
  reason?: string;
}
