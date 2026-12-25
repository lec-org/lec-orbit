/**
 * 官方扩展单一配置（服务端）。
 *
 * 服务端独立构建无法直接引用客户端 src/shared，因此在此维护唯一一份服务端官方身份与
 * 允许的敏感能力元数据；校验、上传限制与对外接口均通过本模块查询，禁止再分散白名单。
 */
export interface OfficialExtensionDefinition {
  readonly id: string;
  readonly name: string;
  readonly kind: 'system';
  readonly trust: 'official';
  readonly distribution: 'official';
  readonly surfaces: readonly string[];
  readonly scopes: readonly string[];
}

export const OFFICIAL_EXTENSIONS: readonly OfficialExtensionDefinition[] = [
  {
    id: 'orbit-desktop-pet',
    name: 'Orbit 桌宠',
    kind: 'system',
    trust: 'official',
    distribution: 'official',
    surfaces: ['overlay'],
    scopes: ['window.overlay', 'pet.feed', 'events.bot'],
  },
  {
    id: 'orbit-floating-ball',
    name: 'Orbit 悬浮球',
    kind: 'system',
    trust: 'official',
    distribution: 'official',
    surfaces: ['overlay'],
    scopes: ['window.overlay', 'attendance.punch', 'reminders.schedule'],
  },
];

const OFFICIAL_EXTENSION_MAP: ReadonlyMap<string, OfficialExtensionDefinition> = new Map(
  OFFICIAL_EXTENSIONS.map((item) => [item.id, item]),
);

export function getOfficialExtension(id: string): OfficialExtensionDefinition | undefined {
  return OFFICIAL_EXTENSION_MAP.get(id);
}

export function isOfficialExtensionId(id: string): boolean {
  return OFFICIAL_EXTENSION_MAP.has(id);
}

export function isOfficialOverlayExtensionId(id: string): boolean {
  return getOfficialExtension(id)?.surfaces.includes('overlay') ?? false;
}
