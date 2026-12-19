import { AppLaunchState, WorkspaceDisplayMode } from '../shared/business-enums';
import {
  MINIAPP_INSTALL_CANCELLED_MESSAGE,
  modeDisplayLabel,
  type MiniAppDisplayMode,
  type MiniAppLaunchInput,
  type MiniAppLaunchRoomContext,
  type MiniAppRuntimeSnapshot,
  type RunningMiniAppState,
} from '@shared/miniapp';
import { getOrbitClient } from '@/services/orbitClient';
import { notifyToast } from '@/services/orbitToast';
import {
  isActiveLaunch,
  isPreparingLaunch,
  useHubLaunchStore,
  type MiniAppLaunchTask,
} from '@/stores/useHubLaunchStore';

type LaunchDetails = Pick<MiniAppLaunchTask, 'appName' | 'version' | 'iconUrl' | 'engine' | 'type'>;
type GetHubState = () => {
  authEpoch?: number;
  hubRuntime: MiniAppRuntimeSnapshot;
  refreshHubLocal: () => Promise<void>;
  refreshHubPresence: () => Promise<void>;
  setActiveTab: (tab: 'hub') => void;
};

interface LaunchTargetIdentity {
  version: string;
  bundleSha256?: string;
}

interface LaunchRequest {
  getHubState: GetHubState;
  target: LaunchTargetIdentity;
  authEpoch?: number;
  cancellation?: Promise<void>;
  pendingRoom?: {
    launchRoom: MiniAppLaunchRoomContext;
    mode?: MiniAppDisplayMode;
  };
}

const requests = new Map<string, LaunchRequest>();
const getLaunchState = useHubLaunchStore.getState;

function getLaunchTarget(input: MiniAppLaunchInput, version: string): LaunchTargetIdentity {
  return {
    version: input.remoteBundle?.version ?? version,
    bundleSha256: input.remoteBundle?.bundleSha256?.toLowerCase(),
  };
}

function isSameTargetIdentity(a: LaunchTargetIdentity, b: LaunchTargetIdentity): boolean {
  if (a.bundleSha256 || b.bundleSha256) {
    if (!a.bundleSha256 || !b.bundleSha256) return false;
    return a.version === b.version && a.bundleSha256 === b.bundleSha256;
  }
  return a.version === b.version;
}

function isSameLaunchTarget(
  task: MiniAppLaunchTask,
  input: MiniAppLaunchInput,
  details: LaunchDetails,
): boolean {
  return isSameTargetIdentity(
    getLaunchTarget(task.launchInput, task.version),
    getLaunchTarget(input, details.version),
  );
}

function applyPendingRoom(
  baseInput: MiniAppLaunchInput,
  request: LaunchRequest,
): MiniAppLaunchInput {
  if (!request.pendingRoom) return baseInput;
  const { launchRoom, mode } = request.pendingRoom;
  request.pendingRoom = undefined;
  return { ...baseInput, mode: mode ?? baseInput.mode, launchRoom };
}

function isStaleSession(request: LaunchRequest) {
  return request.authEpoch !== undefined && request.authEpoch !== request.getHubState().authEpoch;
}

export async function launchHubApp(input: MiniAppLaunchInput, details: LaunchDetails, getHubState: GetHubState) {
  const { appId, launchRoom, remoteBundle } = input;
  const state = getLaunchState();
  const task = state.tasksByAppId.get(appId);
  const activeReq = requests.get(appId);
  const isInFlight = state.launchingAppIds.has(appId);
  if (activeReq && isStaleSession(activeReq)) {
    if (isInFlight) return;
    dismissHubLaunchTask(appId);
    await runLaunch(input, details, getHubState);
    return;
  }
  if (isInFlight) {
    const activeTarget = activeReq?.target ?? (task ? getLaunchTarget(task.launchInput, task.version) : undefined);
    const incomingTarget = getLaunchTarget(input, details.version);
    const sameTarget = !remoteBundle || (activeTarget ? isSameTargetIdentity(activeTarget, incomingTarget) : false);
    if (launchRoom) {
      if (!task?.cancelling && (!task || isActiveLaunch(task.status)) && sameTarget) {
        const mode = input.mode ?? task?.mode;
        if (task) {
          state.updateTask(appId, { launchInput: { ...task.launchInput, mode, launchRoom }, mode });
        }
        if (activeReq) {
          activeReq.pendingRoom = { launchRoom, mode };
        }
      } else if (!sameTarget) {
        notifyToast({
          tone: 'warning',
          title: `《${details.appName}》正在加载其他构建（v${activeTarget?.version ?? task?.version ?? ''}）`,
          description: '受邀房间对应构建版本不同，请先等待当前加载完成或中止后再进房。',
        });
      }
    } else if (!sameTarget) {
      notifyToast({
        tone: 'info',
        title: `《${details.appName}》正在加载 v${activeTarget?.version ?? task?.version ?? ''}`,
        description: '请先等待当前版本加载完成或中止后，再切换启动其他版本。',
      });
    }
    if (task && task.status !== AppLaunchState.Cancelled) {
      state.openTaskModal(appId);
    }
    return;
  }

  if (task && task.status !== AppLaunchState.Cancelled) {
    if (!launchRoom && isSameLaunchTarget(task, input, details)) {
      state.openTaskModal(appId);
      return;
    }
    // 终态（ready/error）任务若目标构建不同（如正式版/待审版切换），替换旧任务而非复用旧构建
    if (!isSameLaunchTarget(task, input, details)) {
      dismissHubLaunchTask(appId);
    }
  }
  await runLaunch(input, details, getHubState);
}

export async function enterHubLaunchTask(appId: string) {
  const task = getLaunchState().tasksByAppId.get(appId);
  const request = requests.get(appId);
  if (!task || !request || (task.status !== AppLaunchState.Ready && task.status !== 'error')) return;
  if (isStaleSession(request)) { dismissHubLaunchTask(appId); return; }
  await runLaunch(task.launchInput, task, request.getHubState);
}

export function dismissHubLaunchTask(appId: string): void {
  requests.delete(appId);
  getLaunchState().dismissTask(appId);
}

function markCancelled(appId: string, appName: string): void {
  const state = getLaunchState();
  if (state.tasksByAppId.get(appId)?.status === AppLaunchState.Cancelled) return;
  state.cancelTask(appId);
  notifyToast({ tone: 'info', title: `《${appName}》${MINIAPP_INSTALL_CANCELLED_MESSAGE}` });
}

export async function cancelHubLaunch(appId: string) {
  const state = getLaunchState();
  const task = state.tasksByAppId.get(appId);
  const request = requests.get(appId);
  if (!request || !task || task.cancelling) return;
  const preparing = isPreparingLaunch(task.status);
  if (!preparing && task.status !== AppLaunchState.Starting) return;

  state.updateTask(appId, { cancelling: true });
  request.cancellation = (async () => {
    try {
      const stopped = await getOrbitClient().hub.cancelLaunch(appId);
      if (stopped || preparing) {
        markCancelled(appId, task.appName);
      } else {
        state.updateTask(appId, { cancelling: false });
      }
    } catch (error) {
      state.updateTask(appId, { cancelling: false });
      notifyToast({
        tone: 'error',
        title: '中止加载失败',
        description: error instanceof Error ? error.message : undefined,
      });
    }
  })();
  await request.cancellation;
}

async function waitForStartup(launched: RunningMiniAppState): Promise<RunningMiniAppState> {
  if (launched.error) throw new Error(launched.error);
  if (!launched.loading) return launched;

  const hub = getOrbitClient().hub;
  return new Promise((resolve, reject) => {
    const check = (snapshot: MiniAppRuntimeSnapshot) => {
      const app = snapshot.apps.find(({ appId }) => appId === launched.appId);
      if (app?.loading && !app.error) return;
      unsubscribe();
      if (app && !app.error) resolve(app);
      else reject(new Error(app?.error ?? '游戏已关闭'));
    };
    const unsubscribe = hub.onRuntimeChanged(check);
    void hub.getRuntimeSnapshot().then(check, (error) => {
      unsubscribe();
      reject(error);
    });
  });
}

async function runLaunch(input: MiniAppLaunchInput, details: LaunchDetails, getHubState: GetHubState) {
  const { appId, remoteBundle } = input;
  const { appName, version, iconUrl, engine, type } = details;
  const hub = getOrbitClient().hub;
  const store = getLaunchState();
  if (!store.startLaunch(appId)) return;

  const previous = store.tasksByAppId.get(appId);
  const overlay = input.mode === WorkspaceDisplayMode.Overlay ||
    remoteBundle?.manifest?.window.defaultMode === WorkspaceDisplayMode.Overlay;
  const request: LaunchRequest = {
    getHubState, target: getLaunchTarget(input, version),
    authEpoch: overlay ? getHubState().authEpoch : undefined,
  };
  if (previous?.status === AppLaunchState.Cancelled) dismissHubLaunchTask(appId);
  requests.set(appId, request);
  const taskIsCancelled = () => getLaunchState().tasksByAppId.get(appId)?.status === AppLaunchState.Cancelled;
  const refreshLocal = () => {
    void getHubState().refreshHubLocal().catch((error) => console.warn('[orbit:hub] refresh local apps failed', error));
  };
  let launchInput = input;
  try {
    const running = getHubState().hubRuntime.apps.find((app) => app.appId === appId);
    const canFocusRunning = Boolean(
      running &&
      !running.error &&
      (!remoteBundle ||
        running.source === 'local-dir' ||
        running.source === 'dev-url' ||
        (running.version === remoteBundle.version &&
          (running.source !== 'installed' ||
            (Boolean(running.bundleSha256) &&
              running.bundleSha256!.toLowerCase() === remoteBundle.bundleSha256.toLowerCase())))),
    );
    const needsPrepare = remoteBundle && !canFocusRunning && !(await hub.listInstalled()).some((app) =>
      app.appId === appId && app.version === remoteBundle.version &&
      app.sha256.toLowerCase() === remoteBundle.bundleSha256.toLowerCase());

    if (isStaleSession(request)) return;

    // 合并在 await hub.listInstalled() 窗口期间到达的房间邀请，避免 registerTask/prepare 使用旧 input 丢失 launchRoom
    launchInput = applyPendingRoom(launchInput, request);

    if (needsPrepare) {
      requests.set(appId, request);
      store.registerTask({ appId, appName, version, iconUrl, engine, type, launchInput, mode: launchInput.mode }, AppLaunchState.Preparing);
      await hub.prepare(launchInput);
      if (request.cancellation) await request.cancellation;
      if (taskIsCancelled() || isStaleSession(request)) return;

      const latestTaskInput = getLaunchState().tasksByAppId.get(appId)?.launchInput ?? launchInput;
      launchInput = applyPendingRoom(latestTaskInput, request);
      store.updateTask(appId, { launchInput, mode: launchInput.mode });
      if (store.completePreparation(appId) === 'ready') {
        refreshLocal();
        notifyToast({
          tone: 'success',
          title: `《${appName}》已加载完成`,
          description: '点击立即进入游戏',
          action: {
            label: '立即进入',
            onClick: () => {
              if (requests.get(appId) === request) void enterHubLaunchTask(appId);
            },
          },
        });
        return;
      }
    } else if (previous?.status === AppLaunchState.Ready && canFocusRunning) {
      // 后台已启动完成且用户主动点击「立即进入」：直接聚焦容器并切到对应页面，不再弹加载小窗
      store.updateTask(appId, { backgrounded: false, launchInput, mode: launchInput.mode });
    } else if (!canFocusRunning) {
      requests.set(appId, request);
      if (previous?.status === AppLaunchState.Ready || previous?.status === 'error') {
        store.updateTask(appId, {
          appName, version, iconUrl, engine, type, status: AppLaunchState.Starting, percent: null,
          backgrounded: false, message: undefined, launchInput, mode: launchInput.mode,
        });
        store.openTaskModal(appId);
      } else {
        store.registerTask({ appId, appName, version, iconUrl, engine, type, launchInput, mode: launchInput.mode }, AppLaunchState.Starting);
      }
    }

    // 重试失败容器前先关闭残余的失败实例，避免重新聚焦到报错页面
    if (running?.error) {
      try {
        await hub.close(appId);
      } catch {
        // 容器可能已关闭，忽略清理异常继续重建
      }
    }

    if (isStaleSession(request)) return;
    const launched = await hub.launch(launchInput);
    if (isStaleSession(request)) return;
    let app = await waitForStartup(launched);
    if (request.cancellation) await request.cancellation;
    if (taskIsCancelled() || isStaleSession(request)) return;

    // 启动中若收到新的（甚至连续的）组队邀请，循环补发热进房，确保客户端最终进入最新受邀房间
    while (request.pendingRoom && request.pendingRoom.launchRoom !== launchInput.launchRoom) {
      const { launchRoom: nextRoom, mode: nextMode } = request.pendingRoom;
      request.pendingRoom = undefined;
      launchInput = { ...launchInput, mode: nextMode ?? launchInput.mode, launchRoom: nextRoom };
      const joined = await hub.launch(launchInput);
      app = await waitForStartup(joined);
      if (request.cancellation) await request.cancellation;
      if (taskIsCancelled() || isStaleSession(request)) return;
    }

    const backgrounded = Boolean(getLaunchState().tasksByAppId.get(appId)?.backgrounded);
    refreshLocal();
    void getHubState().refreshHubPresence();

    if (backgrounded && app.mode === WorkspaceDisplayMode.Workspace) {
      // 后台启动完成时不抢当前页面焦点，保留就绪态供侧栏或 Toast 随时进入
      requests.set(appId, request);
      store.updateTask(appId, {
        status: AppLaunchState.Ready,
        percent: 100,
        cancelling: false,
        launchInput,
        mode: app.mode,
      });
      notifyToast({
        tone: 'success',
        title: `《${app.name || appName}》已加载完成`,
        description: '已在后台启动就绪，点击立即进入',
        action: {
          label: '立即进入',
          onClick: () => {
            if (requests.get(appId) === request) void enterHubLaunchTask(appId);
          },
        },
      });
      return;
    }

    dismissHubLaunchTask(appId);
    if (app.mode === WorkspaceDisplayMode.Workspace && !backgrounded) {
      getHubState().setActiveTab('hub');
    }

    const room = launchInput.launchRoom;
    notifyToast(room ? {
      tone: 'success',
      title: `正在进入《${app.name || appName}》`,
      description: `已连接 ${room.inviter.displayName} 的房间：${room.roomName || room.roomId}`,
    } : {
      tone: 'success',
      title: `已启动「${app.name}」`,
      description: app.mode === WorkspaceDisplayMode.Overlay
        ? '悬浮组件已在桌面打开'
        : `当前形态：${modeDisplayLabel(app.mode)}（关闭后自动结算本局并获得评分机会）`,
    });
  } catch (error) {
    if (request.cancellation) await request.cancellation;
    if (taskIsCancelled() || isStaleSession(request)) return;
    const message = error instanceof Error ? error.message : '请稍后重试。';
    if (message.endsWith(MINIAPP_INSTALL_CANCELLED_MESSAGE)) {
      markCancelled(appId, appName);
    } else {
      const task = getLaunchState().tasksByAppId.get(appId);
      if (requests.get(appId) === request) store.updateTask(appId, { status: AppLaunchState.Error, percent: null, message });
      if (!task || getLaunchState().activeModalAppId !== appId) {
        notifyToast({
          tone: 'error',
          title: launchInput.launchRoom ? '接受组队邀请失败' : `启动「${appName}」失败`,
          description: message,
        });
      }
    }
  } finally {
    const status = getLaunchState().tasksByAppId.get(appId)?.status;
    if (status === AppLaunchState.Cancelled || isStaleSession(request)) dismissHubLaunchTask(appId);
    else if (status !== 'ready' && status !== 'error') requests.delete(appId);
    store.finishLaunch(appId);
  }
}
