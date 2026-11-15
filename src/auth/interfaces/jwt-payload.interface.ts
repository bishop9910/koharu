// src/auth/interfaces/jwt-payload.interface.ts
import { Role } from '../../enums/role.enum.js';

/**
 * JWT 载荷
 */
export interface JwtPayload {
  sub: string;
  /**
   * 令牌用途：
   * - `access`：普通访问令牌（旧版本签发的令牌没有该字段，仍按 access 处理）
   * - `refresh`：刷新令牌，只能用于 /auth/refresh
   * - `reauth`：敏感操作前的短期再认证票据，不能当访问令牌或刷新令牌使用
   */
  purpose?: 'access' | 'refresh' | 'reauth';
  /**
   * 令牌版本，与 users.tokenVersion 对应。
   * 旧版本令牌没有该字段，按 0 处理；改密码/改角色后版本递增，旧令牌立即失效。
   */
  ver?: number;
  /**
   * 会话 ID，对应 user_sessions.id。
   * 每个设备登录创建一行会话；撤销会话后该设备的 access/refresh/reauth 令牌全部失效。
   */
  sid?: string;
}

/**
 * JwtStrategy.validate
 */
export interface AuthenticatedUser {
  id: string;
  username: string;
  role: Role;
  sid?: string;
}
