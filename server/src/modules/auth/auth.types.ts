/** 平台授权与队长身份独立，新增权限须显式配置角色映射。 */
export enum PlatformPermission {
  /** 查看渠道及发布历史。 */
  CapsuleRead = 'platform:capsule:read',
  /** 发布胶囊，不允许降低修订号。 */
  CapsulePublish = 'platform:capsule:publish',
  /** 将渠道回滚到历史制品。 */
  CapsuleRollback = 'platform:capsule:rollback',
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
  permissions: string[];
  isStudio: boolean;
  isCaptain: boolean;
  /** 是否为受控测试账号（不计入花名册、公告未读人数、考勤周榜与考核分母）。 */
  isTestAccount?: boolean;
}
