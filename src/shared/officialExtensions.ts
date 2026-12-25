/**
 * 官方扩展单一注册表（客户端 / 共享侧）。
 *
 * 业务 appId 只允许出现在本注册表中；通用策略与运行时通过注册表 / descriptor 查询官方身份。
 */
import type { ExtensionDescriptor } from './extension';
import type { MiniAppDisplayMode, MiniAppPermissionScope } from './miniapp';

export const OFFICIAL_DESKTOP_PET_ID = 'orbit-desktop-pet';
export const OFFICIAL_FLOATING_BALL_ID = 'orbit-floating-ball';

export type OfficialExtensionId = typeof OFFICIAL_DESKTOP_PET_ID | typeof OFFICIAL_FLOATING_BALL_ID;

export interface OfficialExtensionMetadata {
  readonly id: OfficialExtensionId;
  readonly name: string;
  readonly kind: 'system';
  readonly trust: 'official';
  readonly distribution: 'official';
  readonly surfaces: readonly MiniAppDisplayMode[];
  readonly scopes: readonly MiniAppPermissionScope[];
}

export const OFFICIAL_EXTENSIONS: readonly OfficialExtensionMetadata[] = [
  {
    id: OFFICIAL_DESKTOP_PET_ID,
    name: 'Orbit 桌宠',
    kind: 'system',
    trust: 'official',
    distribution: 'official',
    surfaces: ['overlay'],
    scopes: ['window.overlay', 'pet.feed', 'events.bot'],
  },
  {
    id: OFFICIAL_FLOATING_BALL_ID,
    name: 'Orbit 悬浮球',
    kind: 'system',
    trust: 'official',
    distribution: 'official',
    surfaces: ['overlay'],
    scopes: ['window.overlay', 'attendance.punch', 'reminders.schedule'],
  },
];

const OFFICIAL_EXTENSION_MAP: ReadonlyMap<string, OfficialExtensionMetadata> = new Map(
  OFFICIAL_EXTENSIONS.map((item) => [item.id, item]),
);

export function getOfficialExtension(id: string): OfficialExtensionMetadata | undefined {
  return OFFICIAL_EXTENSION_MAP.get(id);
}

export function isOfficialExtensionId(id: string): boolean {
  return OFFICIAL_EXTENSION_MAP.has(id);
}

export function isOfficialOverlayExtensionId(id: string): boolean {
  return getOfficialExtension(id)?.surfaces.includes('overlay') ?? false;
}

export function isOfficialExtensionDescriptor(descriptor: ExtensionDescriptor): boolean {
  const official = getOfficialExtension(descriptor.id);
  return (
    official !== undefined &&
    descriptor.trust === 'official' &&
    descriptor.distribution === 'official'
  );
}
