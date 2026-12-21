// AUTO-GENERATED from b221f42:src/shared/studioRole.ts by scripts/materialize-legacy.mjs
// 固定旧实现依赖（legacy oracle）；拆分验收通过后请删除本文件。
/** Logto may return bare role names or organizationId:role. Organization IDs are case sensitive. */
export function hasStudioRole(roles: readonly string[], orgId: string, allowed: readonly string[]): boolean {
  return roles.some(raw => {
    const value = raw.trim();
    const sep = value.lastIndexOf(':');
    return (sep < 0 || value.slice(0, sep) === orgId) && allowed.includes(value.slice(sep + 1).trim().toLowerCase());
  });
}
