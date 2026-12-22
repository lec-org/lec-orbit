export const SERVER_ROLES = ['all', 'core', 'workshop'] as const;
export type ServerRole = (typeof SERVER_ROLES)[number];

/**
 * 解析当前进程角色：
 * - all：兼容现有单进程部署（Core + Workshop 同进程）；
 * - core：只加载认证/打卡/胶囊/通知等 Core 能力；
 * - workshop：只加载工坊小程序/云函数/经济/Nakama 等 Workshop 能力。
 */
export function resolveServerRole(raw: string | undefined = process.env.ORBIT_SERVER_ROLE): ServerRole {
  const normalized = (raw ?? '').trim().toLowerCase() || 'all';
  if (!(SERVER_ROLES as readonly string[]).includes(normalized)) {
    throw new Error(`ORBIT_SERVER_ROLE 仅支持 ${SERVER_ROLES.join(' / ')}，当前值：${raw}`);
  }
  return normalized as ServerRole;
}
