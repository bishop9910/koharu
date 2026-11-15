// src/library/dto/library-recovery.dto.ts
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  Equals,
  IsBoolean,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class RecoverLibraryDto {
  @ApiProperty({
    description: '初始化或改密码时生成的恢复密钥（adminInfo/library-recovery.key）',
    example: 'Fh3nQ8xLk2pRw9aVt7mB2qLs9tYc4dXr6yZ1uN5oP0',
  })
  @IsString({ message: '恢复密钥必须是字符串' })
  @MinLength(16, { message: '恢复密钥格式不正确' })
  @MaxLength(128, { message: '恢复密钥格式不正确' })
  recoveryKey: string;

  @ApiProperty({ description: '新的图库密码（至少 8 位）', example: 'Xr7mB2qLs9tYc4d', minLength: 8 })
  @IsString({ message: '新密码必须是字符串' })
  @MinLength(8, { message: '新密码至少 8 位' })
  @MaxLength(128, { message: '新密码不能超过 128 位' })
  newPassword: string;
}

export class ForceLibraryPasswordDto {
  @ApiProperty({ description: '新的图库密码（至少 8 位）', example: 'Xr7mB2qLs9tYc4d', minLength: 8 })
  @IsString({ message: '新密码必须是字符串' })
  @MinLength(8, { message: '新密码至少 8 位' })
  @MaxLength(128, { message: '新密码不能超过 128 位' })
  newPassword: string;
}

export class ResetLibraryDto {
  @ApiProperty({
    description: '确认字符串，必须精确为 RESET LIBRARY',
    example: 'RESET LIBRARY',
  })
  @Equals('RESET LIBRARY', { message: '确认字符串必须为 RESET LIBRARY' })
  confirm: string;

  @ApiProperty({ description: '重置后的新图库密码（至少 8 位）', example: 'Xr7mB2qLs9tYc4d', minLength: 8 })
  @IsString({ message: '新密码必须是字符串' })
  @MinLength(8, { message: '新密码至少 8 位' })
  @MaxLength(128, { message: '新密码不能超过 128 位' })
  newPassword: string;

  @ApiPropertyOptional({
    description: '图库当前已解锁时必须显式传 true，确认接受旧图片不可解密的数据损失',
    default: false,
  })
  @IsOptional()
  @IsBoolean({ message: 'force 必须是布尔值' })
  force?: boolean;
}
