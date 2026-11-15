// src/auth/session.service.ts
import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Not, Repository } from 'typeorm';
import { UserSession } from '../entities/user-session.entity.js';
import { SessionItemDto } from './dto/session-response.dto.js';

@Injectable()
export class SessionService {
  constructor(
    @InjectRepository(UserSession)
    private readonly sessionRepository: Repository<UserSession>,
  ) {}

  async create(
    userId: string,
    ip: string | undefined,
    userAgent: string | undefined,
    ttlMs: number,
  ): Promise<UserSession> {
    const now = Date.now();
    return this.sessionRepository.save(
      this.sessionRepository.create({
        userId,
        ip: ip ? ip.slice(0, 64) : null,
        userAgent: userAgent ? userAgent.slice(0, 500) : null,
        lastUsedAt: new Date(now),
        expiresAt: new Date(now + ttlMs),
      }),
    );
  }

  async findActive(sessionId: string, userId: string): Promise<UserSession | null> {
    if (!sessionId) {
      return null;
    }
    const session = await this.sessionRepository.findOne({
      where: { id: sessionId, userId },
    });
    if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) {
      return null;
    }
    return session;
  }

  /**
   * 刷新令牌时顺延会话有效期，并记录最近使用时间。
   */
  async touch(session: UserSession, ttlMs: number): Promise<void> {
    session.lastUsedAt = new Date();
    session.expiresAt = new Date(Date.now() + ttlMs);
    await this.sessionRepository.save(session);
  }

  async list(userId: string, currentSessionId?: string): Promise<SessionItemDto[]> {
    const rows = await this.sessionRepository.find({
      where: { userId },
      order: { lastUsedAt: 'DESC' },
    });
    const now = Date.now();
    return rows.map((row) => ({
      id: row.id,
      userAgent: row.userAgent,
      ip: row.ip,
      createdAt: row.createdAt,
      lastUsedAt: row.lastUsedAt,
      expiresAt: row.expiresAt,
      revoked: !!row.revokedAt || row.expiresAt.getTime() <= now,
      current: row.id === currentSessionId,
    }));
  }

  async revoke(userId: string, sessionId: string, reason = 'manual'): Promise<void> {
    const result = await this.sessionRepository.update(
      { id: sessionId, userId, revokedAt: IsNull() },
      { revokedAt: new Date(), revokeReason: reason },
    );
    if (!result.affected) {
      throw new NotFoundException('会话不存在或已失效');
    }
  }

  async revokeOthers(
    userId: string,
    currentSessionId: string,
    reason = 'revoke_others',
  ): Promise<number> {
    const result = await this.sessionRepository.update(
      { userId, id: Not(currentSessionId), revokedAt: IsNull() },
      { revokedAt: new Date(), revokeReason: reason },
    );
    return result.affected ?? 0;
  }

  async revokeAll(userId: string, reason: string): Promise<number> {
    const result = await this.sessionRepository.update(
      { userId, revokedAt: IsNull() },
      { revokedAt: new Date(), revokeReason: reason },
    );
    return result.affected ?? 0;
  }
}
