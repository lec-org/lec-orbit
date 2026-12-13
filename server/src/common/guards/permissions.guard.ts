import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ORBIT_AUTH_USER_KEY } from '../decorators/current-user.decorator.js';
import { ANY_PERMISSION, REQUIRE_PERMISSIONS_KEY, type PermissionRule } from '../decorators/require-permissions.decorator.js';
import { hasAnyPermission, hasPermission, type AuthUser } from '../../modules/auth/auth.types.js';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const rule = this.reflector.getAllAndOverride<PermissionRule>(REQUIRE_PERMISSIONS_KEY, [
      context.getHandler(), context.getClass(),
    ]);
    const req = context.switchToHttp().getRequest<{
      [ORBIT_AUTH_USER_KEY]?: AuthUser;
      body?: { action?: unknown };
    }>();
    const user = req[ORBIT_AUTH_USER_KEY];
    if (!user) throw new UnauthorizedException('缺少认证身份');
    const action = req.body?.action;
    let allowed = false;
    if (Array.isArray(rule)) {
      allowed = rule.length > 0 && rule.every(permission => hasPermission(user, permission));
    } else if (rule && ANY_PERMISSION in rule) {
      allowed = hasAnyPermission(user, rule[ANY_PERMISSION]);
    } else if (rule && typeof action === 'string' && Object.hasOwn(rule, action)) {
      allowed = hasPermission(user, rule[action]);
    }
    if (!allowed) throw new ForbiddenException('缺少所需的平台权限');
    return true;
  }
}
