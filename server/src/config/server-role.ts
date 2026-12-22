import { z } from 'zod';

export const ServerRoleSchema = z.enum(['all', 'core', 'workshop']);
export const SERVER_ROLES = ServerRoleSchema.options;
export type ServerRole = z.infer<typeof ServerRoleSchema>;

/**
 * 解析当前进程角色：
 * - all：兼容现有单进程部署（Core + Workshop 同进程）；
 * - core：只加载认证/打卡/胶囊/通知等 Core 能力；
 * - workshop：只加载工坊小程序/云函数/经济/Nakama 等 Workshop 能力。
 */
export function resolveServerRole(raw: string | undefined = process.env.ORBIT_SERVER_ROLE): ServerRole {
  const normalized = (raw ?? '').trim().toLowerCase() || 'all';
  const parsed = ServerRoleSchema.safeParse(normalized);
  if (!parsed.success) {
    throw new Error(`ORBIT_SERVER_ROLE 仅支持 ${SERVER_ROLES.join(' / ')}，当前值：${raw}`);
  }
  return parsed.data;
}
