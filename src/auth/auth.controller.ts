// src/auth/auth.controller.ts
import { 
  Controller, 
  Get,
  Post, 
  Delete,
  Param,
  Body, 
  HttpCode, 
  HttpStatus, 
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { 
  ApiTags, 
  ApiOperation, 
  ApiOkResponse, 
  ApiResponse,
  ApiUnauthorizedResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiExtraModels,
  ApiNotFoundResponse,
} from '@nestjs/swagger';
import { AuthService } from './auth.service.js';
import { LoginDto } from './dto/login.dto.js';
import { RefreshTokenDto } from './dto/refresh-token.dto.js';
import { VerifyPasswordDto } from './dto/verify-password.dto.js';
import { JwtAuthGuard } from './guards/jwt.guard.js';
import { Role } from '../enums/role.enum.js';
import { AUTH_COOKIE_NAME } from '../common/constants.js';
import { SessionItemDto } from './dto/session-response.dto.js';

@ApiTags('auth')
@ApiExtraModels(SessionItemDto)
@Controller('auth')
export class AuthController {
  constructor(
    private authService: AuthService,
    private configService: ConfigService,
  ) {}

  /**
   * 获取登录密码加密公钥
   * GET /auth/public-key
   */
  @Get('public-key')
  @ApiOperation({ 
    summary: '获取登录密码加密公钥', 
    description: '返回 RSA 公钥（SPKI PEM）。前端用 RSA-OAEP(SHA-256) 加密登录密码后，再以 encrypted=true 提交 /auth/login' 
  })
  @ApiOkResponse({
    description: 'RSA 公钥',
    schema: {
      type: 'object',
      properties: {
        publicKey: { type: 'string', description: 'RSA 公钥（PEM 格式）' }
      }
    }
  })
  getPublicKey() {
    return { publicKey: this.authService.getPublicKey() };
  }

  /**
   * 登录
   * POST /auth/login
   */
  @HttpCode(HttpStatus.OK)
  @Post('login')
  @ApiOperation({ 
    summary: '用户登录', 
    description: '使用用户名和密码进行认证，成功后返回 Access Token 和 Refresh Token。失败次数过多会暂时拒绝（同一用户名 15 分钟 5 次 / 同一 IP 20 次，可通过 `auth.login_throttle` 配置）' 
  })
  @ApiOkResponse({
    description: '登录成功',
    schema: {
      type: 'object',
      properties: {
        accessToken: { type: 'string', description: '用于访问受保护资源的短期 Token' },
        refreshToken: { type: 'string', description: '用于刷新 Access Token 的长期 Token' },
        expiresIn: { type: 'number', description: 'Access Token 的有效期（毫秒）', example: 86400000 },
        user: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            username: { type: 'string' },
            role: { type: 'string', enum: Object.values(Role), example: Role.USER }
          }
        }
      }
    }
  })
  @ApiBadRequestResponse({ description: '用户名或密码错误' })
  @ApiResponse({
    status: 429,
    description: '登录失败次数过多，请稍后重试',
    schema: {
      type: 'object',
      properties: {
        statusCode: { type: 'number', example: 429 },
        message: { type: 'string', example: '登录失败次数过多，请 892 秒后再试' },
        error: { type: 'string', example: 'Too Many Requests' },
        retryAfterMs: { type: 'number', description: '距离可以再次尝试的毫秒数', example: 891540 },
      },
    },
  })
  async login(@Body() loginDto: LoginDto, @Req() req: any, @Res({ passthrough: true }) res: Response) {
    const result = await this.authService.loginWithThrottle(
      loginDto,
      req.ip,
      req.headers?.['user-agent'],
    );
    this.setAuthCookie(res, result.accessToken, result.expiresIn);
    return result;
  }

  /**
   * 再认证：校验当前账号密码
   * POST /auth/verify-password
   */
  @HttpCode(HttpStatus.OK)
  @Post('verify-password')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: '校验当前账号密码（敏感操作前再认证）',
    description:
      '必须携带有效 Access Token，只能校验当前登录账号自己的密码（身份取自 Token，不接受用户名）。' +
      '校验通过返回短期有效的再认证票据 reauthToken，再调用敏感接口时放进 X-Reauth-Token 请求头；' +
      '密码错误返回 400，失败次数过多返回 429（独立于登录频控，可通过 auth.reauth 配置）。',
  })
  @ApiOkResponse({
    description: '密码正确，返回再认证票据',
    schema: {
      type: 'object',
      properties: {
        valid: { type: 'boolean', example: true },
        reauthToken: { type: 'string', description: '短期再认证票据，放进 X-Reauth-Token 请求头' },
        expiresIn: { type: 'number', description: '票据有效期（毫秒）', example: 300000 },
      },
    },
  })
  @ApiBadRequestResponse({ description: '密码错误，或密码解密失败' })
  @ApiUnauthorizedResponse({ description: '未提供有效的 Access Token' })
  @ApiResponse({
    status: 429,
    description: '再认证失败次数过多，请稍后重试',
    schema: {
      type: 'object',
      properties: {
        statusCode: { type: 'number', example: 429 },
        message: { type: 'string', example: '密码验证失败次数过多，请 892 秒后再试' },
        error: { type: 'string', example: 'Too Many Requests' },
        retryAfterMs: { type: 'number', description: '距离可以再次尝试的毫秒数', example: 891540 },
      },
    },
  })
  async verifyPassword(@Req() req: any, @Body() dto: VerifyPasswordDto) {
    return this.authService.verifyPassword(req.user.id, dto, req.ip, req.user.sid);
  }

  /**
   * 刷新 Token
   * POST /auth/refresh
   */
  @HttpCode(HttpStatus.OK)
  @Post('refresh')
  @ApiOperation({ 
    summary: '刷新 Access Token', 
    description: '当 Access Token 过期时，使用有效的 Refresh Token 换取新的 Access Token，无需重新登录' 
  })
  @ApiOkResponse({
    description: '刷新成功',
    schema: {
      type: 'object',
      properties: {
        accessToken: { type: 'string', description: '新的 Access Token' },
        expiresIn: { type: 'number', description: '新 Access Token 的有效期（毫秒）', example: 86400000 }
      }
    }
  })
  @ApiUnauthorizedResponse({ description: '无效的 Refresh Token 或已过期，请重新登录' })
  async refresh(@Body() dto: RefreshTokenDto, @Req() req: any, @Res({ passthrough: true }) res: Response) {
    const result = await this.authService.refreshToken(dto, {
      ip: req.ip,
      userAgent: req.headers?.['user-agent'],
    });
    this.setAuthCookie(res, result.accessToken, result.expiresIn);
    return result;
  }

  /**
   * 退出当前设备：撤销当前会话。
   */
  @HttpCode(HttpStatus.OK)
  @Post('logout')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '退出当前设备', description: '撤销当前 Access Token 对应的会话，并清除登录 Cookie' })
  @ApiOkResponse({ description: '已退出登录', schema: { type: 'object', properties: { message: { type: 'string', example: '已退出登录' } } } })
  @ApiUnauthorizedResponse({ description: '未提供有效的 Access Token' })
  async logout(@Req() req: any, @Res({ passthrough: true }) res: Response) {
    const result = await this.authService.logout(req.user.id, req.user.sid);
    res.clearCookie(AUTH_COOKIE_NAME, { path: '/' });
    return result;
  }

  /**
   * 当前账号的登录设备列表。
   */
  @Get('sessions')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: '查看登录设备',
    description: '返回当前账号的全部会话（含已撤销/已过期），`current=true` 表示当前请求使用的设备',
  })
  @ApiOkResponse({
    description: '会话列表',
    schema: { type: 'array', items: { $ref: '#/components/schemas/SessionItemDto' } },
  })
  @ApiUnauthorizedResponse({ description: '未提供有效的 Access Token' })
  async sessions(@Req() req: any) {
    return this.authService.listSessions(req.user.id, req.user.sid);
  }

  /**
   * 撤销指定设备会话。
   */
  @HttpCode(HttpStatus.OK)
  @Delete('sessions/:id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '撤销指定设备会话', description: '只能撤销自己的会话；撤销后该设备的 access/refresh/reauth 令牌全部失效' })
  @ApiOkResponse({ description: '会话已撤销', schema: { type: 'object', properties: { message: { type: 'string', example: '会话已撤销' } } } })
  @ApiNotFoundResponse({ description: '会话不存在或已失效' })
  @ApiUnauthorizedResponse({ description: '未提供有效的 Access Token' })
  async revokeSession(@Req() req: any, @Param('id') id: string) {
    return this.authService.revokeSession(req.user.id, id);
  }

  /**
   * 撤销除当前设备外的所有会话。
   */
  @HttpCode(HttpStatus.OK)
  @Post('sessions/revoke-others')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: '撤销其它设备会话', description: '保留当前设备，撤销该账号在其它设备上的全部有效会话' })
  @ApiOkResponse({
    description: '已撤销其它设备会话',
    schema: {
      type: 'object',
      properties: {
        message: { type: 'string', example: '已撤销其它设备会话' },
        revoked: { type: 'number', example: 2 },
      },
    },
  })
  @ApiUnauthorizedResponse({ description: '未提供有效的 Access Token' })
  async revokeOtherSessions(@Req() req: any) {
    return this.authService.revokeOtherSessions(req.user.id, req.user.sid);
  }

  /**
   * 登录 / 刷新后同时下发一份 httpOnly Cookie。
   *
   * 浏览器发 <img>、<video>、<a download> 请求时不会带 Authorization 头，
   * 图片接口若只认 Bearer，用户就看不到自己未过审的缩略图（必然 403）。
   * JwtStrategy 会把 Cookie 作为 Bearer 之外的备选来源，两条通道等价。
   */
  private setAuthCookie(res: Response, accessToken: string, maxAgeMs: number): void {
    res.cookie(AUTH_COOKIE_NAME, accessToken, {
      httpOnly: true,
      sameSite: 'lax',
      // 生产走 HTTPS 时应把 server.cookie_secure 设为 true
      secure: this.configService.get<boolean>('server.cookie_secure', false),
      path: '/',
      maxAge: maxAgeMs,
    });
  }
}