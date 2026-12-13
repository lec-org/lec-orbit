/** 平台授权与队长身份独立，新增权限须显式配置角色映射。 */
export enum PlatformPermission {
  /** 查看渠道及发布历史。 */
  CapsuleRead = 'platform:capsule:read',
  /** 发布胶囊，不允许降低修订号。 */
  CapsulePublish = 'platform:capsule:publish',
  /** 将渠道回滚到历史制品。 */
  CapsuleRollback = 'platform:capsule:rollback',
}

/** 全平台权限点，胶囊权限沿用原枚举值。 */
enum OrbitPermissionValue {
  CapsuleRead = PlatformPermission.CapsuleRead,
  CapsulePublish = PlatformPermission.CapsulePublish,
  CapsuleRollback = PlatformPermission.CapsuleRollback,
  MiniappReview = 'orbit:miniapp:review',
  MiniappManage = 'orbit:miniapp:manage',
  AnnouncementManage = 'orbit:announcement:manage',
  MailManage = 'orbit:mail:manage',
  EconomyAdmin = 'orbit:economy:admin',
  CalendarManage = 'orbit:calendar:manage',
  DutyManage = 'orbit:duty:manage',
  PunchAttendanceManage = 'punch:attendance:manage',
  PunchNetworkManage = 'punch:network:manage',
  PunchLedgerManage = 'punch:ledger:manage',
  PunchMemberManage = 'punch:member:manage',
  PunchReportManage = 'punch:report:manage',
  PunchNoticeSend = 'punch:notice:send',
}

// TypeScript 的不同枚举即使字符串相同也不能互赋，保留旧胶囊枚举的类型兼容性。
export const OrbitPermission = OrbitPermissionValue;
export type OrbitPermission = OrbitPermissionValue | PlatformPermission;

type PermissionUser = { permissions?: readonly string[] } | null | undefined;

export function hasPermission(user: PermissionUser, permission: OrbitPermission): boolean {
  return Array.isArray(user?.permissions) && user.permissions.includes(permission);
}

export function hasAnyPermission(user: PermissionUser, permissions: readonly OrbitPermission[]): boolean {
  return permissions.some(permission => hasPermission(user, permission));
}

const capsulePermissions = new Set<string>(Object.values(PlatformPermission));

export function isCapsulePermission(permission: string): permission is PlatformPermission {
  return capsulePermissions.has(permission);
}

// 内部同步标记使用符号键，避免随 /me 的 JSON 响应返回。
export const PRESERVE_ROSTER_ROLES = Symbol('保留花名册角色');

/** 通过 LecSSO 校验后的当前工作室成员身份。 */
export interface AuthUser {
  userId: string;
  username: string;
  displayName: string;
  avatar: string;
  organizations: string[];
  roles: string[];
  /** JWT 缺少有效角色声明时，不能用本次请求的空角色覆盖花名册。 */
  readonly [PRESERVE_ROSTER_ROLES]?: boolean;
  permissions: OrbitPermission[];
  isStudio: boolean;
  isCaptain: boolean;
  /** 是否为受控测试账号（不计入花名册、公告未读人数、考勤周榜与考核分母）。 */
  isTestAccount?: boolean;
}
