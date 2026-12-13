import { hasOrbitPermission, OrbitPermission } from '@shared/permissions';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { orbitServerApi, type OrbitMailServiceStatus } from '@/services/orbitServerApi';
import { invalidateAdminCache, orbitQueries, queryKey } from '@/services/queryCache';
import { selectAccountScope, useOrbitStore } from '@/stores/useOrbitStore';

/** 首页卡片与邮件工作区共享通道状态；账号或邮件权限变化时立即切换快照。 */
export function useMailStatus() {
  const scope = useOrbitStore(selectAccountScope);
  const key = queryKey(scope, 'admin/mail/status');
  useEffect(() => orbitQueries.retain(key), [key]);
  const snapshot = () => orbitQueries.peek<OrbitMailServiceStatus>(key)?.value ?? null;
  const status = useSyncExternalStore(orbitQueries.subscribe, snapshot, snapshot);
  const read = useCallback((force = false, changed = false) => {
    const state = useOrbitStore.getState();
    if (!hasOrbitPermission(state.auth, OrbitPermission.MailManage) || scope !== selectAccountScope(state)) {
      return Promise.reject(new Error('当前账号无权读取发信状态。'));
    }
    if (changed) invalidateAdminCache('mail/status');
    return orbitQueries.read(key, () => orbitServerApi.getMailStatus(), 20_000, force);
  }, [key, scope]);
  return { status, read };
}

