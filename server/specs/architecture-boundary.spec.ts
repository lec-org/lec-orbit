import 'reflect-metadata';
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { AppModule } from '../src/app.module.js';
import { CoreAppModule } from '../src/core-app.module.js';
import { resolveServerRole } from '../src/config/server-role.js';
import { MiniAppsModule } from '../src/modules/miniapps/miniapps.module.js';
import { FunctionsModule } from '../src/modules/functions/functions.module.js';
import { NakamaModule } from '../src/modules/nakama/nakama.module.js';
import { EconomyModule } from '../src/modules/economy/economy.module.js';
import { PunchModule } from '../src/modules/punch/punch.module.js';
import { CapsulesModule } from '../src/modules/capsules/capsules.module.js';
import { WorkshopAppModule } from '../src/workshop-app.module.js';

const ImportedModuleSchema = z.union([
  z.custom<{ name: string }>((value) =>
    typeof value === 'function' && z.string().safeParse(Reflect.get(value, 'name')).success),
  z.object({ name: z.string() }).passthrough(),
]);
const ImportedModulesSchema = z.array(ImportedModuleSchema).catch([]);

function importedModules(moduleClass: new (...args: never[]) => unknown): string[] {
  const imports = ImportedModulesSchema.parse(Reflect.getMetadata(MODULE_METADATA.IMPORTS, moduleClass) ?? []);
  return imports.map((item) => item.name);
}

const ROOT = path.resolve(import.meta.dir, '..');

describe('Core / Workshop 进程边界守卫', () => {
  it('进程角色默认保持 all，仅接受显式 core / workshop / all，非法值直接拒绝启动', () => {
    expect(resolveServerRole(undefined)).toBe('all');
    expect(resolveServerRole('')).toBe('all');
    expect(resolveServerRole(' CORE ')).toBe('core');
    expect(resolveServerRole('workshop')).toBe('workshop');
    expect(() => resolveServerRole('miniapps-only')).toThrow(/ORBIT_SERVER_ROLE/);
  });

  it('CoreAppModule 不引入任何 Workshop 业务模块，WorkshopAppModule 不引入 Core 路由模块', () => {
    const core = importedModules(CoreAppModule);
    for (const forbidden of ['MiniAppsModule', 'FunctionsModule', 'NakamaModule', 'EconomyModule']) {
      expect(core).not.toContain(forbidden);
    }
    expect(core).toContain('CapsulesModule');
    expect(core).toContain('PunchModule');

    const workshop = importedModules(WorkshopAppModule);
    for (const forbidden of [
      'PunchModule',
      'CapsulesModule',
      'MailModule',
      'AnnouncementsModule',
      'StudioCalendarModule',
      'BotPetModule',
      'NotificationsModule',
      'RosterModule',
    ]) {
      expect(workshop).not.toContain(forbidden);
    }
    for (const required of ['MiniAppsModule', 'FunctionsModule', 'NakamaModule', 'EconomyModule']) {
      expect(workshop).toContain(required);
    }

    expect(importedModules(AppModule)).toEqual(
      expect.arrayContaining([CoreAppModule.name, WorkshopAppModule.name]),
    );
    expect(importedModules(CoreAppModule)).toEqual(expect.arrayContaining([PunchModule.name, CapsulesModule.name]));
    expect(importedModules(WorkshopAppModule)).toEqual(
      expect.arrayContaining([MiniAppsModule.name, FunctionsModule.name, NakamaModule.name, EconomyModule.name]),
    );
  });

  it('Punch / BotPet 只依赖 Economy 领域内核，不直接引入 Economy HTTP 模块', () => {
    for (const file of [
      'src/modules/punch/punch.module.ts',
      'src/modules/bot-pet/bot-pet.module.ts',
      'src/modules/functions/functions.module.ts',
    ]) {
      const source = readFileSync(path.join(ROOT, file), 'utf8');
      expect(source).toContain('EconomyCoreModule');
      expect(source).not.toMatch(/from '\.\.\/economy\/economy\.module\.js'/);
    }
  });
});
