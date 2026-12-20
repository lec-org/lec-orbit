// AUTO-GENERATED from 24707b1:src/shared/permissions.ts by scripts/materialize-legacy.mjs
// 固定旧实现依赖（legacy oracle）；拆分验收通过后请删除本文件。
import { CaptainPanelKey, StudioRole } from './business-enums';
import { getOrbitEndpoints } from './env';
import type { AuthState } from './ipc';
import { hasStudioRole } from './studioRole';

/** 对齐服务端授权协议，枚举值直接用于接口与缓存。 */
export enum OrbitPermission {
  CapsuleRead = 'platform:capsule:read',
  CapsulePublish = 'platform:capsule:publish',
  CapsuleRollback = 'platform:capsule:rollback',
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

export const ADMIN_PANEL_PERMISSIONS = {
  [CaptainPanelKey.Attendance]: OrbitPermission.PunchAttendanceManage,
  [CaptainPanelKey.WeeklyReports]: OrbitPermission.PunchReportManage,
  [CaptainPanelKey.Members]: OrbitPermission.PunchMemberManage,
  [CaptainPanelKey.Duty]: OrbitPermission.DutyManage,
  [CaptainPanelKey.Wifi]: OrbitPermission.PunchNetworkManage,
  [CaptainPanelKey.Events]: OrbitPermission.PunchMemberManage,
  [CaptainPanelKey.Reports]: OrbitPermission.PunchReportManage,
  [CaptainPanelKey.Ledger]: OrbitPermission.PunchLedgerManage,
  [CaptainPanelKey.Mail]: OrbitPermission.MailManage,
  [CaptainPanelKey.Economy]: OrbitPermission.EconomyAdmin,
} satisfies Record<CaptainPanelKey, OrbitPermission>;

const captainPermissions = [
  OrbitPermission.AnnouncementManage, OrbitPermission.CalendarManage,
  OrbitPermission.DutyManage, OrbitPermission.MailManage,
  OrbitPermission.PunchAttendanceManage, OrbitPermission.PunchMemberManage,
  OrbitPermission.PunchReportManage, OrbitPermission.PunchNoticeSend,
];

const roles: [string, string, OrbitPermission[]][] = [
  ['studio-admin', '超管', Object.values(OrbitPermission)],
  ['captain', '队长', captainPermissions],
  ['lec-captain', '队长', captainPermissions],
  ['maintainer', '维护者', [
    OrbitPermission.MiniappReview, OrbitPermission.MiniappManage, OrbitPermission.PunchNetworkManage,
    OrbitPermission.CapsuleRead, OrbitPermission.CapsulePublish,
  ]],
  ['release-ops', '发布运维', [
    OrbitPermission.PunchNetworkManage, OrbitPermission.CapsuleRead,
    OrbitPermission.CapsulePublish, OrbitPermission.CapsuleRollback,
  ]],
  ['economy-admin', '财务专员', [OrbitPermission.EconomyAdmin, OrbitPermission.PunchLedgerManage]],
  ['senior-captain', '往届队长', captainPermissions],
];

export function isStudioCaptain(roles: readonly string[]) {
  return hasStudioRole(roles, getOrbitEndpoints().ssoOrganizationId, ['captain', 'lec-captain']);
}

function scopedRoleNames(auth: AuthState) {
  const org = getOrbitEndpoints().ssoOrganizationId;
  const profile = auth.profile;
  // 多组织账号不能把无前缀的其他组织角色带入工作室。
  if (profile?.organizations?.length && !profile.organizations.includes(org)) return [];
  const names = profile?.organizationRoles ?? [];
  return (profile?.organizations?.length ?? 0) > 1 ? names.filter(name => name.includes(':')) : names;
}

function studioRoles(auth: AuthState) {
  const org = getOrbitEndpoints().ssoOrganizationId;
  const scoped = scopedRoleNames(auth);
  return roles.filter(([role]) => hasStudioRole(scoped, org, [role]));
}

/** 仅预筛 LecSSO 的工作室队长角色；客户端及账号限制以邀请码接口实际授权为准。 */
export function canManageStudioInvites(auth: AuthState) {
  return auth.isStudioMember && hasOrbitPermission(auth, OrbitPermission.PunchMemberManage) &&
    hasStudioRole(scopedRoleNames(auth), getOrbitEndpoints().ssoOrganizationId,
      [StudioRole.Captain, StudioRole.Admin, StudioRole.LegacyCaptain]);
}

export function orbitRoleLabel(auth: AuthState) {
  if (!auth.authenticated) return '点击登录 LecSSO';
  const primary = studioRoles(auth)[0];
  if (primary) return primary[1];
  if (auth.isAdmin) return '管理员';
  return auth.isStudioMember ? '正式成员' : '外部账号';
}

/** 空数组表示明确未授权。仅旧服务缺少字段时才合并组织角色包。 */
export function resolveEffectivePermissions(auth: AuthState & { permissionsPending?: boolean }): OrbitPermission[] {
  if (!auth.authenticated || auth.permissionsPending) return [];
  if (auth.permissions !== undefined) return auth.permissions;
  const grants = studioRoles(auth).flatMap(([, , permissions]) => permissions);
  const organizations = auth.profile?.organizations ?? [];
  const unambiguous = !organizations.length ||
    (organizations.length === 1 && organizations[0] === getOrbitEndpoints().ssoOrganizationId);
  if (!grants.length && auth.isAdmin && unambiguous) return [...captainPermissions];
  return [...new Set(grants)];
}

export function hasOrbitPermission(auth: AuthState, permission: OrbitPermission) {
  return resolveEffectivePermissions(auth).includes(permission);
}

export function hasAnyOrbitPermission(auth: AuthState, permissions: readonly OrbitPermission[]) {
  const granted = resolveEffectivePermissions(auth);
  return permissions.some(permission => granted.includes(permission));
}

export function canAccessAdminWorkspace(auth: AuthState) {
  return hasAnyOrbitPermission(auth, Object.values(ADMIN_PANEL_PERMISSIONS));
}
