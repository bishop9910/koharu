// src/auth/guards/reauth.guard.ts
import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../../entities/user.entity.js';
import { JwtPayload } from '../interfaces/jwt-payload.interface.js';
import { SessionService } from '../session.service.js';

/**
 * 敏感操作前的再认证守卫。
 *
 * 必须与 JwtAuthGuard 一起使用（JwtAuthGuard 先解析出 req.user）：
 * 客户端先调用 POST /api/auth/verify-password 校验当前账号密码，
 * 拿到短期有效的再认证票据，再在 X-Reauth-Token 请求头里带给敏感接口。
 *
 * 票据本身是 JWT，purpose 固定为 reauth，且 sub 必须与当前登录账号一致，
 * 因此不能拿别人的票据、也不能拿普通 Access Token 来冒充。
 */
@Injectable()
export class ReauthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly sessionService: SessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const user = req.user;
    if (!user?.id) {
      throw new UnauthorizedException('请先登录');
    }

    const header = req.headers?.['x-reauth-token'];
    const token = Array.isArray(header) ? header[0] : header;
    if (!token) {
      throw new UnauthorizedException('缺少再认证票据，请先调用 POST /api/auth/verify-password');
    }

    let payload: JwtPayload;
    try {
      payload = this.jwtService.verify<JwtPayload>(token);
    } catch {
      throw new UnauthorizedException('再认证票据无效或已过期，请重新验证密码');
    }

    if (!payload?.sub || payload.purpose !== 'reauth') {
      throw new UnauthorizedException('再认证票据无效或已过期，请重新验证密码');
    }
    if (payload.sub !== user.id) {
      throw new UnauthorizedException('再认证票据与当前登录账号不匹配');
    }
    if (!payload.sid || payload.sid !== user.sid) {
      throw new UnauthorizedException('再认证票据与当前登录会话不匹配，请重新验证密码');
    }

    // 改密码/改角色后旧票据立即失效，避免票据在有效期内被继续使用
    const currentUser = await this.userRepository.findOne({
      where: { id: user.id },
      select: { id: true, tokenVersion: true },
    });
    if (!currentUser || (payload.ver ?? 0) !== (currentUser.tokenVersion ?? 0)) {
      throw new UnauthorizedException('再认证票据已失效，请重新验证密码');
    }

    // 当前会话被按设备撤销后，再认证票据也不能继续使用
    const session = await this.sessionService.findActive(payload.sid, user.id);
    if (!session) {
      throw new UnauthorizedException('再认证票据已失效，请重新验证密码');
    }

    return true;
  }
}
