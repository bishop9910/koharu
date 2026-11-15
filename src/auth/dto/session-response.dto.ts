// src/auth/dto/session-response.dto.ts
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class SessionItemDto {
  @ApiProperty({ description: '会话 ID' })
  id: string;

  @ApiPropertyOptional({ description: '登录设备 User-Agent', nullable: true })
  userAgent: string | null;

  @ApiPropertyOptional({ description: '登录 IP', nullable: true })
  ip: string | null;

  @ApiProperty({ description: '会话创建时间' })
  createdAt: Date;

  @ApiProperty({ description: '最近使用时间' })
  lastUsedAt: Date;

  @ApiProperty({ description: '过期时间' })
  expiresAt: Date;

  @ApiProperty({ description: '是否已被撤销或已过期' })
  revoked: boolean;

  @ApiProperty({ description: '是否为当前请求使用的会话' })
  current: boolean;
}
