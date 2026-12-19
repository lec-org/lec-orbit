import 'reflect-metadata';
import { expect, mock, test } from 'bun:test';
import { ForbiddenException } from '@nestjs/common';
import { strToU8, zipSync } from 'fflate';
import { OrbitPermission, type AuthUser } from '../src/modules/auth/auth.types.js';
import { MiniAppsService } from '../src/modules/miniapps/miniapps.service.js';

test('官方悬浮应用投稿权限不足时，上传和导入均不会留下对象或版本', async () => {
  const putPublicObject = mock(async () => 'https://example.test/object');
  const transaction = mock(async () => { throw new Error('试运行不提交版本'); });
  const service = new MiniAppsService(
    { transaction } as never, { findOne: async () => null } as never, {} as never, {} as never,
    { isConfigured: () => true, putPublicObject } as never, {} as never, {} as never,
  );
  const manifest = {
    id: 'orbit-desktop-pet', name: '桌宠', version: '1.0.0', entry: 'index.html', icon: 'icon.svg',
    window: { defaultMode: 'overlay', supportedModes: ['overlay'], width: 240, height: 240,
      sidepanelWidth: 400, resizable: false, allowFullscreen: false },
    permissions: { scopes: ['window.overlay'], networkDomains: [] },
  };
  const bundle = Buffer.from(zipSync({
    'orbit.manifest.json': strToU8(JSON.stringify(manifest)),
    'index.html': strToU8('<!doctype html><title>桌宠测试</title>'),
    'icon.svg': strToU8('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
  }));
  const member: AuthUser = {
    userId: 'member', username: 'member', displayName: '普通成员', avatar: '',
    organizations: ['lec-studio'], roles: [], permissions: [], isStudio: true, isCaptain: false,
  };
  const manager = { ...member, permissions: [OrbitPermission.MiniappManage] };
  for (const user of [member, { ...manager, isTestAccount: true }]) {
    await expect(service.uploadBundle(user, bundle, { channel: 'release' })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.importFromGitHub(user, {
      manifest, bundleUrl: 'https://github.com/example/app/releases/download/v1/pet.zip', bundleSha256: 'a'.repeat(64),
    })).rejects.toBeInstanceOf(ForbiddenException);
  }
  expect(putPublicObject).not.toHaveBeenCalled();
  expect(transaction).not.toHaveBeenCalled();

  await expect(service.uploadBundle(manager, bundle, { channel: 'release' })).rejects.toThrow('试运行不提交版本');
  expect(putPublicObject).toHaveBeenCalledTimes(2);
  expect(transaction).toHaveBeenCalledTimes(1);
});
