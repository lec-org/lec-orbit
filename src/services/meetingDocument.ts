import { getOrbitEndpoints } from '@shared/env';
import { OrbitNavKey } from '@shared/business-enums';
import { getOrbitClient } from './orbitClient';
import { useSessionStore } from '@/stores/useOrbitStore';

/** 兼容 LecDoc 返回站内路径或完整地址，统一打开内嵌工作区。 */
export async function openMeetingDocument(path: string) {
  if (!path.trim()) {
    throw new Error('会议文档地址无效');
  }
  const base = new URL(getOrbitEndpoints().docWebUrl);
  const page = new URL(path, base);
  if (page.protocol !== 'http:' && page.protocol !== 'https:') {
    throw new Error('会议文档地址协议不受支持');
  }
  if (page.origin !== base.origin) {
    throw new Error('会议文档地址不属于 LecDoc 工作区');
  }
  useSessionStore.getState().setActiveTab(OrbitNavKey.Doc);
  await getOrbitClient().doc.navigate(page.href);
}
