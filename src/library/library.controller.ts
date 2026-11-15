// src/library/library.controller.ts
import { Body, Controller, Get, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { LibraryService } from './library.service.js';
import { ChangeLibraryPasswordDto, UnlockLibraryDto } from './dto/change-library-password.dto.js';
import {
  ForceLibraryPasswordDto,
  RecoverLibraryDto,
  ResetLibraryDto,
} from './dto/library-recovery.dto.js';
import { JwtAuthGuard } from '../auth/guards/jwt.guard.js';
import { ReauthGuard } from '../auth/guards/reauth.guard.js';
import { MinRole, MinRoleGuard } from '../common/guards/role.guard.js';
import { Role } from '../enums/role.enum.js';

const statusSchema = {
  type: 'object',
  properties: {
    bootstrapped: { type: 'boolean', description: '是否已经初始化图库密码' },
    unlocked: { type: 'boolean', description: '服务端当前是否持有可用数据密钥' },
    activeVersion: { type: 'number', description: '当前活跃的数据密钥版本' },
    recoveryKeyConfigured: {
      type: 'boolean',
      description: '是否已配置恢复密钥；为 false 时 /library/recover 不可用',
    },
    rotation: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['idle', 'running', 'failed'], description: '密钥轮转状态' },
        total: { type: 'number', description: '需要重加密的文件总数' },
        done: { type: 'number', description: '已重加密的文件数' },
        error: { type: 'string', nullable: true, description: '失败原因' },
      },
    },
  },
};

@ApiTags('library')
@Controller('library')
export class LibraryController {
  constructor(private readonly libraryService: LibraryService) {}

  /**
   * 图库加密状态
   * GET /library/status
   */
  @Get('status')
  @ApiOperation({
    summary: '图库加密状态',
    description:
      '公开接口。返回图库密码是否已初始化、服务端当前是否已解锁，以及改密码后的后台重加密进度。' +
      '前端可在改密码后轮询它来显示「正在重加密 x/y」。',
  })
  @ApiOkResponse({ description: '图库状态', schema: statusSchema })
  getStatus() {
    return this.libraryService.getStatus();
  }

  /**
   * 修改图库密码
   * POST /library/password
   */
  @Post('password')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, MinRoleGuard)
  @MinRole(Role.ADMIN)
  @ApiOperation({
    summary: '修改图库密码 (管理员及以上)',
    description:
      '只有 admin / super_admin 能改。修改成功后立即生成新一代数据密钥并在后台把全部图片重加密成新密钥；' +
      '重加密期间服务保持可用，进度见 GET /library/status。旧密码立即失效，新密码同时写入 adminInfo/info.json。',
  })
  @ApiOkResponse({
    description: '密码已更新，重加密已在后台开始',
    schema: {
      type: 'object',
      properties: {
        message: { type: 'string', example: '图库密码已更新，图片正在后台重加密（期间服务可用）' },
        activeVersion: { type: 'number', example: 2 },
        rotationTotal: { type: 'number', description: '需要重加密的图片数量', example: 128 },
      },
    },
  })
  @ApiBadRequestResponse({ description: '原图库密码不正确，或新密码与原密码相同 / 长度不足 8 位' })
  @ApiUnauthorizedResponse({ description: '未登录或 Access Token 无效' })
  @ApiForbiddenResponse({ description: '权限不足：需要 ADMIN 及以上角色' })
  changePassword(@Body() dto: ChangeLibraryPasswordDto) {
    return this.libraryService.changePassword(dto.oldPassword, dto.newPassword);
  }

  /**
   * 手动解锁图库
   * POST /library/unlock
   */
  @Post('unlock')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, MinRoleGuard)
  @MinRole(Role.ADMIN)
  @ApiOperation({
    summary: '手动解锁图库 (管理员及以上)',
    description:
      '正常情况下服务启动时会用 adminInfo/info.json 里的图库密码自动解锁；只有密码文件缺失或被删时才需要手动解锁。' +
      '锁定期间任何图片的读取、缩略图生成与上传都会返回 503。',
  })
  @ApiOkResponse({ description: '解锁成功，返回最新状态', schema: statusSchema })
  @ApiBadRequestResponse({ description: '图库密码错误' })
  @ApiUnauthorizedResponse({ description: '未登录或 Access Token 无效' })
  @ApiForbiddenResponse({ description: '权限不足：需要 ADMIN 及以上角色' })
  unlock(@Body() dto: UnlockLibraryDto) {
    return this.libraryService.unlock(dto.password);
  }

  /**
   * 用恢复密钥解锁并更新图库密码
   * POST /library/recover
   */
  @Post('recover')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, MinRoleGuard, ReauthGuard)
  @MinRole(Role.SUPER_ADMIN)
  @ApiOperation({
    summary: '用恢复密钥解锁并更新密码 (超级管理员)',
    description:
      '当 adminInfo/info.json 中的图库密码丢失或与数据库不一致、进程已经锁定时使用。' +
      '恢复密钥在初始化/改密码时生成，保存在 adminInfo/library-recovery.key（权限 0600）。' +
      '不重加密图片：数据密钥本身不变，只是用新密码重新包裹。需要 X-Reauth-Token。',
  })
  @ApiOkResponse({
    description: '图库已解锁，密码已更新',
    schema: {
      type: 'object',
      properties: {
        message: { type: 'string', example: '图库已通过恢复密钥解锁，密码已更新' },
        activeVersion: { type: 'number', example: 1 },
        recoveryKeyConfigured: { type: 'boolean', example: true },
      },
    },
  })
  @ApiBadRequestResponse({ description: '未配置恢复密钥 / 恢复密钥不正确 / 与当前图库不匹配' })
  @ApiUnauthorizedResponse({ description: '未登录、Access Token 无效或缺少再认证票据' })
  @ApiForbiddenResponse({ description: '权限不足：需要 SUPER_ADMIN' })
  recover(@Body() dto: RecoverLibraryDto) {
    return this.libraryService.recoverWithKey(dto.recoveryKey, dto.newPassword);
  }

  /**
   * 运行中强制改密（不需要旧密码）
   * POST /library/password/force
   */
  @Post('password/force')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, MinRoleGuard, ReauthGuard)
  @MinRole(Role.SUPER_ADMIN)
  @ApiOperation({
    summary: '运行中强制改密 (超级管理员)',
    description:
      '只在图库当前已解锁时可用：服务内存里已有数据密钥，直接把同一批数据密钥用新密码重新包裹，' +
      '不需要旧密码，也不重加密图片。若进程已经锁定，请改用 /library/recover 或 /library/reset。需要 X-Reauth-Token。',
  })
  @ApiOkResponse({
    description: '密码已强制更新',
    schema: {
      type: 'object',
      properties: {
        message: { type: 'string', example: '图库密码已强制更新；旧密码立即失效，图片文件未重新加密' },
        activeVersion: { type: 'number', example: 2 },
      },
    },
  })
  @ApiBadRequestResponse({ description: '图库处于锁定状态或没有可用数据密钥' })
  @ApiUnauthorizedResponse({ description: '未登录、Access Token 无效或缺少再认证票据' })
  @ApiForbiddenResponse({ description: '权限不足：需要 SUPER_ADMIN' })
  forceChangePassword(@Body() dto: ForceLibraryPasswordDto) {
    return this.libraryService.forceChangePassword(dto.newPassword);
  }

  /**
   * 重新生成恢复密钥
   * POST /library/recovery-key
   */
  @Post('recovery-key')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, MinRoleGuard, ReauthGuard)
  @MinRole(Role.SUPER_ADMIN)
  @ApiOperation({
    summary: '重新生成恢复密钥 (超级管理员)',
    description:
      '仅在已解锁时可用。新恢复密钥只在本响应中返回一次，同时写入 adminInfo/library-recovery.key；' +
      '旧恢复密钥立即失效。需要 X-Reauth-Token。',
  })
  @ApiOkResponse({
    description: '恢复密钥已重新生成',
    schema: {
      type: 'object',
      properties: {
        recoveryKey: { type: 'string', description: '新的恢复密钥，仅返回一次' },
        path: { type: 'string', example: 'D:\\...\\adminInfo\\library-recovery.key' },
        message: { type: 'string' },
      },
    },
  })
  @ApiBadRequestResponse({ description: '图库处于锁定状态' })
  @ApiUnauthorizedResponse({ description: '未登录、Access Token 无效或缺少再认证票据' })
  @ApiForbiddenResponse({ description: '权限不足：需要 SUPER_ADMIN' })
  rotateRecoveryKey() {
    return this.libraryService.rotateRecoveryKey();
  }

  /**
   * 破坏性重置图库
   * POST /library/reset
   */
  @Post('reset')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, MinRoleGuard, ReauthGuard)
  @MinRole(Role.SUPER_ADMIN)
  @ApiOperation({
    summary: '破坏性重置图库 (超级管理员)',
    description:
      '删除旧密钥材料并生成全新图库密码/数据密钥。旧图片文件保留，但永远无法解密，统一标记为 rejected。' +
      '图库当前已解锁时必须显式传 force=true。需要 X-Reauth-Token。',
  })
  @ApiOkResponse({
    description: '图库已重置',
    schema: {
      type: 'object',
      properties: {
        message: { type: 'string', example: '图库已重置，旧图片已标记为不可用；请保存新的图库密码和恢复密钥' },
        activeVersion: { type: 'number', example: 1 },
        resetImages: { type: 'boolean', example: true },
      },
    },
  })
  @ApiBadRequestResponse({ description: '当前已解锁但未传 force=true，或确认字符串不正确' })
  @ApiUnauthorizedResponse({ description: '未登录、Access Token 无效或缺少再认证票据' })
  @ApiForbiddenResponse({ description: '权限不足：需要 SUPER_ADMIN' })
  reset(@Body() dto: ResetLibraryDto) {
    return this.libraryService.resetLibrary(dto.newPassword, dto.force === true);
  }
}
