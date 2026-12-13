import { SetMetadata } from '@nestjs/common';
import type { PlatformPermission } from '../../modules/auth/auth.types.js';

export const REQUIRE_PERMISSIONS_KEY = Symbol('平台权限');
export type PermissionRule = PlatformPermission[] | Readonly<Record<string, PlatformPermission>>;

/** 静态声明的权限必须全部满足。 */
export const RequirePermissions = (...permissions: PlatformPermission[]) =>
  SetMetadata(REQUIRE_PERMISSIONS_KEY, permissions);

/** 请求体中的动作只选择一项权限，服务层仍须复核签名动作。 */
export const RequireActionPermissions = (actions: Readonly<Record<string, PlatformPermission>>) =>
  SetMetadata(REQUIRE_PERMISSIONS_KEY, actions);
