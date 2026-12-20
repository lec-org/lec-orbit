import { OrbitNavKey } from '../../shared/business-enums';
import { anchorSessionClock, punchClockSummary } from '@shared/punch';
import { getOrbitClient } from '@/services/orbitClient';
import { useCalendarStore } from '@/stores/useCalendarStore';
import { orbitServerApi } from '@/services/orbitServerApi';
import { notifyToast } from '@/services/orbitToast';
import { punchApi, PunchApiError } from '@/services/punchApi';
import { runtime, readStore, repairRealtimeDomain, syncPermissions } from './runtime';
import type { OrbitStoreState, OrbitSet, OrbitGet, CenterSnapshot, CenterUpdate } from './types';

export function createSyncActions(set: OrbitSet, get: OrbitGet): Pick<OrbitStoreState, 'setOrbitWsConnected' | 'pollHubPresence' | 'syncStaleData' | 'sendAttendanceHeartbeat' | 'refreshOrbitCenter'> {
  return {
    setOrbitWsConnected: (connected) => {
      if (runtime.wsConnected === connected) return;
      runtime.wsConnected = connected;
      runtime.repairs.clear();
      runtime.sequences.clear();
      runtime.reconciled.clear();
      if (connected && get().auth.authenticated) {
        const { auth, authEpoch, permissionsRetryNeeded } = get();
        if (permissionsRetryNeeded) {
          set({ auth: syncPermissions({ ...auth, permissions: undefined }, authEpoch), permissionsRetryNeeded: false });
        }
        // 首连复用启动读取。若读取已在建连前完成，沿用常规轮询，直到连接内成功补齐。
        if (runtime.wsHasConnected) repairRealtimeDomain('orbit/center');
        else if (runtime.orbitCenterAttemptedEpoch !== get().authEpoch) void get().refreshOrbitCenter();
        runtime.wsHasConnected = true;
        repairRealtimeDomain('hub/presence');
      }
    },

    pollHubPresence: async () => {
      const continuous = (runtime.sequences.get('hub/presence') ?? -1) >= 0 && runtime.reconciled.has('hub/presence');
      if (!continuous || Date.now() - runtime.lastPresenceSyncAt >= runtime.presencePollLimit) await get().refreshHubPresence();
    },

    syncStaleData: (minIntervalMs = 15_000, resumed = false) => {
      if (!get().auth.authenticated) return;
      // 联网、窗口唤醒与定时同步共用此入口。请求期间合并重复唤醒。
      const { auth, authEpoch, permissionsRetryNeeded } = get();
      if (permissionsRetryNeeded) {
        set({ auth: syncPermissions({ ...auth, permissions: undefined }, authEpoch), permissionsRetryNeeded: false });
      }
      const now = Date.now();
      if (get().studioMembersError) void get().refreshStudioMembers();
      if (get().blogsError && !get().blogsLoading) void get().refreshMemberBlogs();
      if (now - runtime.lastPunchSyncAt >= minIntervalMs) void get().refreshPunchData();
      if (runtime.cardTimer === undefined && now - runtime.lastCardSyncAt >= minIntervalMs) void get().refreshCardGame({ silent: true });
      const continuous = (runtime.sequences.get('orbit/center') ?? -1) >= 0 && runtime.reconciled.has('orbit/center');
      const centerInterval = continuous && !resumed ? runtime.centerPollLimit : minIntervalMs;
      if (now - runtime.lastOrbitSyncAt >= centerInterval) void get().refreshOrbitCenter();
      if (resumed && get().activeTab === OrbitNavKey.Hub && now - runtime.lastPresenceSyncAt >= minIntervalMs) void get().refreshHubPresence();
      if (now - runtime.lastCalendarSyncAt >= minIntervalMs) {
        runtime.lastCalendarSyncAt = now;
        void useCalendarStore.getState().syncStudioEvents({ silent: true });
      }
    },

    sendAttendanceHeartbeat: async () => {
      const state = get();
      if (!state.auth.authenticated || !state.attendance?.isCheckedIn || runtime.heartbeatInFlight) return;
      runtime.heartbeatInFlight = true;
      try {
        // 默认优先读取系统缓存 BSS 列表（避免每 3 分钟主动 WlanScan 造成 CPU/语音丢包尖峰）；
        // 仅当缓存结果未命中工作室环境时，再升级触发一次 force=true 主动复核，减少误报
        let res = await punchApi.sendAttendanceKeepAlive(false);
        if (state.authEpoch !== get().authEpoch) return;
        if (res.environment?.wifiFingerprintEnabled && !res.environment.allowed) {
          try {
            res = await punchApi.sendAttendanceKeepAlive(true);
          } catch {
            // 主动复核失败时保留首次心跳结果
          }
        }
        const latest = get();
        if (state.authEpoch !== latest.authEpoch || !latest.attendance?.isCheckedIn ||
            latest.attendance.activeSessionId !== state.attendance.activeSessionId ||
            latest.attendance.checkedInAt !== state.attendance.checkedInAt) return;

        const nextAttendance = anchorSessionClock({
          ...latest.attendance,
          currentSessionSeconds: res.elapsedSeconds ?? latest.attendance.currentSessionSeconds,
        }, latest.attendance);
        const nextNetwork = res.environment ?? latest.networkStatus;

        set({
          attendance: nextAttendance,
          ...(res.environment ? { networkStatus: res.environment } : {}),
        });
        void getOrbitClient().storage.setCache('punch:attendance', nextAttendance);
        void getOrbitClient().system.updateTrayPunch({
          ...punchClockSummary(nextAttendance, latest.weeklyStats, Date.now()),
          networkAllowed: nextNetwork ? nextNetwork.allowed : true,
          authenticated: true,
        }, latest.auth.profile?.subject ?? null);

        if (res.environment?.wifiFingerprintEnabled) {
          if (res.environment.allowed) {
            runtime.consecutiveEnvMisses = 0;
            runtime.envLeaveNotifiedCount = 0;
          } else {
            runtime.consecutiveEnvMisses += 1;
            const now = Date.now();
            // 连续 2 次心跳（约 6 分钟）均未命中工作室环境时温和提醒，每次间隔 30 分钟且同一次离场最多提醒 2 次，
            // 避免循环骚扰，并在 Toast 中提供一键「立即远程签退」动作。
            if (
              runtime.consecutiveEnvMisses >= 2 &&
              runtime.envLeaveNotifiedCount < 2 &&
              now - runtime.lastEnvLeaveNotifiedAt >= 30 * 60_000
            ) {
              runtime.lastEnvLeaveNotifiedAt = now;
              runtime.envLeaveNotifiedCount += 1;
              const title = '当前网络未通过考勤检查';
              const body =
                '可以直接签退。若签退时仍未通过检查，时长按最后一个有效计时点结算。';
              void getOrbitClient().system.notify(title, body);
              notifyToast({
                tone: 'info',
                title,
                description: body,
                action: {
                  label: '立即签退',
                  onClick: () => {
                    if (!get().attendance?.isCheckedIn) {
                      notifyToast({
                        tone: 'info',
                        title: '当前已签退',
                        description: '无需重复签退。',
                      });
                      return;
                    }
                    void get().checkOut().then((result) => {
                      if (result.skipped) {
                        notifyToast({
                          tone: 'info',
                          title: '当前已签退',
                          description: result.message,
                        });
                        return;
                      }
                      notifyToast({
                        tone: result.ok ? 'success' : 'error',
                        title: result.ok ? '签退成功' : '签退失败',
                        description: result.message,
                      });
                    });
                  },
                },
              });
            }
          }
        }
      } catch (err) {
        // 若服务端已签退或满 5 小时自动失效（400），立即刷新考勤状态同步托盘与计时器
        if (state.authEpoch === get().authEpoch && err instanceof PunchApiError && err.status === 400) {
          runtime.consecutiveEnvMisses = 0;
          void get().refreshPunchData();
        }
      } finally {
        runtime.heartbeatInFlight = false;
      }
    },

    refreshOrbitCenter: (options) => readStore(get(), 'orbit/center', async (isCurrent) => {
      if (!get().auth.authenticated) return;
      runtime.orbitCenterAttemptedEpoch = get().authEpoch;
      runtime.lastOrbitSyncAt = Date.now();
      const updates: CenterUpdate[] = [];
      runtime.pendingCenterUpdates = updates;
      try {
        const { announcements, notifications } = await orbitServerApi.fetchInboxOverview(isCurrent);
        if (!isCurrent()) return;
        if (announcements.status === 'rejected' || notifications.status === 'rejected') {
          runtime.reconciled.delete('orbit/center');
          runtime.lastOrbitSyncAt = 0;
        } else if (runtime.wsConnected) {
          runtime.reconciled.add('orbit/center');
        }
        // 只回填成功的分段。失败段沿用已消费实时增量的当前值，避免重复累计回执。
        const snapshot: CenterSnapshot = {
          orbitAnnouncements: announcements.status === 'fulfilled' ? announcements.value : [],
          orbitNotifications: notifications.status === 'fulfilled' ? notifications.value : [],
          orbitServerOnline: true,
        };
        for (const update of updates) Object.assign(snapshot, update(snapshot));
        set({
          ...(announcements.status === 'fulfilled' && { orbitAnnouncements: snapshot.orbitAnnouncements }),
          ...(notifications.status === 'fulfilled' && { orbitNotifications: snapshot.orbitNotifications }),
          orbitServerOnline: announcements.status === 'fulfilled' || notifications.status === 'fulfilled',
        });
      } catch {
        if (!isCurrent()) return;
        runtime.reconciled.delete('orbit/center');
        runtime.lastOrbitSyncAt = 0;
        set({ orbitServerOnline: false });
      } finally {
        if (runtime.pendingCenterUpdates === updates) runtime.pendingCenterUpdates = undefined;
      }
    }, undefined, options?.afterWrite),
  };
}
