/**
 * LecSSO 认证守卫：
 * 从 Authorization: Bearer <token> 或 query.token 提取令牌，校验后注入 AuthUser，
 * 同时异步同步成员花名册缓存。
 */
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants.js';
import { ORBIT_AUTH_USER_KEY } from '../decorators/current-user.decorator.js';
import { AuthService } from '../../modules/auth/auth.service.js';
import { RosterService } from '../../modules/roster/roster.service.js';

@Injectable()
export class SsoAuthGuard implements CanActivate {
  constructor(
    private readonly authService: AuthService,
    @Optional() private readonly rosterService?: RosterService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{
      headers?: Record<string, string | string[] | undefined>;
      query?: Record<string, string | string[] | undefined>;
      url?: string;
      [ORBIT_AUTH_USER_KEY]?: unknown;
    }>();

    const token = this.extractToken(req);
    // 依据已匹配的控制器区分业务接口与胶囊管理接口，避免原始 URL 编码影响权限判定。
    const path: unknown = Reflect.getMetadata(PATH_METADATA, context.getClass());
    const paths = Array.isArray(path) ? path : [path];
    const user = await this.authService.verifyToken(token, {
      requireOrbitRead: paths.some((item) => typeof item === 'string' && /^\/?api\/v1(?:\/|$)/.test(item)),
    });
    if (!user.isStudio && !user.isCaptain) {
      throw new ForbiddenException('仅限工作室正式成员访问');
    }

    // 合并数据库中的 is_test_account 标记（带 30s 缓存），防止旧 JWT 或未带 custom_data 的令牌绕过单向隔离
    let alreadyConfirmedTestInCache = false;
    if (this.rosterService) {
      if (user.isTestAccount) {
        alreadyConfirmedTestInCache =
          this.rosterService.isUserTestAccountCached?.(user.userId) === true;
      } else {
        const dbIsTest = await this.rosterService.isUserTestAccount(user.userId).catch(() => {
          throw new ServiceUnavailableException('暂时无法确认账号权限，请稍后重试');
        });
        if (dbIsTest) {
          user.isTestAccount = true;
          alreadyConfirmedTestInCache = true;
        }
      }
    }

    req[ORBIT_AUTH_USER_KEY] = user;
    if (this.rosterService) {
      // 测试账号首次请求（尚未确认落库缓存为 true）同步等待 upsertFromAuth，消除冷启动竞态窗口；
      // 若首次落库或联动降级失败则 fail-closed 返回 503，防止测试账号在隔离未生效时继续访问业务接口
      if (user.isTestAccount && !alreadyConfirmedTestInCache) {
        await this.rosterService.upsertFromAuth(user).catch(() => {
          throw new ServiceUnavailableException('暂时无法确认测试账号隔离状态，请稍后重试');
        });
      } else {
        void this.rosterService.upsertFromAuth(user).catch(() => undefined);
      }
    }
    return true;
  }

  private extractToken(req: {
    headers?: Record<string, string | string[] | undefined>;
    query?: Record<string, string | string[] | undefined>;
    url?: string;
  }): string {
    const rawHeader = req.headers?.authorization ?? req.headers?.Authorization;
    const authHeader = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
      return authHeader.slice(7).trim();
    }
    const qToken = req.query?.token;
    if (typeof qToken === 'string' && qToken.trim()) {
      return qToken.trim();
    }
    if (req.url) {
      try {
        const parsed = new URL(req.url, 'http://localhost');
        const t = parsed.searchParams.get('token');
        if (t?.trim()) return t.trim();
      } catch {
        // 忽略非法 URL
      }
    }
    return '';
  }
}
