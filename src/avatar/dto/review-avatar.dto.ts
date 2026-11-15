// src/avatar/dto/review-avatar.dto.ts
import { IsIn, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AvatarStatus } from '../../enums/avatar-status.enum.js';

const REVIEW_STATUSES = [AvatarStatus.APPROVED, AvatarStatus.REJECTED] as const;

export class ReviewAvatarDto {
  @ApiProperty({
    enum: REVIEW_STATUSES,
    description: '审核状态 (approved / rejected)',
    example: AvatarStatus.APPROVED,
  })
  @IsIn(REVIEW_STATUSES)
  status: AvatarStatus;

  @ApiPropertyOptional({
    description: '拒绝原因 (当状态为 rejected 时必填)',
    example: '头像包含违规内容',
  })
  @IsOptional()
  @IsString()
  reason?: string;
}
