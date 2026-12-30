/**
 * 伴随式悬浮扩展宿主能力适配层：
 * - 任意扩展只要描述符具备悬浮能力（overlay + pet.feed）即开放 `orbit-pet://` 协议、
 *   `frame-src orbit-pet://pack` CSP 与沙箱脚本资源；
 * - `pet.feed` / `events.bot` 等敏感能力仍由宿主侧执行，保留确认弹窗、幂等键与窗口/账号归属校验；
 * - 通用容器只调用本模块导出的能力适配接口，不包含桌宠业务判断与协议字面量。
 */
import { app, dialog, ipcMain, type CustomScheme } from 'electron';
import { z } from 'zod';
import type { ExtensionDescriptor } from '../../src/shared/extension';
import type { MiniAppPermissionScope } from '../../src/shared/miniapp';
import type { DesktopPetMessageEvent } from '../../src/shared/pet';
import type { PetFeedService } from './petFeedService';
import type { snapshotPetScript } from '../pet/petPackManager';
import { isAllowedPetFrameNavigation, scriptAssetResponse } from '../pet/petProtocol';
import type {
  ContainerHost,
  RunningMiniAppInstance,
} from '../miniapp/containerManager/types';
import { hasExtensionCapability, hasExtensionSurface } from './runtime';

const PET_HOST_PROTOCOL_SCHEME = 'orbit-pet';
const PET_HOST_PACK_ORIGIN = 'orbit-pet://pack';

type PetScriptPack = Awaited<ReturnType<typeof snapshotPetScript>>;
type BotMessageSubscription = boolean | symbol;

interface PetHostInstanceState {
  scriptPack?: PetScriptPack;
  scriptPending?: symbol;
  botMessages?: BotMessageSubscription;
  pet?: PetFeedService;
}

const instanceStates = new WeakMap<RunningMiniAppInstance, PetHostInstanceState>();

function getInstanceState(inst: RunningMiniAppInstance): PetHostInstanceState {
  let state = instanceStates.get(inst);
  if (!state) {
    state = {};
    instanceStates.set(inst, state);
  }
  return state;
}

/** 只有 descriptor 同时满足 overlay 承载面与 `pet.feed` 能力（且已授权）时才启用桌宠宿主能力。 */
export function petHostSupportsDescriptor(
  descriptor: ExtensionDescriptor,
  grantedScopes: readonly MiniAppPermissionScope[] = [],
): boolean {
  return (
    hasExtensionSurface(descriptor, 'overlay') &&
    hasExtensionCapability(descriptor, 'pet.feed', grantedScopes)
  );
}

/** `orbit-pet://` 仅作为宿主特权协议注册，实际资源处理按扩展分区与授权实例隔离。 */
export function petHostPrivilegedSchemes(): CustomScheme[] {
  return [
    {
      scheme: PET_HOST_PROTOCOL_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
    },
  ];
}

export interface PetHostPartitionProtocolContext {
  readonly session: Electron.Session;
  readonly appId: string;
  readonly descriptor: ExtensionDescriptor;
  getInstance(appId: string): RunningMiniAppInstance | undefined;
  ownsOverlay(inst: RunningMiniAppInstance): boolean;
  hasCapability(inst: RunningMiniAppInstance, scope: MiniAppPermissionScope): boolean;
}

export function installPetHostPartitionProtocol(ctx: PetHostPartitionProtocolContext): void {
  if (!petHostSupportsDescriptor(ctx.descriptor, ctx.descriptor.scopes)) return;
  ctx.session.protocol.handle(PET_HOST_PROTOCOL_SCHEME, request => {
    const inst = ctx.getInstance(ctx.appId);
    const pack = inst ? instanceStates.get(inst)?.scriptPack : undefined;
    if (
      !pack ||
      !inst?.overlayDispatch ||
      inst.view.webContents.session !== ctx.session ||
      !ctx.ownsOverlay(inst) ||
      !ctx.hasCapability(inst, 'pet.feed')
    ) {
      return new Response(null, { status: 403 });
    }
    return scriptAssetResponse(request, pack);
  });
}

/** 桌宠文档 CSP 追加项；未授权或非候选扩展不追加 `orbit-pet://` 来源。 */
export function petHostDocumentCspExtension(
  descriptor: ExtensionDescriptor,
  grantedScopes: readonly MiniAppPermissionScope[] = [],
): string | undefined {
  if (!petHostSupportsDescriptor(descriptor, grantedScopes)) return undefined;
  return `; frame-src ${PET_HOST_PACK_ORIGIN}`;
}

export function petHostBlocksWindowOpen(inst: RunningMiniAppInstance): boolean {
  return instanceStates.get(inst)?.scriptPack !== undefined;
}

export function petHostBeginLoading(inst: RunningMiniAppInstance): void {
  getInstanceState(inst).botMessages = false;
}

export function petHostShouldIgnoreStopLoading(inst: RunningMiniAppInstance): boolean {
  return petHostSupportsDescriptor(inst.extension, inst.grantedScopes) && !inst.loading;
}

export function installPetHostNavigationGuards(
  inst: RunningMiniAppInstance,
  onMainFrameNavigationStart: () => void,
): boolean {
  if (!petHostSupportsDescriptor(inst.extension, inst.grantedScopes)) return false;
  const wc = inst.view.webContents;
  wc.on('will-frame-navigate', event => {
    const packId = instanceStates.get(inst)?.scriptPack?.id ?? '';
    if (!event.isMainFrame && !isAllowedPetFrameNavigation(event.url, packId)) {
      event.preventDefault();
    }
  });
  wc.on('did-start-navigation', event => {
    if (!event.isMainFrame || event.isSameDocument) return;
    const state = getInstanceState(inst);
    state.scriptPack = undefined;
    state.scriptPending = undefined;
    onMainFrameNavigationStart();
  });
  return true;
}

export function deliverPetHostBotMessage(
  host: ContainerHost,
  message: DesktopPetMessageEvent,
): boolean {
  if (message.silent) return false;
  for (const inst of host.instances.values()) {
    if (
      instanceStates.get(inst)?.botMessages !== true ||
      !host.hasInstanceCapability(inst, 'events.bot') ||
      !host.ownsOverlay(inst) ||
      inst.loading ||
      inst.error
    ) {
      continue;
    }
    const wc = inst.view.webContents;
    if (wc.isDestroyed() || wc.isCrashed()) continue;
    const { title, level, mood } = message;
    const text = message.bubbleText || message.body || title;
    wc.send('orbit:sdk:event:botMessage', {
      title,
      level,
      mood,
      bubbleText: Array.from(text).slice(0, 120).join(''),
    });
    return true;
  }
  return false;
}

export function notifyPetHostWalletChanged(host: ContainerHost): void {
  for (const inst of host.instances.values()) {
    if (
      !inst.overlayDispatch ||
      !host.ownsOverlay(inst) ||
      !host.hasInstanceCapability(inst, 'pet.feed')
    ) {
      continue;
    }
    const wc = inst.view.webContents;
    if (!wc.isDestroyed() && !wc.isCrashed()) {
      wc.send('orbit:sdk:event:petWalletChanged');
    }
  }
}

export interface PetHostSdkIpcShared {
  authorizedCaller(
    event: Electron.IpcMainInvokeEvent,
    scope: MiniAppPermissionScope,
  ): RunningMiniAppInstance;
}

export interface PetHostSdkIpcGroups {
  registerLegacyScriptHandlers(): void;
  registerBotMessageHandler(): void;
  registerFeedHandlers(): void;
}

export function createPetHostSdkIpc(
  host: ContainerHost,
  shared: PetHostSdkIpcShared,
): PetHostSdkIpcGroups {
  const { authorizedCaller } = shared;

  const pet = async (event: Electron.IpcMainInvokeEvent) => {
    const inst = authorizedCaller(event, 'pet.feed');
    const state = getInstanceState(inst);
    if (state.pet) return state.pet;
    const { PetFeedService } = await import('./petFeedService');
    authorizedCaller(event, 'pet.feed');
    return (state.pet ??= new PetFeedService({
      getUserId: () => (host.ownsOverlay(inst) ? host.currentUser() : null),
      getOrbitApiToken: host.deps.getOrbitApiToken,
      confirm: message => host.confirmOverlay(inst, message),
      onWalletChanged: (userId) => {
        if (host.currentUser() !== userId) return;
        host.deps.notifyPetWalletChanged();
        // A replacement window may have loaded its profile while the request was still in flight.
        if (host.instances.get(inst.appId) !== inst) notifyPetHostWalletChanged(host);
      },
    }));
  };

  return {
    registerLegacyScriptHandlers() {
      ipcMain.handle('orbit:sdk:pet:scriptOff', event => {
        const inst = authorizedCaller(event, 'pet.feed');
        const state = getInstanceState(inst);
        state.scriptPack = undefined;
        state.scriptPending = undefined;
      });
      ipcMain.handle('orbit:sdk:pet:script', async (event, id) => {
        const inst = authorizedCaller(event, 'pet.feed');
        const state = getInstanceState(inst);
        if (state.scriptPending || typeof id !== 'string') return null;
        const pending = Symbol();
        state.scriptPending = pending;
        try {
          const { snapshotPetScript } = await import('../pet/petPackManager');
          if (state.scriptPending !== pending) return null;
          let pack;
          try {
            pack = await snapshotPetScript(app.getPath('userData'), id);
          } catch {
            throw new Error('旧版交互包不可用');
          }
          if (state.scriptPending !== pending || !host.ownsOverlay(inst)) return null;
          if (!await host.confirmOverlay(inst, `仅本次运行「${pack.name}」（${id}）的本地脚本？请只启用可信皮肤。`)) return null;
          if (state.scriptPending !== pending) return null;
          authorizedCaller(event, 'pet.feed');
          state.scriptPack = pack;
          return { id, name: pack.name, entryUrl: pack.entryUrl };
        } finally {
          if (state.scriptPending === pending) state.scriptPending = undefined;
        }
      });
      ipcMain.handle('orbit:sdk:pet:legacy', async event => {
        const inst = authorizedCaller(event, 'pet.feed');
        const { readLegacyPet, listLegacyPets } = await import('../legacyPet');
        const root = app.getPath('userData');
        const packs = await listLegacyPets(root);
        const check = () => {
          if (authorizedCaller(event, 'pet.feed') !== inst || !inst.standaloneWindow ||
              inst.standaloneWindow.isDestroyed()) throw new Error('桌宠窗口已关闭');
          return inst.standaloneWindow;
        };
        check();
        if (!packs.length) throw new Error('未找到可导入的旧版皮肤');
        const config = host.deps.getLegacyConfig();
        let index = Math.max(0, packs.findIndex(pack => pack.id === config.desktopPetPackId));
        if (packs.length > 1) {
          let offset = 0;
          while (true) {
            const page = packs.slice(offset, offset + 4);
            const buttons = ['取消', ...page.map(pack => `${pack.name} (${pack.id})`)];
            if (packs.length > 4) buttons.push(offset + 4 < packs.length ? '下一页' : '回到首页');
            const { response } = await dialog.showMessageBox(check(), {
              title: 'Orbit', message: '选择要复制的旧版皮肤', buttons, cancelId: 0, defaultId: 0,
            });
            if (response <= 0) throw new Error('已取消导入');
            if (response <= page.length) {
              index = offset + response - 1;
              break;
            }
            offset = offset + 4 < packs.length ? offset + 4 : 0;
          }
        }
        check();
        const { name, id } = packs[index];
        if (!await host.confirmOverlay(inst, `将「${name}」（${id}）复制到当前账号？保留原文件，不运行脚本。`)) {
          throw new Error('已取消导入');
        }
        check();
        const result = await readLegacyPet(root, { ...config, desktopPetPackId: id });
        check();
        return result;
      });
    },

    registerBotMessageHandler() {
      ipcMain.handle('orbit:sdk:events:bot', async (event, raw) => {
        const inst = authorizedCaller(event, 'events.bot');
        const state = getInstanceState(inst);
        if (typeof state.botMessages === 'symbol') throw new Error('正在确认消息授权');
        if (!z.boolean().parse(raw)) {
          state.botMessages = false;
          return false;
        }
        if (state.botMessages) return true;
        const pending = Symbol();
        state.botMessages = pending;
        try {
          const confirmed = await host.confirmOverlay(inst, '允许桌宠扩展在本次运行期间显示机器人消息摘要？');
          if (state.botMessages !== pending) return false;
          state.botMessages = confirmed;
          return state.botMessages;
        } finally {
          if (state.botMessages === pending) state.botMessages = false;
        }
      });
    },

    registerFeedHandlers() {
      ipcMain.handle('orbit:sdk:pet:profile', async event => (await pet(event)).getPetProfile());
      ipcMain.handle('orbit:sdk:pet:feed', async (event, food, key, retry) =>
        (await pet(event)).feedPet(food, key, retry === true));
    },
  };
}
