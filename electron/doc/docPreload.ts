/**
 * 极简只读权限的 LecDoc 嵌入式桥接 Preload：
 * 向内嵌视图暴露通用生命周期桥接及兼容的云文档桥接，
 * 绝不暴露 Orbit 主进程鉴权 Token、本地密钥库或系统 Shell 能力。
 */
import { contextBridge, ipcRenderer } from 'electron';
import { CAPSULE_BRIDGE_PROTOCOL_VERSION } from '../../src/shared/capsuleContract';
import type { OrbitCapsuleBridgeV1 } from '../../src/shared/capsule';

export interface OrbitDocPageContextPayload {
  pageId?: string;
  pageSlug?: string;
  pageTitle?: string;
  canEdit?: boolean;
  spaceName?: string;
}

export interface OrbitDocEditRequestPayload {
  pageId?: string;
  pageSlug?: string;
  pageTitle?: string;
  reason?: string;
}

// 由主进程在创建视图时固定代次，不从页面或 URL 读取身份。
const bootArgument = process.argv.find((arg) => arg.startsWith('--orbit-doc-boot='));
const boot = bootArgument && JSON.parse(decodeURIComponent(bootArgument.slice('--orbit-doc-boot='.length)));
function send(channel: string, payload: unknown) {
  if (boot) ipcRenderer.send(channel, payload, boot);
  else ipcRenderer.send(channel, payload);
}

const orbitCapsuleBridge: OrbitCapsuleBridgeV1 = {
  isOrbit: true,
  protocolVersion: CAPSULE_BRIDGE_PROTOCOL_VERSION,
  reportReady: (payload) => send('orbit:doc-bridge:ready', payload),
  reportBootFailed: (payload) => send('orbit:doc-bridge:bootFailed', payload),
  reportEditorState: (state) => send('orbit:doc-bridge:editorState', state),
  onPrepareForReload: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, requestId: string) => listener(requestId);
    ipcRenderer.on('orbit:doc-bridge:prepareForReload', handler);
    return () => { ipcRenderer.removeListener('orbit:doc-bridge:prepareForReload', handler); };
  },
  confirmReload: (reply) => send('orbit:doc-bridge:confirmReload', reply),
};

const orbitDocBridge = {
  ...orbitCapsuleBridge,
  notifyOverlayChange: (visible: boolean) => send('orbit:doc-bridge:overlayChange', visible),
  notifyPageContext: (ctx: OrbitDocPageContextPayload): void => {
    send('orbit:doc-bridge:pageContext', ctx);
  },
  requestEditAccess: (payload: OrbitDocEditRequestPayload): void => {
    send('orbit:doc-bridge:requestEdit', payload);
  },
  onThemeChanged: (listener: (theme: 'light' | 'dark' | 'system') => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, theme: 'light' | 'dark' | 'system') =>
      listener(theme);
    ipcRenderer.on('orbit:doc-bridge:themeChanged', handler);
    return () => ipcRenderer.removeListener('orbit:doc-bridge:themeChanged', handler);
  },
};

contextBridge.exposeInMainWorld('orbitCapsuleBridge', orbitCapsuleBridge);
contextBridge.exposeInMainWorld('orbitDocBridge', orbitDocBridge);
