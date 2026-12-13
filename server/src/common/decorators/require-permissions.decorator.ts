import { SetMetadata } from '@nestjs/common';
import type { OrbitPermission, PlatformPermission } from '../../modules/auth/auth.types.js';

export const REQUIRE_PERMISSIONS_KEY = Symbol('平台权限');
export const ANY_PERMISSION = Symbol('满足任一权限');
export type StaticPermissionRule = OrbitPermission[] | { [ANY_PERMISSION]: OrbitPermission[] };
export type PermissionRule = StaticPermissionRule | Readonly<Record<string, PlatformPermission>>;

/** 静态声明的权限必须全部满足。 */
export const RequirePermissions = (...permissions: OrbitPermission[]) =>
  SetMetadata(REQUIRE_PERMISSIONS_KEY, permissions);

/** 使用符号键，避免与请求体中的动作名冲突。 */
export const RequireAnyPermission = (...permissions: OrbitPermission[]) =>
  SetMetadata(REQUIRE_PERMISSIONS_KEY, { [ANY_PERMISSION]: permissions });

/** 请求体中的动作只选择一项权限，服务层仍须复核签名动作。 */
export const RequireActionPermissions = (actions: Readonly<Record<string, PlatformPermission>>) =>
  SetMetadata(REQUIRE_PERMISSIONS_KEY, actions);
