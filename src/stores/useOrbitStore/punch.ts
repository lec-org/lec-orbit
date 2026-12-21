import { orbitQueries } from '@/services/queryCache';
import { anchorSessionClock, getCurrentPunchIsoWeek, punchClockSummary, type AttendanceSnapshot } from '@shared/punch';
import type { FloatingPunchResult } from '@shared/ipc';
import { getOrbitClient } from '@/services/orbitClient';
import { notifyToast } from '@/services/orbitToast';
import { punchApi, PunchApiError } from '@/services/punchApi';
import { runtime, readStore } from './runtime';
import type { OrbitStoreState, OrbitSet, OrbitGet } from './types';

export function createPunchActions(set: OrbitSet, get: OrbitGet): Pick<OrbitStoreState, 'refreshPunchData' | 'submitFloatingPunch' | 'checkOut' | 'toggleCheckInOut' | 'setCardGame' | 'refreshCardGame'> {
  return {
    refreshPunchData: (options) => {
      if (!get().auth.authenticated) return Promise.resolve(false);
      const task = readStore(get(), 'punch/dashboard', async (isCurrent) => {
        runtime.punchErrorRequested = Boolean(options?.notifyOnError);
        runtime.lastPunchSyncAt = Date.now();
        set({ punchLoading: true, punchError: null });
        try {
          const [dashboard, [networkStatus]] = await Promise.all([
            punchApi.fetchDashboardToday(undefined, undefined, undefined, isCurrent),
            Promise.allSettled([punchApi.fetchNetworkStatus(options?.forceWifiScan)]),
          ]);
          if (!isCurrent()) return false;
          const [attendance, teamActive, weeklyStats, records, points, teamRanking, teamEvents, notifications, myTitles] = dashboard;
          const results = [...dashboard, networkStatus];

          const rejected = results.filter(
            (r): r is PromiseRejectedResult => r.status === 'rejected',
          );
          const authExpiredErr = rejected.find(
            (r) => r.reason instanceof PunchApiError && r.reason.status === 401,
          )?.reason as PunchApiError | undefined;

          if (rejected.length > 0) {
            runtime.lastPunchSyncAt = 0;
            console.error(
              '[orbit:punch] refresh failures:',
              rejected.map((r) =>
                r.reason instanceof PunchApiError
                  ? `${r.reason.status ?? 'net'}: ${r.reason.message}`
                  : String(r.reason),
              ),
            );
          }

          if (authExpiredErr) {
            notifyToast({
              tone: 'error',
              title: '无法验证考勤登录状态',
              description: authExpiredErr.message || '请重新登录后再同步考勤数据。',
              action: {
                label: '重新登录',
                onClick: () => get().setLoginModalOpen(true),
              },
            });
          } else if (runtime.punchErrorRequested && rejected.length === results.length) {
            const firstErr = rejected[0]?.reason;
            notifyToast({
              tone: 'error',
              title: '同步考勤数据失败',
              description: firstErr instanceof Error ? firstErr.message : '请检查校园网络连接后重试。',
            });
          }

          const nextRecords = records.status === 'fulfilled' ? records.value : get().records;
          const todayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
          const todayCompletedSeconds = nextRecords
            .filter((r) => r.status !== 'active' && r.status !== 'invalidated')
            .filter((r) => {
              const d = r.checkInTime ? new Date(r.checkInTime) : null;
              if (!d || Number.isNaN(d.getTime())) return false;
              return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(d) === todayKey;
            })
            .reduce((sum, r) => sum + (r.durationSeconds || 0), 0);

          const rawAttendance = attendance.status === 'fulfilled'
            ? anchorSessionClock(attendance.value, get().attendance) : get().attendance;
          const nextAttendance = rawAttendance
            ? {
                ...rawAttendance,
                todayDurationSeconds: rawAttendance.todayDurationSeconds || todayCompletedSeconds,
              }
            : null;
          const nextNetwork =
            networkStatus.status === 'fulfilled' ? networkStatus.value : get().networkStatus;
          const nextWeekly =
            weeklyStats.status === 'fulfilled' ? weeklyStats.value : get().weeklyStats;
          if (nextAttendance) {
            void getOrbitClient().storage.setCache('punch:attendance', nextAttendance);
          }
          const traySync = getOrbitClient().system.updateTrayPunch({
            ...punchClockSummary(nextAttendance, nextWeekly, Date.now()),
            networkAllowed: nextNetwork ? nextNetwork.allowed : true,
            authenticated: get().auth.authenticated,
          }, get().auth.profile?.subject ?? null);
          set({
            punchLoading: false,
            attendance: nextAttendance,
            networkStatus: nextNetwork,
            teamActive: teamActive.status === 'fulfilled' ? teamActive.value.items : get().teamActive,
            feverActive: teamActive.status === 'fulfilled' ? teamActive.value.isFever : get().feverActive,
            feverThreshold:
              teamActive.status === 'fulfilled' ? teamActive.value.feverThreshold : get().feverThreshold,
            weeklyStats: nextWeekly,
            records: nextRecords,
            points: points.status === 'fulfilled' ? points.value : get().points,
            teamRanking: teamRanking.status === 'fulfilled' ? teamRanking.value : get().teamRanking,
            teamEvents: teamEvents.status === 'fulfilled' ? teamEvents.value : get().teamEvents,
            notifications: notifications.status === 'fulfilled' ? notifications.value : get().notifications,
            myTitles: myTitles.status === 'fulfilled' ? myTitles.value : get().myTitles,
          });
          await traySync;
          return isCurrent() && attendance.status === 'fulfilled' && networkStatus.status === 'fulfilled';
        } catch (err) {
          if (!isCurrent()) return false;
          const msg = err instanceof Error ? err.message : '无法加载考勤数据。';
          set({ punchLoading: false, punchError: msg });
          notifyToast({
            tone: 'error',
            title: '无法加载考勤数据',
            description: err instanceof Error ? err.message : undefined,
          });
          return false;
        }
      }, { week: getCurrentPunchIsoWeek(), records: 30, notifications: 30 }, options?.afterWrite || options?.forceWifiScan);
      runtime.punchErrorRequested ||= Boolean(options?.notifyOnError);
      return task;
    },

    // 浮窗传入明确操作，每次提交前核对服务端状态，写入失败时核实是否已生效。
    submitFloatingPunch: async ({ action, subject }) => {
      const { authEpoch } = get();
      // 扫描与请求跨异步边界，身份变更后禁止提交或回填旧结果。
      const isCurrent = () => {
        const { auth, authEpoch: currentEpoch } = get();
        return currentEpoch === authEpoch && auth.authenticated && (auth.profile?.subject ?? null) === subject;
      };
      const identityChanged = { ok: false, message: '登录状态已变更，请确认当前账号。' };
      if (!isCurrent()) return identityChanged;
      if (runtime.floatingPunchInFlight) return { ok: false, message: '考勤正在处理中。' };

      runtime.floatingPunchInFlight = true;
      const checkedIn = action === 'checkIn';
      let snapshot: AttendanceSnapshot | undefined;
      let result: FloatingPunchResult;
      try {
        if (action === 'refresh') {
          const ok = await get().refreshPunchData({ forceWifiScan: true });
          if (!isCurrent()) return identityChanged;
          return ok ? { ok: true } : { ok: false, message: '考勤或网络检测失败，请重试。' };
        }
        snapshot = await punchApi.fetchAttendance();
        if (!isCurrent()) return identityChanged;
        if (snapshot.isCheckedIn === checkedIn) {
          result = { ok: true, checkedIn, message: checkedIn ? '当前已签到' : '当前已签退' };
        } else {
          const receipt = await punchApi.commitAttendance(action, isCurrent);
          snapshot = {
            ...snapshot,
            isCheckedIn: checkedIn,
            checkedInAt: checkedIn ? new Date().toISOString() : null,
            activeSessionId: null,
            currentSessionSeconds: 0,
          };
          result = {
            ok: true,
            checkedIn,
            message: checkedIn ? '签到成功' : (receipt.checkOutNotice || '签退成功'),
          };
        }
      } catch (error) {
        if (!isCurrent()) return identityChanged;
        const status = error instanceof PunchApiError ? error.status : undefined;
        result = { ok: false, message: error instanceof Error ? error.message : '考勤操作失败。' };
        // 连接中断或状态冲突时，写入可能已生效。确认后才发送考勤回执。
        if (snapshot && (!status || status === 400 || status === 409 || status >= 500)) {
          snapshot = await punchApi.fetchAttendance().catch(() => undefined);
          if (snapshot?.isCheckedIn === checkedIn) {
            result = { ok: true, checkedIn, message: checkedIn ? '已确认签到' : '已确认签退' };
          } else if (!snapshot) {
            result = { ok: false, message: '暂未确认考勤结果，再操作时会先核对状态。' };
          }
        }
      } finally {
        runtime.floatingPunchInFlight = false;
      }

      if (!isCurrent()) return identityChanged;
      if (snapshot) {
        const { weeklyStats, networkStatus } = get();
        snapshot = anchorSessionClock(snapshot, get().attendance);
        set({ attendance: snapshot });
        const orbit = getOrbitClient();
        void orbit.storage.setCache('punch:attendance', snapshot);
        void orbit.system.updateTrayPunch({
          ...punchClockSummary(snapshot, weeklyStats, Date.now()),
          networkAllowed: networkStatus?.allowed ?? true,
          authenticated: true,
        }, subject);
        void get().refreshPunchData({ afterWrite: true });
      }
      return result;
    },

    checkOut: async () => {
      const { attendance, authEpoch } = get();
      if (!attendance?.isCheckedIn) {
        return {
          ok: true,
          skipped: true,
          message: '当前已签退，无需重复操作。',
        };
      }
      try {
        const updated = await punchApi.checkOut();
        if (get().authEpoch === authEpoch) {
          runtime.consecutiveEnvMisses = 0;
          runtime.lastEnvLeaveNotifiedAt = 0;
          runtime.envLeaveNotifiedCount = 0;
          set({ attendance: updated });
          void getOrbitClient().storage.setCache('punch:attendance', updated);
          void get().refreshPunchData({ afterWrite: true });
        }
        const remoteMeta = updated as AttendanceSnapshot & {
          remoteCheckOut?: boolean;
          checkOutNotice?: string;
        };
        const remoteNotice = remoteMeta.remoteCheckOut
          ? remoteMeta.checkOutNotice || '已远程签退，本次专注时长按最后一个有效计时点结算。'
          : null;
        return {
          ok: true,
          message: remoteNotice ?? '已签退，本次专注时长已记录。',
        };
      } catch (err) {
        if (get().authEpoch === authEpoch && err instanceof PunchApiError && err.status === 403) {
          void get().refreshNetworkStatus(false);
        }
        return {
          ok: false,
          message: err instanceof Error ? err.message : '签退失败，请检查网络连接与登录状态。',
          status: err instanceof PunchApiError ? err.status : undefined,
        };
      }
    },

    toggleCheckInOut: async () => {
      const { attendance, networkStatus, authEpoch } = get();
      const isCheckedIn = Boolean(attendance?.isCheckedIn);
      if (isCheckedIn) {
        return get().checkOut();
      }
      // 新服务每次签到都会重新核对白名单，缓存的网络结果只用于提示。
      if (networkStatus && networkStatus.isAllowlisted === undefined && !networkStatus.allowed && !networkStatus.wifiFingerprintEnabled) {
        return {
          ok: false,
          message: networkStatus.reason || '当前网络不在工作室允许签到的白名单范围内。',
        };
      }
      try {
        const updated = anchorSessionClock(await punchApi.checkIn(), null);
        if (get().authEpoch === authEpoch) {
          runtime.consecutiveEnvMisses = 0;
          runtime.lastEnvLeaveNotifiedAt = 0;
          runtime.envLeaveNotifiedCount = 0;
          set({ attendance: updated });
          void getOrbitClient().storage.setCache('punch:attendance', updated);
          void get().refreshPunchData({ afterWrite: true });
        }
        return {
          ok: true,
          message: '签到成功，开始今日专注！',
        };
      } catch (err) {
        if (get().authEpoch === authEpoch && err instanceof PunchApiError && err.status === 403) {
          void get().refreshNetworkStatus(false);
        }
        return {
          ok: false,
          message: err instanceof Error ? err.message : '考勤操作失败，请检查网络策略与登录状态。',
          status: err instanceof PunchApiError ? err.status : undefined,
        };
      }
    },

    setCardGame: (cardGame) => {
      orbitQueries.invalidate('punch/cards');
      runtime.lastCardSyncAt = Date.now();
      set({ cardGame, cardGameError: null });
      void getOrbitClient().storage.setCache('punch:card-game', cardGame);
    },

    refreshCardGame: (options) => {
      if (!get().auth.authenticated) return Promise.resolve();
      clearTimeout(runtime.cardTimer);
      runtime.cardTimer = undefined;
      if (runtime.cachedArt) {
        punchApi.prefetchCardArt(runtime.cachedArt);
        runtime.cachedArt = undefined;
      }
      if (!options?.silent) set({ cardGameError: null });
      const task = readStore(get(), 'punch/cards', async (isCurrent) => {
        runtime.cardErrorRequested = !options?.silent;
        runtime.lastCardSyncAt = Date.now();

        try {
          const data = await punchApi.fetchCardGame();
          if (!isCurrent()) return;
          set({ cardGame: data, cardGameError: null });
          void getOrbitClient().storage.setCache('punch:card-game', data);
          const ownedOrUnlocked = data.collection
            .filter((c) => c.unlocked)
            .sort((a, b) => b.quantity - a.quantity)
            .map((c) => c.id);
          punchApi.prefetchCardArt(ownedOrUnlocked);
        } catch (err) {
          if (!isCurrent()) return;
          runtime.lastCardSyncAt = 0;
          if (runtime.cardErrorRequested || !get().cardGame) {
            set({
              cardGameError: err instanceof Error ? err.message : '加载卡牌工坊失败，请稍后重试。',
            });
          }
        }
      }, undefined, options?.afterWrite);
      runtime.cardErrorRequested ||= !options?.silent;
      return task;
    },
  };
}
