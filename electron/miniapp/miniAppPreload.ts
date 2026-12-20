import { OrderState, WorkspaceDisplayMode } from '../../src/shared/business-enums';
/**
 * 工坊小程序 / 小游戏专用最小权限 Preload（contextIsolation: true, sandbox: true, nodeIntegration: false）：
 * - 仅暴露受控的 window.orbitSDK
 * - 绝不暴露主进程认证 Token、本地密钥库、文件系统或系统 Shell
 * - 主进程依据 event.sender.id 绑定真实 appId，调用方无法伪造跨应用身份
 */
import { contextBridge, ipcRenderer } from 'electron';

export type OrbitSdkTheme = 'light' | 'dark';
export type OrbitSdkMode = `${WorkspaceDisplayMode}`;

export interface OrbitSdkUser {
  userId: string;
  username?: string;
  displayName: string;
  avatar?: string;
  isAdmin: boolean;
}

export interface OrbitSdkEnvInfo {
  appId: string;
  name: string;
  version: string;
  mode: OrbitSdkMode;
  platform: string;
  theme: OrbitSdkTheme;
  crossOriginIsolated: boolean;
  orbitVersion: string;
}

export type OrbitSdkAsset = 'coin' | 'punch_minutes';

export interface OrbitSdkWalletSummary {
  coinBalance: number;
  frozenCoins: number;
  lifetimeEarnedCoins: number;
  weeklyRecordedMinutes: number;
  weeklyTradeMinutes: number;
  punchAffectsAssessment: boolean;
  quotas: {
    maxCoinPerOrder: number;
    maxPunchPerOrder: number;
    dailyCoinRemaining: number;
    weeklyCoinGainRemaining: number;
    weeklyPunchGainRemaining: number;
    weeklyPunchLossRemaining: number;
    activeOrdersCount: number;
    maxActiveOrders: number;
  };
}

export interface OrbitSdkWagerCreateInput {
  asset: OrbitSdkAsset;
  amount: number;
  matchId: string;
  opponentUserId?: string;
  title: string;
  acceptTimeoutSeconds?: number;
}

export interface OrbitSdkTipInput {
  toUserId: string;
  amount: number;
  note: string;
}

export interface OrbitSdkSpendInput {
  amount: number;
  title: string;
  itemId?: string;
  idempotencyKey?: string;
}

export interface OrbitSdkOrderTicket {
  orderId: string;
  appId: string;
  orderType: string;
  matchId: string;
  title: string;
  asset: OrbitSdkAsset;
  amount: number;
  weekKey: string;
  status: `${OrderState}`;
  creatorUserId: string;
  opponentUserId?: string;
  winnerUserId?: string;
  loserUserId?: string;
  summary?: string;
  acceptExpiresAt: number;
  settleExpiresAt?: number;
  settledAt?: number;
  createdAt: number;
}

export interface OrbitSdkNakamaSession {
  host: string;
  port: string;
  useSSL: boolean;
  token: string;
  refreshToken: string;
  userId: string;
  orbitUserId: string;
  username: string;
  displayName: string;
  expiresAt: number;
  created: boolean;
}

export interface OrbitSdkStudioMember {
  userId: string;
  username: string;
  displayName: string;
  avatar: string;
  enrollYear: number | null;
  isCaptain: boolean;
  isPlayingThisApp: boolean;
  playingAppName: string | null;
  isSelf: boolean;
}

export interface OrbitSdkRoomInviteInput {
  toUserIds: string[];
  roomId: string;
  roomName?: string;
  message?: string;
  mode?: OrbitSdkMode;
  expiresInSeconds?: number;
  meta?: Record<string, unknown>;
}

export interface OrbitSdkRoomInviteResult {
  ok: true;
  appId: string;
  roomId: string;
  expiresAt: string;
  sent: Array<{ userId: string; displayName: string; inviteId: string }>;
}

export interface OrbitSdkRoomJoinPayload {
  inviteId: string;
  appId: string;
  roomId: string;
  roomName?: string;
  mode?: OrbitSdkMode;
  message?: string;
  meta?: Record<string, unknown>;
  inviter: {
    userId: string;
    username?: string;
    displayName: string;
    avatar?: string;
  };
  acceptedAt: string;
}

export interface OrbitSdkRealtimeMessage {
  roomId: string | null;
  event: string;
  payload: unknown;
  ts: number;
}

export interface OrbitSdkCloudCallOptions {
  previewVersionId?: string;
}

const roomJoinListeners = new Set<(payload: OrbitSdkRoomJoinPayload) => void>();
let bufferedRoomJoin: OrbitSdkRoomJoinPayload | null = null;
ipcRenderer.on('orbit:sdk:event:roomJoin', (_event: Electron.IpcRendererEvent, payload: OrbitSdkRoomJoinPayload) => {
  if (roomJoinListeners.size === 0) {
    // 缓冲冷启动期间先于页面业务脚本注册监听器到达的进房上下文
    bufferedRoomJoin = payload;
    return;
  }
  bufferedRoomJoin = null;
  for (const listener of roomJoinListeners) {
    listener(payload);
  }
});

const orbitSDK = {
  sdkVersion: '1.4.0' as const,
  isOrbit: true as const,

  reminders: {
    schedule: (input: unknown) => ipcRenderer.invoke('orbit:sdk:reminders:schedule', input),
    cancel: (id: string) => ipcRenderer.invoke('orbit:sdk:reminders:cancel', id),
    onDue: (listener: (input: unknown) => void) => {
      const wrapped = (_: Electron.IpcRendererEvent, input: unknown) => listener(input);
      ipcRenderer.on('orbit:sdk:event:reminder', wrapped);
      return () => ipcRenderer.removeListener('orbit:sdk:event:reminder', wrapped);
    },
  },
  events: {
    enableBotMessages: (enabled: boolean) => ipcRenderer.invoke('orbit:sdk:events:bot', enabled),
    onBotMessage: (listener: (message: unknown) => void) => {
      const wrapped = (_: Electron.IpcRendererEvent, message: unknown) => listener(message);
      ipcRenderer.on('orbit:sdk:event:botMessage', wrapped);
      return () => ipcRenderer.removeListener('orbit:sdk:event:botMessage', wrapped);
    },
  },
  pet: {
    enableLegacyScript: (id: string) => ipcRenderer.invoke('orbit:sdk:pet:script', id),
    disableLegacyScript: () => ipcRenderer.invoke('orbit:sdk:pet:scriptOff'),
    readLegacyPet: () => ipcRenderer.invoke('orbit:sdk:pet:legacy'),
    getPetProfile: () => ipcRenderer.invoke('orbit:sdk:pet:profile'),
    feedPet: (food: string, key: string, retry = false) => ipcRenderer.invoke('orbit:sdk:pet:feed', food, key, retry),
    onWalletChanged: (listener: () => void) => {
      const wrapped = () => listener();
      ipcRenderer.on('orbit:sdk:event:petWalletChanged', wrapped);
      return () => ipcRenderer.removeListener('orbit:sdk:event:petWalletChanged', wrapped);
    },
  },
  floating: {
    readLegacyHealth: () => ipcRenderer.invoke('orbit:sdk:floating:legacy'),
    getState: () => ipcRenderer.invoke('orbit:sdk:floating:state'),
    refreshState: () => ipcRenderer.invoke('orbit:sdk:floating:refresh'),
    submitPunch: (action: string) => ipcRenderer.invoke('orbit:sdk:floating:punch', action),
    openMain: () => ipcRenderer.invoke('orbit:sdk:floating:openMain'),
    onStateChanged: (listener: (input: unknown) => void) => {
      const wrapped = (_: Electron.IpcRendererEvent, input: unknown) => listener(input);
      ipcRenderer.on('orbit:sdk:event:floating', wrapped);
      return () => ipcRenderer.removeListener('orbit:sdk:event:floating', wrapped);
    },
  },
  overlay: {
    close: () => ipcRenderer.invoke('orbit:sdk:overlay:close'),
    startDrag: () => ipcRenderer.invoke('orbit:sdk:overlay', { action: 'startDrag' }),
    endDrag: () => ipcRenderer.invoke('orbit:sdk:overlay', { action: 'endDrag' }),
    setTucked: (tucked: boolean) => ipcRenderer.invoke('orbit:sdk:overlay', { action: 'setTucked', tucked }),
    snapToEdge: () => ipcRenderer.invoke('orbit:sdk:overlay', { action: 'snapToEdge' }),
    setClickThrough: (ignore: boolean) => ipcRenderer.invoke('orbit:sdk:overlay', { action: 'setClickThrough', ignore }),
    resize: (width: number, height: number) => ipcRenderer.invoke('orbit:sdk:overlay', { action: 'resize', width, height }),
  },
  env: {
    getInfo: (): Promise<OrbitSdkEnvInfo> => ipcRenderer.invoke('orbit:sdk:env:getInfo'),
    getTheme: (): Promise<OrbitSdkTheme> => ipcRenderer.invoke('orbit:sdk:env:getTheme'),
    onThemeChange: (listener: (theme: OrbitSdkTheme) => void): (() => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, theme: OrbitSdkTheme) => listener(theme);
      ipcRenderer.on('orbit:sdk:event:themeChanged', wrapped);
      return () => ipcRenderer.removeListener('orbit:sdk:event:themeChanged', wrapped);
    },
    onModeChange: (listener: (mode: OrbitSdkMode) => void): (() => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, mode: OrbitSdkMode) => listener(mode);
      ipcRenderer.on('orbit:sdk:event:modeChanged', wrapped);
      return () => ipcRenderer.removeListener('orbit:sdk:event:modeChanged', wrapped);
    },
  },

  user: {
    getCurrent: (): Promise<OrbitSdkUser | null> => ipcRenderer.invoke('orbit:sdk:user:getCurrent'),
  },

  storage: {
    get: <T = unknown>(key: string): Promise<T | null> =>
      ipcRenderer.invoke('orbit:sdk:storage:get', key),
    set: (key: string, value: unknown): Promise<void> =>
      ipcRenderer.invoke('orbit:sdk:storage:set', { key, value }),
    remove: (key: string): Promise<void> => ipcRenderer.invoke('orbit:sdk:storage:remove', key),
    keys: (): Promise<string[]> => ipcRenderer.invoke('orbit:sdk:storage:keys'),
  },

  ui: {
    toast: (message: string, tone: 'info' | 'success' | 'warning' | 'error' = 'info'): Promise<void> =>
      ipcRenderer.invoke('orbit:sdk:ui:toast', { message, tone }),
    requestMode: (mode: OrbitSdkMode): Promise<boolean> =>
      ipcRenderer.invoke('orbit:sdk:ui:requestMode', mode),
  },

  clipboard: {
    writeText: (text: string): Promise<void> =>
      ipcRenderer.invoke('orbit:sdk:clipboard:writeText', text),
  },

  lifecycle: {
    onPause: (listener: () => void): (() => void) => {
      const wrapped = () => listener();
      ipcRenderer.on('orbit:sdk:event:pause', wrapped);
      return () => ipcRenderer.removeListener('orbit:sdk:event:pause', wrapped);
    },
    onResume: (listener: () => void): (() => void) => {
      const wrapped = () => listener();
      ipcRenderer.on('orbit:sdk:event:resume', wrapped);
      return () => ipcRenderer.removeListener('orbit:sdk:event:resume', wrapped);
    },
  },

  economy: {
    isNative: true as const,
    getWallet: (): Promise<OrbitSdkWalletSummary> =>
      ipcRenderer.invoke('orbit:sdk:economy:getWallet'),
    wager: {
      create: (input: OrbitSdkWagerCreateInput): Promise<OrbitSdkOrderTicket> =>
        ipcRenderer.invoke('orbit:sdk:economy:wager:create', input),
      accept: (orderId: string): Promise<OrbitSdkOrderTicket> =>
        ipcRenderer.invoke('orbit:sdk:economy:wager:accept', orderId),
      cancel: (orderId: string): Promise<void> =>
        ipcRenderer.invoke('orbit:sdk:economy:wager:cancel', orderId),
      get: (orderId: string): Promise<OrbitSdkOrderTicket> =>
        ipcRenderer.invoke('orbit:sdk:economy:wager:get', orderId),
    },
    tip: (input: OrbitSdkTipInput): Promise<OrbitSdkOrderTicket> =>
      ipcRenderer.invoke('orbit:sdk:economy:tip', input),
    spend: (input: OrbitSdkSpendInput): Promise<OrbitSdkOrderTicket> =>
      ipcRenderer.invoke('orbit:sdk:economy:spend', input),
  },

  multiplayer: {
    getNakamaSession: (): Promise<OrbitSdkNakamaSession> =>
      ipcRenderer.invoke('orbit:sdk:multiplayer:getNakamaSession'),
    listStudioMembers: (options?: { includeSelf?: boolean }): Promise<OrbitSdkStudioMember[]> =>
      ipcRenderer.invoke('orbit:sdk:multiplayer:listStudioMembers', options ?? {}),
    sendRoomInvite: (input: OrbitSdkRoomInviteInput): Promise<OrbitSdkRoomInviteResult> =>
      ipcRenderer.invoke('orbit:sdk:multiplayer:sendRoomInvite', input),
    getLaunchRoom: (): Promise<OrbitSdkRoomJoinPayload | null> =>
      ipcRenderer.invoke('orbit:sdk:multiplayer:getLaunchRoom'),
    onRoomJoin: (listener: (payload: OrbitSdkRoomJoinPayload) => void): (() => void) => {
      roomJoinListeners.add(listener);
      if (bufferedRoomJoin) {
        const pending = bufferedRoomJoin;
        bufferedRoomJoin = null;
        queueMicrotask(() => {
          if (roomJoinListeners.has(listener)) {
            listener(pending);
          }
        });
      }
      return () => {
        roomJoinListeners.delete(listener);
      };
    },
  },

  cloud: {
    call: <T = unknown>(
      fnName: string,
      payload?: unknown,
      options?: OrbitSdkCloudCallOptions,
    ): Promise<T> =>
      ipcRenderer.invoke('orbit:sdk:cloud:call', {
        fnName,
        payload,
        previewVersionId: options?.previewVersionId,
      }),
    stream: async <T = unknown>(
      fnName: string,
      payload: unknown,
      onChunk: (chunk: T) => void,
      options?: OrbitSdkCloudCallOptions,
    ): Promise<void> => {
      const streamId = `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const handler = (
        _event: Electron.IpcRendererEvent,
        msg: { streamId?: string; chunk?: T; done?: boolean },
      ) => {
        if (msg?.streamId !== streamId) return;
        if (!msg.done && msg.chunk !== undefined) {
          onChunk(msg.chunk);
        }
      };
      ipcRenderer.on('orbit:sdk:event:cloudStreamChunk', handler);
      try {
        await ipcRenderer.invoke('orbit:sdk:cloud:stream', {
          streamId,
          fnName,
          payload,
          previewVersionId: options?.previewVersionId,
        });
      } finally {
        ipcRenderer.removeListener('orbit:sdk:event:cloudStreamChunk', handler);
      }
    },
  },

  realtime: {
    joinRoom: (roomId: string): Promise<{ ok: boolean; appId: string; roomId: string }> =>
      ipcRenderer.invoke('orbit:sdk:realtime:joinRoom', roomId),
    leaveRoom: (roomId: string): Promise<{ ok: boolean; appId: string; roomId: string }> =>
      ipcRenderer.invoke('orbit:sdk:realtime:leaveRoom', roomId),
    onMessage: (listener: (msg: OrbitSdkRealtimeMessage) => void): (() => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, msg: OrbitSdkRealtimeMessage) =>
        listener(msg);
      ipcRenderer.on('orbit:sdk:event:realtime', wrapped);
      return () => ipcRenderer.removeListener('orbit:sdk:event:realtime', wrapped);
    },
  },
};

if (process.isMainFrame !== false) contextBridge.exposeInMainWorld('orbitSDK', orbitSDK);
