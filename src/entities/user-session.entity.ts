// src/entities/user-session.entity.ts
import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  Index,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { type User } from './user.entity.js';

/**
 * 登录会话。
 *
 * 每个 access / refresh / reauth 令牌都带 sid 指向一行会话；JwtStrategy 每次请求
 * 都会检查会话未被撤销且未过期，因此可以按设备踢掉单个会话，而不影响其它设备。
 */
@Entity('user_sessions')
export class UserSession {
  @ApiProperty({ description: '会话 ID，同时写入 JWT 的 sid 字段' })
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ApiProperty({ description: '所属用户 ID' })
  @Column()
  @Index()
  userId: string;

  @ApiPropertyOptional({ description: '登录设备 User-Agent', maxLength: 500 })
  @Column({ type: 'varchar', length: 500, nullable: true })
  userAgent: string | null;

  @ApiPropertyOptional({ description: '登录 IP', maxLength: 64 })
  @Column({ type: 'varchar', length: 64, nullable: true })
  ip: string | null;

  @ApiProperty({ description: '会话创建时间' })
  @CreateDateColumn()
  createdAt: Date;

  @ApiProperty({ description: '最近一次刷新或再认证使用时间' })
  @Column({ type: 'timestamptz', default: () => 'now()' })
  lastUsedAt: Date;

  @ApiProperty({ description: '会话过期时间；刷新令牌续期时会顺延' })
  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  @ApiPropertyOptional({ description: '撤销时间；为 null 表示会话仍有效', nullable: true })
  @Column({ type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  @ApiPropertyOptional({
    description: '撤销原因：logout / manual / revoke_others / password_changed / role_changed',
    maxLength: 50,
    nullable: true,
  })
  @Column({ type: 'varchar', length: 50, nullable: true })
  revokeReason: string | null;

  @ManyToOne('User', { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user?: User;
}
