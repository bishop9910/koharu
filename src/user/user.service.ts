// src/user/user.service.ts
import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { User } from '../entities/user.entity.js';
import { UserSession } from '../entities/user-session.entity.js';
import { CreateUserDto } from './dto/create-user.dto.js';
import { UpdateUserDto } from './dto/update-user.dto.js';
import { UserListItemDto } from './dto/user-list-item.dto.js';
import { Role } from '../enums/role.enum.js';
import { canManageTarget, assignableRoles, isAtLeast, visibleRoles } from '../common/utils/role.util.js';
import { RsaService } from '../common/security/rsa.service.js';
import { ImageService } from '../image/image.service.js';
import { AvatarService } from '../avatar/avatar.service.js';
import { AlbumService } from '../album/album.service.js';
import { API_PREFIX } from '../common/constants.js';
import { decodeCursor, encodeCursor } from '../common/utils/cursor.util.js';

@Injectable()
export class UserService {
  private readonly logger = new Logger(UserService.name);

  constructor(
    @InjectRepository(User)
    private userRepository: Repository<User>,
    @InjectRepository(UserSession)
    private sessionRepository: Repository<UserSession>,
    private imageService: ImageService,
    private avatarService: AvatarService,
    private albumService: AlbumService,
    private rsaService: RsaService,
  ) {}

  async create(createUserDto: CreateUserDto): Promise<Omit<User, 'password' | 'tokenVersion'>> {
    const existing = await this.userRepository.findOne({
      where: [{ username: createUserDto.username }, { email: createUserDto.email }],
      withDeleted: true,
    });

    if (existing) {
      throw new ConflictException('用户名或邮箱已被注册');
    }

    const salt = await bcrypt.genSalt(10);
    const plainPassword = this.decryptPassword(createUserDto.password, createUserDto.encrypted);
    if (plainPassword.length < 6) {
      throw new BadRequestException('密码至少6个字符');
    }
    const hashedPassword = await bcrypt.hash(plainPassword, salt);

    const user = this.userRepository.create({
      username: createUserDto.username,
      email: createUserDto.email,
      password: hashedPassword,
      bio: createUserDto.bio,
      role: Role.USER,
    });

    const savedUser = await this.userRepository.save(user);
    this.logger.log(`新用户注册成功: ${savedUser.username}`);

    return this.sanitize(savedUser);
  }

  async findAll(page: number, limit: number, currentUser: any, cursor?: string) {
    const skip = (page - 1) * limit;
    const roles = visibleRoles(currentUser.role);
    if (roles.length === 0) {
      return { data: [], total: 0, page, limit, totalPages: 0, nextCursor: null };
    }

    const total = await this.userRepository.count({
      where: { role: In(roles) },
    });

    let users: User[];
    let nextCursor: string | null = null;

    if (cursor) {
      const decoded = decodeCursor(cursor);
      const rows = await this.userRepository
        .createQueryBuilder('user')
        .leftJoinAndSelect('user.avatar', 'avatar')
        .where('user.role IN (:...roles)', { roles })
        .andWhere(
          '(user.createdAt < :cursorAt OR (user.createdAt = :cursorAt AND user.id < :cursorId))',
          { cursorAt: decoded.createdAt, cursorId: decoded.id },
        )
        .orderBy('user.createdAt', 'DESC')
        .addOrderBy('user.id', 'DESC')
        .take(limit + 1)
        .getMany();
      const hasMore = rows.length > limit;
      users = hasMore ? rows.slice(0, limit) : rows;
      const last = users[users.length - 1];
      nextCursor = hasMore && last ? encodeCursor(last.createdAt, last.id) : null;
    } else {
      users = await this.userRepository.find({
        where: { role: In(roles) },
        select: {
          id: true,
          username: true,
          email: true,
          role: true,
          bio: true,
          emailVerified: true,
          createdAt: true,
        },
        relations: {
          avatar: true,
        },
        skip,
        take: limit,
        order: {
          createdAt: 'DESC',
        },
      });
    }

    return {
      data: users.map(
        (user: any): UserListItemDto => ({
          id: user.id,
          username: user.username,
          email: user.email,
          role: user.role,
          bio: user.bio,
          emailVerified: user.emailVerified,
          avatar: user.avatar
            ? {
                id: user.avatar.id,
                path: user.avatar.path,
                userId: user.avatar.userId,
                createdAt: user.avatar.createdAt,
              }
            : null,
          avatarUrl: user.avatar ? `/${API_PREFIX}/avatars/${user.id}/image` : null,
          createdAt: user.createdAt,
        }),
      ),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      nextCursor,
    };
  }

  async findOne(id: string): Promise<User> {
    const user = await this.userRepository.findOne({
      where: { id },
      relations: {
        avatar: true,
      },
    });
    if (!user) {
      throw new NotFoundException(`用户 ID ${id} 不存在`);
    }
    return user;
  }

  /**
   * 供鉴权链路（JwtStrategy / AuthService 刷新）使用的按 id 查询。
   * 与 findOne 的区别：查不到（含软删除）时返回 null 而非抛 404，
   * 由调用方统一抛出 401。
   */
  async findByIdForAuth(id: string): Promise<User | null> {
    return await this.userRepository.findOne({
      where: { id },
    });
  }

  async findByUsername(username: string): Promise<User | null> {
    return await this.userRepository.findOne({
      where: { username },
      relations: {
        avatar: true,
      },
    });
  }

  async getSelf(id: string): Promise<Omit<User, 'password' | 'tokenVersion'>> {
    return this.sanitize(await this.findOne(id));
  }

  async getUserDetail(id: string, currentUser: any): Promise<Omit<User, 'password' | 'tokenVersion'>> {
    const target = await this.findOne(id);
    if (target.id !== currentUser.id && !canManageTarget(currentUser.role, target.role)) {
      throw new ForbiddenException('无权查看其他用户的详细信息');
    }
    return this.sanitize(target);
  }

  async update(
    id: string,
    updateUserDto: UpdateUserDto,
    currentUser: any,
  ): Promise<Omit<User, 'password' | 'tokenVersion'>> {
    const target = await this.findOne(id);
    const isSelf = target.id === currentUser.id;

    if (!isSelf && !canManageTarget(currentUser.role, target.role)) {
      throw new ForbiddenException('无权修改其他用户的信息');
    }

    if (updateUserDto.username !== undefined) {
      if (!isSelf) {
        throw new ForbiddenException('用户名仅限本人修改');
      }
      if (target.role === Role.SUPER_ADMIN) {
        throw new ForbiddenException('超级管理员用户名不可修改');
      }
      if (updateUserDto.username !== target.username) {
        const taken = await this.userRepository.findOne({
          where: { username: updateUserDto.username },
          select: { id: true },
          withDeleted: true,
        });
        if (taken && taken.id !== target.id) {
          throw new ConflictException('用户名已被占用');
        }
      }
      target.username = updateUserDto.username;
    }
    if (updateUserDto.email !== undefined && updateUserDto.email !== target.email) {
      const taken = await this.userRepository.findOne({
        where: { email: updateUserDto.email },
        select: { id: true },
        withDeleted: true,
      });
      if (taken && taken.id !== target.id) {
        throw new ConflictException('邮箱已被其他用户使用');
      }
    }
    if (updateUserDto.email !== undefined) {
      target.email = updateUserDto.email;
    }
    if (updateUserDto.bio !== undefined) {
      target.bio = updateUserDto.bio;
    }
    if (updateUserDto.emailVerified !== undefined) {
      if (!isAtLeast(currentUser.role, Role.ADMIN)) {
        throw new ForbiddenException('只有管理员可以修改邮箱验证状态');
      }
      target.emailVerified = updateUserDto.emailVerified;
    }

    const updatedUser = await this.userRepository.save(target);
    return this.sanitize(updatedUser);
  }

  async remove(id: string, currentUser: any): Promise<void> {
    const user = await this.userRepository.findOne({
      where: { id },
    });

    if (!user) {
      throw new NotFoundException(`用户 ID ${id} 不存在`);
    }

    if (user.role === Role.SUPER_ADMIN) {
      throw new ForbiddenException('超级管理员账号不可删除');
    }

    if (user.id !== currentUser.id && !canManageTarget(currentUser.role, user.role)) {
      throw new ForbiddenException('无权删除该用户');
    }

    await this.imageService.removeAllByUser(id);
    await this.avatarService.removeAllByUser(id);
    await this.albumService.removeAllByUser(id);

    await this.userRepository.softRemove(user);
    this.logger.log(`用户 ${user.username} 已被软删除，其图片、头像与图集已联动删除`);
  }

  async updateRole(
    id: string,
    role: Role,
    currentUser: any,
  ): Promise<Omit<User, 'password' | 'tokenVersion'>> {
    const target = await this.findOne(id);

    if (target.role === Role.SUPER_ADMIN) {
      throw new ForbiddenException('超级管理员账号的角色不可被修改');
    }

    if (target.id === currentUser.id) {
      throw new ForbiddenException('不能修改自己的角色');
    }

    if (!canManageTarget(currentUser.role, target.role)) {
      throw new ForbiddenException('无权修改该用户的角色');
    }

    if (!assignableRoles(currentUser.role).includes(role)) {
      throw new ForbiddenException('无权将该用户设置为目标角色');
    }

    target.role = role;
    // 角色变化会改变权限，必须让旧令牌立即失效
    target.tokenVersion = (target.tokenVersion ?? 0) + 1;
    const updated = await this.userRepository.save(target);

    // 同时撤销该用户所有设备的会话，避免旧 access token 在 tokenVersion 校验前仍被使用
    await this.sessionRepository.update(
      { userId: target.id, revokedAt: IsNull() },
      { revokedAt: new Date(), revokeReason: 'role_changed' },
    );

    this.logger.log(`${currentUser.username} 将用户 ${target.username} 的角色修改为 ${role}`);
    return this.sanitize(updated);
  }

  async findPublicProfile(id: string): Promise<{
    id: string;
    username: string;
    bio: string | null;
    role: Role;
    avatar: { path: string } | null;
    avatarUrl: string | null;
  }> {
    const user = await this.userRepository.findOne({
      where: { id },
      select: {
        id: true,
        username: true,
        bio: true,
        role: true,
        avatar: {
          path: true,
        },
      },
      relations: {
        avatar: true,
      },
    });

    if (!user) {
      throw new NotFoundException(`用户 ID ${id} 不存在`);
    }

    return {
      id: user.id,
      username: user.username,
      bio: user.bio,
      role: user.role,
      avatar: user.avatar ? { path: user.avatar.path } : null,
      // 公开头像接口，游客可用；前端不必自己拼路径
      avatarUrl: user.avatar ? `/${API_PREFIX}/avatars/${user.id}/image` : null,
    };
  }

  async changePassword(
    userId: string,
    newPassword: string,
    encrypted = false,
  ): Promise<{ message: string }> {
    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('用户不存在');
    }

    const plainNewPassword = this.decryptPassword(newPassword, encrypted);
    if (plainNewPassword.length < 6) {
      throw new BadRequestException('新密码至少需要6个字符');
    }

    const salt = await bcrypt.genSalt(10);
    user.password = await bcrypt.hash(plainNewPassword, salt);
    // 改密码后旧 access/refresh/reauth 令牌全部失效
    user.tokenVersion = (user.tokenVersion ?? 0) + 1;
    await this.userRepository.save(user);

    // 撤销所有设备会话；改密码后必须重新登录
    await this.sessionRepository.update(
      { userId: user.id, revokedAt: IsNull() },
      { revokedAt: new Date(), revokeReason: 'password_changed' },
    );

    this.logger.log(`用户 ${user.username} 成功修改了密码（已通过再认证）`);
    return { message: '密码修改成功' };
  }

  private decryptPassword(value: string, encrypted?: boolean): string {
    if (!encrypted) {
      return value;
    }
    try {
      return this.rsaService.decrypt(value);
    } catch {
      throw new BadRequestException('密码解密失败，请使用正确的公钥加密');
    }
  }

  private sanitize(user: User): Omit<User, 'password' | 'tokenVersion'> {
    const result = { ...user };
    delete (result as Partial<User>).password;
    delete (result as Partial<User>).tokenVersion;
    return result;
  }
}
