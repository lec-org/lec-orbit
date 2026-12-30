/**
 * legacy 兼容层：仅为旧设置页差分快照保留旧入口名，不代表官方扩展或官方身份。
 * 不再按 appId 写死桌宠/悬浮球卡片，统一委托给动态扩展管理列表；无已安装扩展时不渲染任何内容。
 */
import type { JSX } from 'react';
import { ExtensionManagementPanel } from './ExtensionManagementPanel';

export function OfficialOverlayControl({ active = true }: {
  appId?: string;
  active?: boolean;
}): JSX.Element | null {
  if (!active) return null;
  return <ExtensionManagementPanel active />;
}
