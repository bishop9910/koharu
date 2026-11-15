// src/album/dto/list-albums-query.dto.ts
import { IsOptional, IsInt, IsString, Min, Max } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class ListAlbumsQueryDto {
  @ApiPropertyOptional({ description: '页码 (从 1 开始)', example: 1, minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ description: '每页数量', example: 20, minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({
    description: '游标分页：传上一页的 nextCursor 后忽略 page；与 page/limit 二选一',
  })
  @IsOptional()
  @IsString()
  cursor?: string;
}
