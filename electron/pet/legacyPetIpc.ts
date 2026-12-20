import { type BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { z } from 'zod';
import { DesktopPetMessageSchema, OrbitPetPackManifestSchema } from '../../src/shared/pet';
import { FloatingPositionSchema } from '../../src/shared/ipc';
import type { MiniAppContainerManager } from '../miniapp/containerManager';
import type { WindowManager } from '../windows/windowManager';
import type { LegacyPetWindow } from './legacyPetWindow';

function matchesMainFrame(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent, win: BrowserWindow | null): boolean {
  return !!win && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame;
}

export function registerLegacyPetIpc(
  pet: LegacyPetWindow,
  windows: Pick<WindowManager, 'getMainWindow' | 'openMainToTab'>,
  apps: Pick<MiniAppContainerManager, 'deliverBotMessage' | 'notifyOfficialPetWalletChanged'>,
): void {
  const petId = OrbitPetPackManifestSchema.shape.id;
  // 校验桌宠 IPC 发送方，严格限定主窗口或桌宠窗口的主帧，阻止沙箱 iframe 或未知窗口越权调用
  const assertPetIpcSender = (
    event: Electron.IpcMainInvokeEvent,
    role: 'main' | 'pet' | 'mainOrPet',
  ): void => {
    const allowed =
      (role === 'main' && matchesMainFrame(event, windows.getMainWindow())) ||
      (role === 'pet' && matchesMainFrame(event, pet.getPetWindow())) ||
      (role === 'mainOrPet' &&
        (matchesMainFrame(event, windows.getMainWindow()) || matchesMainFrame(event, pet.getPetWindow())));
    if (!allowed) {
      throw new Error('拒绝来自未授权窗口或子帧的桌宠 IPC 调用');
    }
  };
  ipcMain.handle('orbit:pet:getState', (event) => {
    assertPetIpcSender(event, 'mainOrPet');
    return pet.getDesktopPetState();
  });
  ipcMain.handle('orbit:pet:listPacks', (event) => {
    assertPetIpcSender(event, 'mainOrPet');
    return pet.listPetPacks();
  });
  ipcMain.handle('orbit:pet:importPack', async (event) => {
    assertPetIpcSender(event, 'main');
    const choice = await dialog.showOpenDialog({
      title: '导入桌宠包',
      properties: ['openFile'],
      filters: [{ name: '桌宠包 ZIP 或 pet.json', extensions: ['zip', 'json'] }],
    });
    if (choice.canceled || !choice.filePaths.length) return { ok: false, canceled: true };
    return pet.importPetPackFromPath(choice.filePaths[0]);
  });
  ipcMain.handle('orbit:pet:removePack', (event, raw) => {
    assertPetIpcSender(event, 'main');
    return pet.removePetPack(petId.parse(raw));
  });
  ipcMain.handle('orbit:pet:selectPack', (event, raw) => {
    assertPetIpcSender(event, 'main');
    return pet.selectPetPack(petId.parse(raw));
  });
  ipcMain.handle('orbit:pet:pushMessage', (event, raw) => {
    assertPetIpcSender(event, 'main');
    const message = DesktopPetMessageSchema.parse(raw);
    if (!message.silent && !apps.deliverBotMessage(message)) {
      pet.pushDesktopPetMessage(message);
    }
  });
  ipcMain.on('orbit:pet:messagesReady', event => {
    if (matchesMainFrame(event, pet.getPetWindow())) pet.markMessagesReady();
  });
  ipcMain.handle('orbit:pet:notifyBubbleIdle', (event) => {
    assertPetIpcSender(event, 'pet');
    return pet.handlePetBubbleIdle();
  });
  ipcMain.handle('orbit:pet:notifyWalletChanged', (event) => {
    assertPetIpcSender(event, 'mainOrPet');
    apps.notifyOfficialPetWalletChanged();
    return pet.notifyPetWalletChanged();
  });
  ipcMain.handle('orbit:pet:setIgnoreMouseEvents', (event, raw) => {
    assertPetIpcSender(event, 'pet');
    return pet.setPetIgnoreMouseEvents(z.boolean().parse(raw));
  });
  ipcMain.handle('orbit:pet:saveAnchorX', (event, raw) => {
    assertPetIpcSender(event, 'pet');
    return pet.savePetAnchorX(z.number().finite().parse(raw));
  });
  ipcMain.handle('orbit:pet:startDrag', (event, raw) => {
    assertPetIpcSender(event, 'pet');
    FloatingPositionSchema.parse(raw);
  });
  ipcMain.handle('orbit:pet:dragMove', (event, raw) => {
    assertPetIpcSender(event, 'pet');
    FloatingPositionSchema.parse(raw);
  });
  ipcMain.handle('orbit:pet:endDrag', (event) => {
    assertPetIpcSender(event, 'pet');
    // 兼容旧渲染器，透明舞台不随拖动移动。
  });
  ipcMain.handle('orbit:pet:openInbox', (event) => {
    assertPetIpcSender(event, 'pet');
    return windows.openMainToTab('inbox');
  });
  ipcMain.handle('orbit:pet:openSettings', (event) => {
    assertPetIpcSender(event, 'pet');
    return windows.openMainToTab('settings');
  });
  ipcMain.handle('orbit:pet:openExternalUrl', (event, raw) => {
    assertPetIpcSender(event, 'pet');
    const url = new URL(z.string().max(2048).parse(raw));
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('仅允许 HTTPS 链接');
    return shell.openExternal(url.href);
  });
}
