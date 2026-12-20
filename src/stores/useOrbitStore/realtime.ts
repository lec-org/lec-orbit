import { parseBotPayload } from '@/services/botPayload';
import { NotificationSignal, ApprovalState, NotificationKind, OrbitNavKey } from '../../shared/business-enums';
import { CapsuleUpdateHintSchema } from '@shared/capsule';
import { parseBlogUrl } from '@shared/blogUrl';
import type { MiniAppCatalogItem, MiniAppDisplayMode, MiniAppLaunchInput, MiniAppLaunchRoomContext } from '@shared/miniapp';
import { getOrbitClient } from '@/services/orbitClient';
import { useCalendarStore } from '@/stores/useCalendarStore';
import { orbitServerApi, type OrbitAnnouncement, type OrbitNotificationItem } from '@/services/orbitServerApi';
import { notifyToast } from '@/services/orbitToast';
import { launchHubApp } from '@/services/hubLaunchFlow';
import { runtime, repairRealtimeDomain } from './runtime';
import type { OrbitStoreState, OrbitSet, OrbitGet, CenterUpdate } from './types';

export function createRealtimeActions(set: OrbitSet, get: OrbitGet): Pick<OrbitStoreState, 'acceptHubRoomInvite' | 'denyHubRoomInvite' | 'applyOrbitWsEvent'> {
  return {
    acceptHubRoomInvite: async (notif) => {
      const payload = notif.payload ?? {};
      const appId = typeof payload.appId === 'string' ? payload.appId.trim() : '';
      const appName = (typeof payload.appName === 'string' ? payload.appName.trim() : '') || appId;
      const roomId = typeof payload.roomId === 'string' ? payload.roomId.trim() : '';
      const roomName = typeof payload.roomName === 'string' ? payload.roomName.trim() : undefined;
      const message = typeof payload.message === 'string' ? payload.message.trim() : undefined;
      const modeRaw = payload.mode;
      const mode: MiniAppDisplayMode | undefined =
        modeRaw === 'sidepanel' || modeRaw === 'workspace' || modeRaw === 'standalone' || modeRaw === 'overlay'
          ? modeRaw
          : undefined;
      const meta =
        payload.meta && typeof payload.meta === 'object' && !Array.isArray(payload.meta)
          ? (payload.meta as Record<string, unknown>)
          : undefined;
      const inviterId = typeof payload.inviterId === 'string' ? payload.inviterId.trim() : '';
      const inviterUsername =
        typeof payload.inviterUsername === 'string' ? payload.inviterUsername.trim() : undefined;
      const inviterName =
        (typeof payload.inviterName === 'string' ? payload.inviterName.trim() : '') || '工作室队友';
      const inviterAvatar =
        typeof payload.inviterAvatar === 'string' ? payload.inviterAvatar.trim() : undefined;

      if (!appId || !roomId) {
        notifyToast({
          tone: 'error',
          title: '无法加入房间',
          description: '该组队邀请缺少应用或房间信息。',
        });
        return;
      }

      try {
        // 1. 待处理状态先向服务端确认接受，校验有效期并通知房主
        if (notif.actionStatus === ApprovalState.Pending) {
          await orbitServerApi.handleNotificationAction(notif.id, 'approve');
          set((s) => ({
            orbitNotifications: s.orbitNotifications.map((n) =>
              n.id === notif.id ? { ...n, actionStatus: ApprovalState.Approved, isRead: true } : n,
            ),
          }));
        }

        // 2. 自动解析应用包（内置示例 / 已缓存目录 / 线上最新上架版本，未安装会自动下载安装）
        const state = get();
        const builtin = state.hubBuiltins.find((b) => b.appId === appId);
        const installed = state.hubInstalled.find((i) => i.appId === appId);
        const running = state.hubRuntime.apps.find((r) => r.appId === appId);
        let remoteBundle: MiniAppLaunchInput['remoteBundle'];

        if (!builtin) {
          let catalogItem: MiniAppCatalogItem | null =
            state.hubCatalog.find((c) => c.id === appId) ?? null;
          if (!catalogItem?.activeVersion) {
            try {
              catalogItem = await orbitServerApi.getMiniApp(appId);
            } catch {
              // 若线上不可达，允许回退到本地已安装缓存
            }
          }
          const activeVer = catalogItem?.activeVersion;
          if (activeVer) {
            remoteBundle = {
              version: activeVer.version,
              sourceType: activeVer.sourceType,
              bundleUrl: activeVer.bundleUrl,
              mirrorBundleUrl: activeVer.mirrorBundleUrl,
              bundleSha256: activeVer.bundleSha256,
              bundleSize: activeVer.bundleSize,
              manifest: activeVer.manifest,
              iconUrl: catalogItem?.iconUrl || activeVer.iconUrl,
            };
          } else if (!installed && !running) {
            throw new Error(`未找到作品《${appName}》的可用版本，可能尚未正式发布或已下架`);
          }
        }

        const launchRoom: MiniAppLaunchRoomContext = {
          inviteId: notif.id,
          appId,
          roomId,
          roomName: roomName || undefined,
          mode,
          message: message || undefined,
          meta,
          inviter: {
            userId: inviterId || 'studio-member',
            username: inviterUsername || undefined,
            displayName: inviterName,
            avatar: inviterAvatar || undefined,
          },
          acceptedAt: new Date().toISOString(),
        };

        const manifest = remoteBundle?.manifest ?? builtin?.manifest ?? installed?.manifest;
        await launchHubApp({
          appId,
          mode,
          remoteBundle,
          launchRoom,
        }, {
          appName,
          version: remoteBundle?.version ?? running?.version ?? manifest?.version ?? '',
          iconUrl: remoteBundle?.iconUrl ?? running?.iconUrl,
          engine: manifest?.engine ?? running?.engine,
          type: manifest?.type ?? running?.type,
        }, get);
      } catch (err) {
        void get().refreshOrbitCenter();
        notifyToast({
          tone: 'error',
          title: '接受组队邀请失败',
          description: err instanceof Error ? err.message : '请稍后重试。',
        });
      }
    },

    denyHubRoomInvite: async (notif) => {
      try {
        await orbitServerApi.handleNotificationAction(notif.id, 'deny');
        set((s) => ({
          orbitNotifications: s.orbitNotifications.map((n) =>
            n.id === notif.id ? { ...n, actionStatus: ApprovalState.Denied, isRead: true } : n,
          ),
        }));
        notifyToast({
          tone: 'info',
          title: '已婉拒组队邀请',
          description: '已将你的回复同步给发起邀请的队友。',
        });
      } catch (err) {
        notifyToast({
          tone: 'error',
          title: '婉拒操作失败',
          description: err instanceof Error ? err.message : '请稍后重试。',
        });
      }
    },

    applyOrbitWsEvent: (event) => {
      if (event.type === 'capsule.updated') {
        const hint = CapsuleUpdateHintSchema.safeParse(event.payload);
        if (hint.success) getOrbitClient().capsule.notifyUpdated(hint.data.channel, hint.data.policySeq);
        return;
      }
      if (event.type === 'orbit.ready') {
        if (runtime.wsConnected && Array.isArray(event.payload.domains)) {
          for (const domain of event.payload.domains) {
            if (domain === 'orbit/center' || domain === 'hub/presence') runtime.sequences.set(domain, 0);
          }
        }
        return;
      }
      const resolveDomain = () => {
        if (event.type === 'hub.presence.updated') {
          return 'hub/presence';
        }
        if (event.type.startsWith('announcement.') || event.type.startsWith('notification.')) {
          return 'orbit/center';
        }
        return undefined;
      };
      const domain = resolveDomain();
      if (domain && runtime.sequences.has(domain)) {
        const last = runtime.sequences.get(domain)!;
        const seq = event.seq;
        const numbered = event.domain === domain && typeof seq === 'number' && Number.isSafeInteger(seq) && seq > 0;
        if (numbered && seq <= last) return;
        runtime.sequences.set(domain, numbered ? seq : -1);
        if (!numbered || seq !== last + 1) {
          repairRealtimeDomain(domain);
          if (domain === 'hub/presence') return;
        }
      }
      const updateCenter = (update: CenterUpdate) => {
        runtime.pendingCenterUpdates?.push(update);
        set(update);
      };
      const mySub = get().auth.profile?.subject;
      if (
        useCalendarStore
          .getState()
          .applyStudioWsEvent(event, mySub, () => get().setActiveTab(OrbitNavKey.Schedule))
      ) {
        return;
      }
      if (event.type === 'announcement.created') {
        const ann = event.payload as unknown as OrbitAnnouncement;
        const isAuthor = ann.authorId === mySub;
        updateCenter((s) => ({
          orbitServerOnline: true,
          orbitAnnouncements: [
            { ...ann, isReadByMe: isAuthor },
            ...s.orbitAnnouncements.filter((a) => a.id !== ann.id),
          ],
        }));
        if (!isAuthor) {
          void getOrbitClient().system.notify('工作室新公告', ann.title);
          notifyToast({
            tone: 'info',
            title: '收到新公告',
            description: ann.title,
            action: { label: '立即查看', onClick: () => get().setActiveTab(OrbitNavKey.Inbox) },
          });
        }
        return;
      }
      if (event.type === 'announcement.updated') {
        const p = event.payload;
        updateCenter((s) => ({
          orbitAnnouncements: s.orbitAnnouncements.map((a) =>
            {
              if (a.id === String(p.id)) {
                return {
                  ...a,
                  title: typeof p.title === 'string' ? p.title : a.title,
                  contentHtml: typeof p.contentHtml === 'string' ? p.contentHtml : a.contentHtml,
                  contentText: typeof p.contentText === 'string' ? p.contentText : a.contentText,
                  pinned: typeof p.pinned === 'boolean' ? p.pinned : a.pinned,
                  updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : a.updatedAt,
                };
              }
              return a;
            },
          ),
        }));
        return;
      }
      if (event.type === 'announcement.deleted') {
        const id = String(event.payload.id ?? '');
        updateCenter((s) => ({
          orbitAnnouncements: s.orbitAnnouncements.filter((a) => a.id !== id),
        }));
        return;
      }
      if (event.type === 'announcement.receipt') {
        const p = event.payload;
        const annId = String(p.announcementId ?? '');
        const readerId = String(p.userId ?? '');
        updateCenter((s) => ({
          orbitAnnouncements: s.orbitAnnouncements.map((a) =>
            {
              if (a.id === annId) {
                return {
                  ...a,
                  readCount: typeof p.readCount === 'number' ? p.readCount : a.readCount,
                  totalCount: typeof p.totalCount === 'number' ? p.totalCount : a.totalCount,
                  isReadByMe: a.isReadByMe || readerId === mySub,
                };
              }
              return a;
            },
          ),
        }));
        return;
      }
      if (event.type === NotificationSignal.Created) {
        const notif = event.payload as unknown as OrbitNotificationItem;
        updateCenter((s) => ({
          orbitServerOnline: true,
          orbitNotifications: [notif, ...s.orbitNotifications.filter((n) => n.id !== notif.id)],
        }));
        if (notif.sourceApp === 'orbit-bot') {
          const { silent, botName, level, mood, bubbleText, url } = parseBotPayload(notif.payload);
          if (silent) return;
          const { id, title, body, createdAt } = notif;
          const { pet, system } = getOrbitClient();
          void pet.pushMessage({ id, title, body, createdAt, level, mood, bubbleText, silent: false, ...(url && { url }) });
          void system.notify(title, (body || bubbleText || botName).slice(0, 400), { level, url });
          notifyToast({
            tone: level, title, description: body || bubbleText || botName,
            action: url
              ? { label: '打开链接', onClick: () => void system.openExternal(url) }
              : { label: '前往查看', onClick: () => get().setActiveTab(OrbitNavKey.Inbox) },
          });
          return;
        }
        const isBlogEvent = notif.sourceApp === 'lec-blog';
        if (isBlogEvent && get().auth.authenticated && (get().activeTab === OrbitNavKey.Blogs || get().memberBlogs.length > 0)) {
          void get().refreshMemberBlogs();
        }
        const isRoomInvite = notif.eventType === NotificationKind.HubRoomInvite;
        const blogTargetUrl = isBlogEvent ? parseBlogUrl(notif.payload?.postUrl ?? notif.payload?.blogUrl) : null;
        const blogAuthorId = typeof notif.payload?.userId === 'string' ? notif.payload.userId.trim() : '';
        void getOrbitClient().system.notify(notif.title, notif.body);
        const resolveAction = () => {
          if (isRoomInvite) {
            return { label: '接受并进房', onClick: () => void get().acceptHubRoomInvite(notif) };
          }
          if (blogTargetUrl && blogAuthorId) {
            return { label: '前往阅读', onClick: () => get().openBlogTarget(blogAuthorId, blogTargetUrl.href) };
          }
          return { label: '前往处理', onClick: () => get().setActiveTab(OrbitNavKey.Inbox) };
        };
        notifyToast({
          tone: notif.eventType === NotificationKind.DocEditRequest || isRoomInvite ? 'info' : 'success',
          title: notif.title,
          description: notif.body,
          action: resolveAction(),
        });
        return;
      }
      if (event.type === 'hub.presence.updated') {
        repairRealtimeDomain('hub/presence');
        return;
      }
      if (event.type === 'miniapp.realtime') {
        const p = event.payload;
        if (typeof p.appId === 'string' && typeof p.event === 'string') {
          void getOrbitClient().hub.dispatchRealtimeEvent({
            appId: p.appId,
            roomId: typeof p.roomId === 'string' ? p.roomId : null,
            event: p.event,
            payload: p.payload,
            ts: typeof p.ts === 'number' ? p.ts : Date.now(),
          });
        }
        return;
      }
      if (event.type === NotificationSignal.Updated) {
        const p = event.payload;
        const id = String(p.id ?? '');
        updateCenter((s) => ({
          orbitNotifications: s.orbitNotifications.map((n) =>
            {
              if (n.id === id) {
                return {
                  ...n,
                  actionStatus:
                    (p.actionStatus as OrbitNotificationItem['actionStatus']) ?? n.actionStatus,
                  actionNote: typeof p.actionNote === 'string' ? p.actionNote : n.actionNote,
                  isRead: typeof p.isRead === 'boolean' ? p.isRead : n.isRead,
                };
              }
              return n;
            },
          ),
        }));
      }
    },
  };
}
