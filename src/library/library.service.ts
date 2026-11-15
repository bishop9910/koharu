// src/library/library.service.ts
import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThan, Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import { LibrarySecret, WrappedDataKey } from '../entities/library-secret.entity.js';
import { Image } from '../entities/image.entity.js';
import { ImageStatus } from '../enums/image-status.enum.js';
import { FileService } from '../common/file/file.service.js';
import { LibraryCryptoService } from './library-crypto.service.js';

/** 每批处理的图片数量，避免一次性把整库行读进内存。 */
const ROTATION_BATCH_SIZE = 100;
/** 进度落库间隔（每处理这么多文件写一次 rotationDone）。 */
const PROGRESS_FLUSH_EVERY = 20;

export interface LibraryStatus {
  bootstrapped: boolean;
  unlocked: boolean;
  activeVersion: number;
  /** 是否已经配置恢复密钥；为 false 时 /library/recover 不可用 */
  recoveryKeyConfigured: boolean;
  rotation: {
    status: 'idle' | 'running' | 'failed';
    total: number;
    done: number;
    error: string | null;
  };
}

/**
 * 图库密钥的生命周期：初始化、解锁、改密码（含后台轮转）、历史明文补偿加密。
 *
 * 「改密码要重加密全库」如果同步做，意味着改密码期间下载/缩略图全部失败。这里的做法是：
 * 1. 生成新一代数据密钥（version+1），用新密码派生的 KEK 包裹；
 * 2. 立刻切换活跃版本——此后新上传的文件用新密钥；
 * 3. 后台逐文件把旧版本重加密成新版本，期间两代密钥都在内存里，读哪一代都行；
 * 4. 全部成功后才丢弃旧密钥。服务全程可用，中途重启会从 rotationStatus 继续。
 */
@Injectable()
export class LibraryService implements OnModuleInit {
  private readonly logger = new Logger(LibraryService.name);

  private initialized: Promise<LibrarySecret> | null = null;
  private rotating = false;
  /** 重置会递增它，让正在跑的后台轮转在下一批前停下，避免写回已失效的密钥版本。 */
  private keyGeneration = 0;

  constructor(
    @InjectRepository(LibrarySecret)
    private readonly secretRepository: Repository<LibrarySecret>,
    @InjectRepository(Image)
    private readonly imageRepository: Repository<Image>,
    private readonly fileService: FileService,
    private readonly cryptoService: LibraryCryptoService,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      const secret = await this.ensureInitialized();
      if (secret.rotationStatus === 'running' || secret.rotationStatus === 'failed') {
        if (this.cryptoService.unlocked) {
          this.logger.warn(`检测到未完成的密钥轮转 (${secret.rotationStatus})，继续处理剩余文件`);
          void this.runRotation(secret.id, secret.activeVersion);
        }
      }
      // 升级前的明文文件在后台逐步转成密文，不阻塞启动
      if (this.cryptoService.unlocked) {
        void this.encryptLegacyPlaintext();
      }
    } catch (error: any) {
      this.logger.error(`图库密钥初始化失败: ${error?.message ?? error}`);
    }
  }

  /** 幂等初始化：没有密钥记录就建一条并生成初始密码；已解锁则直接返回。 */
  async ensureInitialized(): Promise<LibrarySecret> {
    if (!this.initialized) {
      this.initialized = this.doEnsureInitialized();
      // 初始化失败时允许下次调用重试，而不是永久缓存 rejected promise
      this.initialized.catch(() => {
        this.initialized = null;
      });
    }
    return this.initialized;
  }

  private async doEnsureInitialized(): Promise<LibrarySecret> {
    const existing = await this.findSecret();
    if (existing) {
      if (!this.cryptoService.unlocked) {
        await this.tryAutoUnlock(existing);
      }
      return existing;
    }

    const password = crypto.randomBytes(15).toString('base64url');
    const salt = this.cryptoService.generateSalt();
    const kek = this.cryptoService.deriveKek(password, salt);
    const dataKey = this.cryptoService.generateDataKey();

    const secret = this.secretRepository.create({
      salt: salt.toString('base64'),
      passwordHash: await bcrypt.hash(password, 10),
      activeVersion: 1,
      keys: [{ version: 1, wrappedKey: this.cryptoService.wrapKey(dataKey, kek) }],
      rotationStatus: 'idle',
      rotationTotal: 0,
      rotationDone: 0,
      rotationError: null,
    });
    const saved = await this.secretRepository.save(secret);
    this.cryptoService.addKey(1, dataKey, 1);
    await this.appendPasswordToAdminInfo(password);
    await this.issueRecoveryKey(saved, true).catch((error: any) => {
      this.logger.error(`图库恢复密钥生成失败: ${error?.message ?? error}`);
    });
    this.logger.log('图库密钥已初始化：数据密钥已生成并写入数据库');
    return saved;
  }

  /** 从 adminInfo/info.json 里的图库密码自动解锁（重启后免手动解锁）。 */
  private async tryAutoUnlock(secret: LibrarySecret): Promise<void> {
    const info = await this.readAdminInfo();
    const password = info?.library?.password;
    if (typeof password !== 'string' || !password) {
      this.logger.warn('adminInfo/info.json 中没有图库密码，图库保持锁定状态');
      return;
    }
    if (!(await bcrypt.compare(password, secret.passwordHash))) {
      this.logger.warn('adminInfo/info.json 中的图库密码与数据库不一致，图库保持锁定状态');
      return;
    }
    try {
      const kek = this.cryptoService.deriveKek(password, Buffer.from(secret.salt, 'base64'));
      this.cryptoService.unlockWith(kek, secret.keys, secret.activeVersion);
      await this.ensureRecoveryKey(secret);
    } catch (error: any) {
      this.logger.error(`图库自动解锁失败: ${error?.message ?? error}`);
    }
  }

  private async findSecret(): Promise<LibrarySecret | null> {
    const rows = await this.secretRepository.find({ take: 1, order: { createdAt: 'ASC' } });
    return rows[0] ?? null;
  }

  private adminInfoPath(): string {
    return path.resolve(process.cwd(), 'adminInfo', 'info.json');
  }

  private async readAdminInfo(): Promise<Record<string, any>> {
    try {
      const raw = await fs.readFile(this.adminInfoPath(), 'utf8');
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  /**
   * 把图库密码写进 adminInfo/info.json 的 library 键。
   * 只是合并字段，原来的 username / password 等键原样保留。
   */
  private async appendPasswordToAdminInfo(password: string): Promise<void> {
    const filePath = this.adminInfoPath();
    try {
      const info = await this.readAdminInfo();
      info.library = { password, createdAt: new Date().toISOString() };
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, JSON.stringify(info, null, 2), 'utf8');
      await fs.chmod(filePath, 0o600).catch(() => {});
      this.logger.log(`图库密码已写入 ${filePath}（保留原有字段，权限 0600）`);
    } catch (error: any) {
      // adminInfo 可能只读（容器只读挂载、权限不足），但密钥已经进库，
      // 这里不能把初始化整体打回，否则图库永远起不来；密码必须留给人。
      this.logger.error(
        `图库密码写入 ${filePath} 失败：${error?.message ?? error}。` +
          `本次图库密码为 ${password}，请立即人工保存；否则重启后需要调用 POST /api/library/password 重置。`,
      );
    }
  }

  private recoveryKeyPath(): string {
    return path.resolve(process.cwd(), 'adminInfo', 'library-recovery.key');
  }

  /** 把恢复密钥写成 0600 文件；失败时只打一次日志，密码学材料仍已在库中。 */
  private async writeRecoveryKeyFile(recoveryKey: string): Promise<void> {
    const filePath = this.recoveryKeyPath();
    try {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(
        filePath,
        JSON.stringify(
          {
            recoveryKey,
            createdAt: new Date().toISOString(),
            note: '用于超级管理员在 adminInfo/info.json 的图库密码丢失或不一致时恢复图库；请与数据库分开备份。',
          },
          null,
          2,
        ),
        { encoding: 'utf8', mode: 0o600 },
      );
      await fs.chmod(filePath, 0o600).catch(() => {});
      this.logger.warn(`图库恢复密钥已写入 ${filePath}（权限 0600），请与数据库分开备份`);
    } catch (error: any) {
      this.logger.error(
        `图库恢复密钥写入 ${filePath} 失败：${error?.message ?? error}。` +
          `本次恢复密钥为 ${recoveryKey}，请立即人工保存；否则该密钥只存在于内存中。`,
      );
    }
  }

  private rewrapKeys(keys: Map<number, Buffer>, kek: Buffer): WrappedDataKey[] {
    return [...keys.entries()]
      .sort(([a], [b]) => a - b)
      .map(([version, dataKey]) => ({
        version,
        wrappedKey: this.cryptoService.wrapKey(dataKey, kek),
      }));
  }

  /**
   * 生成/轮换恢复密钥。恢复密钥不落库明文，只存 bcrypt 哈希、盐和用它包裹的数据密钥；
   * 明文写入 adminInfo/library-recovery.key，供超级管理员在密码对不上时恢复。
   */
  private async issueRecoveryKey(secret: LibrarySecret, force = false): Promise<string | null> {
    if (!this.cryptoService.unlocked) return null;
    if (!force && secret.recoveryHash && secret.recoverySalt && secret.recoveryKeys?.length) {
      return null;
    }
    const keys = this.cryptoService.getKeys();
    if (keys.size === 0) return null;

    const recoveryKey = crypto.randomBytes(32).toString('base64url');
    const salt = this.cryptoService.generateSalt();
    const kek = this.cryptoService.deriveKek(recoveryKey, salt);

    secret.recoverySalt = salt.toString('base64');
    secret.recoveryHash = await bcrypt.hash(recoveryKey, 10);
    secret.recoveryKeys = this.rewrapKeys(keys, kek);
    await this.secretRepository.save(secret);
    await this.writeRecoveryKeyFile(recoveryKey);
    return recoveryKey;
  }

  /** 启动解锁后补建恢复密钥；失败不影响图库可用性。 */
  private async ensureRecoveryKey(secret: LibrarySecret): Promise<void> {
    try {
      await this.issueRecoveryKey(secret, false);
    } catch (error: any) {
      this.logger.error(`图库恢复密钥补建失败: ${error?.message ?? error}`);
    }
  }

  async getStatus(): Promise<LibraryStatus> {
    const secret = await this.findSecret();
    return {
      bootstrapped: !!secret,
      unlocked: this.cryptoService.unlocked,
      activeVersion: secret?.activeVersion ?? 0,
      recoveryKeyConfigured: !!(secret?.recoveryHash && secret?.recoverySalt && secret?.recoveryKeys?.length),
      rotation: {
        status: secret?.rotationStatus ?? 'idle',
        total: secret?.rotationTotal ?? 0,
        done: secret?.rotationDone ?? 0,
        error: secret?.rotationError ?? null,
      },
    };
  }

  /** 手动解锁：仅当服务重启后没有 adminInfo 密码、或密码文件被删时才会用到。 */
  async unlock(password: string): Promise<LibraryStatus> {
    const secret = await this.ensureInitialized();
    if (!(await bcrypt.compare(password, secret.passwordHash))) {
      throw new BadRequestException('图库密码错误');
    }
    const kek = this.cryptoService.deriveKek(password, Buffer.from(secret.salt, 'base64'));
    this.cryptoService.unlockWith(kek, secret.keys, secret.activeVersion);
    await this.ensureRecoveryKey(secret);
    this.logger.warn('图库已通过管理员手动解锁');
    return this.getStatus();
  }

  /**
   * 用恢复密钥解锁并设置新密码。不重加密图片文件：数据密钥本身不变，
   * 只是把同一批数据密钥用新密码派生的 KEK 重新包裹。
   */
  async recoverWithKey(recoveryKey: string, newPassword: string) {
    const secret = await this.ensureInitialized();
    if (!secret.recoveryHash || !secret.recoverySalt || !secret.recoveryKeys?.length) {
      throw new BadRequestException('图库未配置恢复密钥，无法使用恢复密钥解锁');
    }
    if (!(await bcrypt.compare(recoveryKey, secret.recoveryHash))) {
      throw new BadRequestException('恢复密钥不正确');
    }

    const recoveryKek = this.cryptoService.deriveKek(
      recoveryKey,
      Buffer.from(secret.recoverySalt, 'base64'),
    );
    const keys = this.cryptoService.unwrapAll(secret.recoveryKeys, recoveryKek);
    if (keys.size === 0) {
      throw new BadRequestException('恢复密钥与当前图库不匹配');
    }

    // 停止可能正在进行的旧轮转；所有数据密钥都保留，未完成的文件仍然可读
    this.keyGeneration += 1;
    this.rotating = false;

    const salt = this.cryptoService.generateSalt();
    const kek = this.cryptoService.deriveKek(newPassword, salt);
    const activeVersion = keys.has(secret.activeVersion)
      ? secret.activeVersion
      : Math.max(...keys.keys());

    secret.salt = salt.toString('base64');
    secret.passwordHash = await bcrypt.hash(newPassword, 10);
    secret.keys = this.rewrapKeys(keys, kek);
    secret.activeVersion = activeVersion;
    secret.rotationStatus = 'idle';
    secret.rotationTotal = 0;
    secret.rotationDone = 0;
    secret.rotationError = null;
    await this.secretRepository.save(secret);

    this.cryptoService.loadKeys(keys, activeVersion);
    await this.appendPasswordToAdminInfo(newPassword);
    this.logger.warn('图库已通过恢复密钥重新解锁并更新密码');

    return {
      message: '图库已通过恢复密钥解锁，密码已更新',
      activeVersion,
      recoveryKeyConfigured: true,
    };
  }

  /**
   * 运行中强制改密（A0）：服务当前已解锁时，不需要旧密码，直接把内存中的数据密钥
   * 用新密码重新包裹。适用于「服务还开着但图库密码忘了」；重启后锁定则只能用恢复密钥或重置。
   */
  async forceChangePassword(newPassword: string) {
    const secret = await this.ensureInitialized();
    if (!this.cryptoService.unlocked) {
      throw new BadRequestException(
        '图库当前处于锁定状态，无法在不知道旧密码的情况下改密；请使用恢复密钥或重置图库',
      );
    }
    const keys = this.cryptoService.getKeys();
    if (keys.size === 0) {
      throw new BadRequestException('图库没有可用的数据密钥，无法改密');
    }

    const salt = this.cryptoService.generateSalt();
    const kek = this.cryptoService.deriveKek(newPassword, salt);
    secret.salt = salt.toString('base64');
    secret.passwordHash = await bcrypt.hash(newPassword, 10);
    secret.keys = this.rewrapKeys(keys, kek);
    await this.secretRepository.save(secret);

    this.cryptoService.loadKeys(keys, secret.activeVersion);
    await this.appendPasswordToAdminInfo(newPassword);
    await this.issueRecoveryKey(secret, true).catch((error: any) => {
      this.logger.error(`强制改密后轮换恢复密钥失败: ${error?.message ?? error}`);
    });
    this.logger.warn('图库密码已由超级管理员强制更新（未重加密图片）');

    return {
      message: '图库密码已强制更新；旧密码立即失效，图片文件未重新加密',
      activeVersion: secret.activeVersion,
    };
  }

  /** 重新生成恢复密钥；旧恢复密钥立即失效。返回明文仅此一次。 */
  async rotateRecoveryKey() {
    const secret = await this.ensureInitialized();
    if (!this.cryptoService.unlocked) {
      throw new BadRequestException('图库当前处于锁定状态，无法生成恢复密钥');
    }
    const recoveryKey = await this.issueRecoveryKey(secret, true);
    if (!recoveryKey) {
      throw new BadRequestException('生成恢复密钥失败');
    }
    return {
      recoveryKey,
      path: this.recoveryKeyPath(),
      message: '恢复密钥已重新生成；旧恢复密钥立即失效，请立即保存新密钥',
    };
  }

  /**
   * 破坏性重置（B）：删除旧 library_secrets，生成全新密钥。
   * 旧图片文件保留但永远无法解密，统一标记为 rejected、清空缩略图路径，避免继续对外提供。
   */
  async resetLibrary(newPassword: string, force = false) {
    const existing = await this.findSecret();
    if (existing && this.cryptoService.unlocked && !force) {
      throw new BadRequestException(
        '图库当前已解锁，重置会永久丢失旧图片；请传 force: true 确认',
      );
    }

    this.keyGeneration += 1;
    this.rotating = false;
    await this.secretRepository.createQueryBuilder().delete().execute();

    const salt = this.cryptoService.generateSalt();
    const kek = this.cryptoService.deriveKek(newPassword, salt);
    const dataKey = this.cryptoService.generateDataKey();
    const secret = this.secretRepository.create({
      salt: salt.toString('base64'),
      passwordHash: await bcrypt.hash(newPassword, 10),
      activeVersion: 1,
      keys: [{ version: 1, wrappedKey: this.cryptoService.wrapKey(dataKey, kek) }],
      recoverySalt: null,
      recoveryHash: null,
      recoveryKeys: [],
      rotationStatus: 'idle',
      rotationTotal: 0,
      rotationDone: 0,
      rotationError: null,
    });
    const saved = await this.secretRepository.save(secret);
    this.initialized = Promise.resolve(saved);

    this.cryptoService.clear();
    this.cryptoService.addKey(1, dataKey, 1);
    await this.appendPasswordToAdminInfo(newPassword);

    // 旧密文不可解密：保留文件，但状态置为 rejected，并清掉可能损坏的缩略图路径
    await this.imageRepository
      .createQueryBuilder()
      .update(Image)
      .set({
        status: ImageStatus.REJECTED,
        rejectReason: '图库已重置，旧加密文件不可解密',
        thumbnailPath: () => 'NULL',
      })
      .where('1 = 1')
      .execute();

    await this.issueRecoveryKey(saved, true).catch((error: any) => {
      this.logger.error(`重置后生成恢复密钥失败: ${error?.message ?? error}`);
    });
    this.logger.warn('图库已重置：旧密钥已删除，旧图片已标记为 rejected');

    return {
      message: '图库已重置，旧图片已标记为不可用；请保存新的图库密码和恢复密钥',
      activeVersion: 1,
      resetImages: true,
    };
  }

  /**
   * 修改图库密码：立即换新数据密钥并切活跃版本，旧密钥保留到后台轮转结束。
   * 返回时图片仍可正常访问（受影响的只是「尚未重加密」的文件仍在用旧密钥）。
   */
  async changePassword(oldPassword: string, newPassword: string) {
    const secret = await this.ensureInitialized();

    if (!(await bcrypt.compare(oldPassword, secret.passwordHash))) {
      throw new BadRequestException('原图库密码不正确');
    }
    if (oldPassword === newPassword) {
      throw new BadRequestException('新密码不能与原密码相同');
    }

    // 改密码前先把旧密钥加载进内存，否则后台轮转遇到锁定态启动的进程会缺旧版本密钥
    const oldKek = this.cryptoService.deriveKek(oldPassword, Buffer.from(secret.salt, 'base64'));
    this.cryptoService.unlockWith(oldKek, secret.keys, secret.activeVersion);

    const kek = this.cryptoService.deriveKek(newPassword, Buffer.from(secret.salt, 'base64'));
    const nextVersion = secret.activeVersion + 1;
    const dataKey = this.cryptoService.generateDataKey();
    // 把旧密钥也用新 KEK 重新包裹：轮转中途重启时，新密码仍能解开旧版本文件
    const allKeys = this.cryptoService.getKeys();
    allKeys.set(nextVersion, dataKey);
    const keys: WrappedDataKey[] = this.rewrapKeys(allKeys, kek);

    const total = await this.imageRepository.count();

    secret.passwordHash = await bcrypt.hash(newPassword, 10);
    secret.activeVersion = nextVersion;
    secret.keys = keys;
    secret.rotationStatus = total > 0 ? 'running' : 'idle';
    secret.rotationTotal = total;
    secret.rotationDone = 0;
    secret.rotationError = null;
    await this.secretRepository.save(secret);

    // 先切内存里的活跃版本：新上传立刻用 vN+1，旧文件仍能用旧密钥读
    this.cryptoService.addKey(nextVersion, dataKey, nextVersion);
    await this.appendPasswordToAdminInfo(newPassword);
    await this.issueRecoveryKey(secret, true).catch((error: any) => {
      this.logger.error(`改密码后轮换恢复密钥失败: ${error?.message ?? error}`);
    });

    if (total > 0) {
      void this.runRotation(secret.id, nextVersion);
    }

    this.logger.warn(
      `图库密码已更新，活跃密钥版本 v${nextVersion}，${total} 张图片将在后台重加密`,
    );
    return {
      message: total > 0 ? '图库密码已更新，图片正在后台重加密（期间服务可用）' : '图库密码已更新',
      activeVersion: nextVersion,
      rotationTotal: total,
    };
  }

  /** 后台逐文件重加密到目标版本；全部成功后丢弃旧密钥。 */
  private async runRotation(secretId: string, targetVersion: number): Promise<void> {
    if (this.rotating) return;
    this.rotating = true;
    const generation = this.keyGeneration;

    let done = 0;
    let failed = 0;
    let lastId = '';

    try {
      for (;;) {
        if (generation !== this.keyGeneration) {
          this.logger.warn('图库已重置或恢复密钥接管，停止旧密钥轮转');
          return;
        }
        const batch = await this.imageRepository.find({
          where: lastId ? { id: MoreThan(lastId) } : {},
          select: { id: true, path: true, thumbnailPath: true },
          order: { id: 'ASC' },
          take: ROTATION_BATCH_SIZE,
        });
        if (batch.length === 0) break;

        for (const image of batch) {
          if (generation !== this.keyGeneration) {
            this.logger.warn('图库已重置或恢复密钥接管，停止旧密钥轮转');
            return;
          }
          lastId = image.id;
          try {
            if (image.path && (await this.fileService.exists(image.path))) {
              const stored = await this.fileService.readFile(image.path);
              if (this.cryptoService.peekVersion(stored) !== targetVersion) {
                const plain = this.cryptoService.decrypt(stored);
                await this.fileService.writeFileAtomically(
                  image.path,
                  this.cryptoService.encryptAs(plain, targetVersion),
                );
              }
            }
            // 缩略图是派生缓存：删掉让它在下次访问时用新密钥重建，比逐个重加密更省事
            if (image.thumbnailPath) {
              await this.fileService.deleteFile(image.thumbnailPath).catch(() => {});
            }
          } catch (error: any) {
            failed += 1;
            this.logger.error(`图片 ${image.id} 重加密失败: ${error?.message ?? error}`);
          }
          done += 1;
          if (done % PROGRESS_FLUSH_EVERY === 0) {
            await this.secretRepository.update(secretId, { rotationDone: done });
          }
        }
      }

      if (generation !== this.keyGeneration) {
        this.logger.warn('图库已重置或恢复密钥接管，停止旧密钥轮转');
        return;
      }

      if (failed === 0) {
        // 全库都已用新密钥，旧密钥不再需要
        const secret = await this.secretRepository.findOne({ where: { id: secretId } });
        if (secret) {
          secret.keys = secret.keys.filter((item) => item.version === targetVersion);
          secret.rotationStatus = 'idle';
          secret.rotationDone = done;
          secret.rotationError = null;
          await this.secretRepository.save(secret);
        }
        this.logger.log(`密钥轮转完成：${done} 张图片已用 v${targetVersion} 重加密，旧密钥已丢弃`);
      } else {
        await this.secretRepository.update(secretId, {
          rotationStatus: 'failed',
          rotationDone: done,
          rotationError: `${failed} 个文件重加密失败，旧密钥已保留；重启会重试`,
        });
        this.logger.error(`密钥轮转失败：${failed} 个文件未完成，旧密钥已保留以便重试`);
      }
    } catch (error: any) {
      await this.secretRepository
        .update(secretId, { rotationStatus: 'failed', rotationError: `${error?.message ?? error}`.slice(0, 500) })
        .catch(() => {});
      this.logger.error(`密钥轮转中断: ${error?.message ?? error}`);
    } finally {
      this.rotating = false;
    }
  }

  /**
   * 向下兼容：把升级前已经存在的明文图片与缩略图补偿加密。
   * 只在已解锁时执行；失败的文件保持明文（读取端对明文是透传的，不会坏）。
   */
  private async encryptLegacyPlaintext(): Promise<void> {
    let converted = 0;
    let lastId = '';

    for (;;) {
      const batch = await this.imageRepository.find({
        where: lastId ? { id: MoreThan(lastId) } : {},
        select: { id: true, path: true, thumbnailPath: true },
        order: { id: 'ASC' },
        take: ROTATION_BATCH_SIZE,
      });
      if (batch.length === 0) break;

      for (const image of batch) {
        lastId = image.id;
        for (const target of [image.path, image.thumbnailPath]) {
          if (!target) continue;
          try {
            if (!(await this.fileService.exists(target))) continue;
            const stored = await this.fileService.readFile(target);
            if (this.cryptoService.isEncrypted(stored)) continue;
            await this.fileService.writeFileAtomically(target, this.cryptoService.encryptAs(stored, this.cryptoService.currentVersion));
            converted += 1;
          } catch (error: any) {
            this.logger.warn(`历史文件补偿加密失败 ${target}: ${error?.message ?? error}`);
          }
        }
      }
    }

    if (converted > 0) {
      this.logger.log(`已把 ${converted} 个历史明文文件转为密文（向下兼容完成）`);
    }
  }
}
