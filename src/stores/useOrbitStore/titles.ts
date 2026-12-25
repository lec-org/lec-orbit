import { PunchReceiptState } from '../../shared/business-enums';
import { notifyToast } from '@/services/orbitToast';
import { punchApi } from '@/services/punchApi';
import type { OrbitStoreState, OrbitSet, OrbitGet } from './types';

export function createTitleActions(set: OrbitSet, get: OrbitGet): Pick<OrbitStoreState, 'equipTitle' | 'setTitleVisibility' | 'ackNotification'> {
  return {
    equipTitle: async (titleId) => {
      const epoch = get().authEpoch;
      try {
        const updated = await punchApi.equipTitle(titleId);
        if (epoch !== get().authEpoch) return;
        set({ myTitles: updated });
        const activeName = updated.displayTitles.find((t) => !t.forced)?.name;
        notifyToast({
          tone: 'success',
          title: titleId ? `已佩戴「${activeName ?? '新称号'}」` : '已恢复自动佩戴',
          description: '此设置适用于工作室在岗卡片和团队周榜。',
        });
        void get().refreshPunchData({ afterWrite: true });
      } catch (err) {
        if (epoch !== get().authEpoch) return;
        notifyToast({
          tone: 'error',
          title: '切换称号失败',
          description: err instanceof Error ? err.message : '请稍后重试。',
        });
      }
    },

    setTitleVisibility: async (titleId, hidden) => {
      const epoch = get().authEpoch;
      try {
        const updated = await punchApi.setTitleVisibility(titleId, hidden);
        if (epoch !== get().authEpoch) return;
        set({ myTitles: updated });
        const targetName = updated.catalog.find((t) => t.id === titleId)?.name ?? '称号';
        notifyToast({
          tone: 'success',
          title: hidden ? `已隐藏「${targetName}」` : `已显示「${targetName}」`,
          description: '此设置适用于工作室在岗卡片和团队周榜。',
        });
        void get().refreshPunchData({ afterWrite: true });
      } catch (err) {
        if (epoch !== get().authEpoch) return;
        notifyToast({
          tone: 'error',
          title: '修改称号显示设置失败',
          description: err instanceof Error ? err.message : '请稍后重试。',
        });
      }
    },

    ackNotification: async (id) => {
      const epoch = get().authEpoch;
      try {
        await punchApi.acknowledgeNotification(id);
        if (epoch !== get().authEpoch) return;
        set((s) => ({
          notifications: s.notifications.map((n) => (n.id === id ? { ...n, status: PunchReceiptState.Acknowledged } : n)),
        }));
        notifyToast({ tone: 'success', title: '已标记为已读' });
      } catch (err) {
        if (epoch !== get().authEpoch) return;
        notifyToast({
          tone: 'error',
          title: '标记已读失败',
          description: err instanceof Error ? err.message : '请稍后重试。',
        });
      }
    },
  };
}
