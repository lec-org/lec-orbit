import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import * as ts from 'typescript';

const ROOT = path.resolve(import.meta.dir, '..');

const SPLIT_FAMILIES: Array<{ name: string; files: string[] }> = [
  { name: 'App', files: ['src/app/App.tsx', 'src/app/hooks/useAppLifecycle.tsx', 'src/app/hooks/useAppShellChrome.tsx', 'src/app/appShared.tsx'] },
  { name: 'hub', files: ['src/pages/hub/index.tsx', 'src/pages/hub/hooks/useHubWorkspaceState.tsx', 'src/pages/hub/hooks/useHubUploadActions.tsx', 'src/pages/hub/hooks/useHubWorkspacePanels.tsx', 'src/pages/hub/hooks/useHubWorkspaceView.tsx', 'src/pages/hub/hubWorkspaceShared.tsx'] },
  { name: 'inbox', files: ['src/pages/inbox/index.tsx', 'src/pages/inbox/hooks/useInboxActions.tsx', 'src/pages/inbox/hooks/useInboxView.tsx', 'src/pages/inbox/inboxShared.tsx'] },
  { name: 'punch-cards', files: ['src/pages/punch-cards/index.tsx', 'src/pages/punch-cards/hooks/usePunchCardsController.tsx', 'src/pages/punch-cards/punchCardsShared.tsx'] },
  { name: 'punch-today', files: ['src/pages/punch-today/index.tsx', 'src/pages/punch-today/hooks/usePunchTodayState.tsx', 'src/pages/punch-today/hooks/usePunchTodayLayout.tsx', 'src/pages/punch-today/punchTodayShared.tsx'] },
  { name: 'schedule', files: ['src/pages/schedule/index.tsx', 'src/pages/schedule/hooks/useSchedulePageState.tsx', 'src/pages/schedule/hooks/useSchedulePageActions.tsx', 'src/pages/schedule/hooks/useSchedulePageEventPopover.tsx', 'src/pages/schedule/hooks/useSchedulePageView.tsx', 'src/pages/schedule/schedulePageShared.tsx'] },
  { name: 'calendar-dialogs', files: ['src/pages/schedule/CalendarItemDialogs.tsx', 'src/pages/schedule/dialogs/event-task-editor/useEventTaskEditorForm.tsx', 'src/pages/schedule/dialogs/event-task-editor/useEventTaskEditorSubmit.tsx', 'src/pages/schedule/dialogs/event-task-editor/EventTaskEditorForm.tsx', 'src/pages/schedule/dialogs/event-task-editor/EventTaskEditorFooter.tsx', 'src/pages/schedule/calendarCategoryDialog.tsx', 'src/pages/schedule/calendarDialogsShared.tsx'] },
  { name: 'miniapps service', files: ['server/src/modules/miniapps/miniapps.service.ts', 'server/src/modules/miniapps/miniAppsCatalogMethods.ts', 'server/src/modules/miniapps/miniAppsPublishMethods.ts', 'server/src/modules/miniapps/miniappsShared.ts'] },
  { name: 'punch cards service', files: ['server/src/modules/punch/punch-cards.service.ts', 'server/src/modules/punch/punchCardsGameState.ts', 'server/src/modules/punch/punchCardsActionMethods.ts', 'server/src/modules/punch/punchCardsEntertainmentMethods.ts', 'server/src/modules/punch/punchCardsShared.ts'] },
  { name: 'team ops', files: ['server/src/modules/punch/punch-team-ops.controller.ts', 'server/src/modules/punch/punchTeamOpsReportMethods.ts', 'server/src/modules/punch/punchTeamOpsLedgerMethods.ts', 'server/src/modules/punch/punchTeamOpsNotificationMethods.ts', 'server/src/modules/punch/punchTeamOpsShared.ts'] },
  { name: 'calendar occurrence', files: ['server/src/modules/calendar/calendar-occurrence.service.ts', 'server/src/modules/calendar/calendarOccurrenceApply.ts', 'server/src/modules/calendar/calendarOccurrenceShared.ts'] },
  { name: 'mail service', files: ['server/src/modules/mail/mail.service.ts', 'server/src/modules/mail/mailQueueMethods.ts', 'server/src/modules/mail/mailDeliveryMethods.ts', 'server/src/modules/mail/mailTemplateMethods.ts', 'server/src/modules/mail/mailQueryMethods.ts', 'server/src/modules/mail/mailShared.ts'] },
  { name: 'engagement', files: ['server/src/modules/miniapps/miniapps-engagement.service.ts', 'server/src/modules/miniapps/miniAppsStatsMethods.ts', 'server/src/modules/miniapps/miniAppsRoomInviteMethods.ts', 'server/src/modules/miniapps/miniAppsPresenceMethods.ts', 'server/src/modules/miniapps/miniappsEngagementShared.ts'] },
  { name: 'studio calendar', files: ['server/src/modules/calendar/studio-calendar.service.ts', 'server/src/modules/calendar/studioCalendarUpdate.ts', 'server/src/modules/calendar/studioCalendarShared.ts'] },
  { name: 'titles service', files: ['server/src/modules/punch/punch-titles.service.ts', 'server/src/modules/punch/punchTitlesCardData.ts', 'server/src/modules/punch/punchTitlesShared.ts'] },
  { name: 'stats service', files: ['server/src/modules/punch/punch-stats-assessment.service.ts', 'server/src/modules/punch/punchStatsRankingMethods.ts', 'server/src/modules/punch/punchStatsShared.ts'] },
  { name: 'localDocHost', files: ['electron/doc/localDocHost.ts', 'electron/doc/localDocHostHandlers.ts', 'electron/doc/localDocHostShared.ts'] },
  { name: 'releaseUpdater', files: ['electron/updater/releaseUpdater.ts', 'electron/updater/releaseUpdaterOperations.ts', 'electron/updater/releaseUpdaterShared.ts'] },
  { name: 'home widget cards', files: ['src/pages/punch-today/HomeWidgetCards.tsx', 'src/pages/punch-today/widgets/DutyRosterWidget.tsx', 'src/pages/punch-today/widgets/FocusReminderWidget.tsx', 'src/pages/punch-today/homeWidgetShared.tsx'] },
];

function topLevelDeclarations(relPath: string): Array<{ name: string; text: string }> {
  const source = readFileSync(path.join(ROOT, relPath), 'utf8');
  const isTsx = relPath.endsWith('.tsx');
  const sf = ts.createSourceFile(relPath, source, ts.ScriptTarget.Latest, true, isTsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Array<{ name: string; text: string }> = [];
  for (const st of sf.statements) {
    let name: string | null = null;
    if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st) || ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st) || ts.isEnumDeclaration(st)) && st.name) {
      name = st.name.text;
    } else if (ts.isVariableStatement(st)) {
      const first = st.declarationList.declarations[0];
      if (first && ts.isIdentifier(first.name)) name = first.name.text;
    }
    if (!name) continue;
    out.push({ name, text: st.getText(sf).replace(/\s+/g, ' ').trim() });
  }
  return out;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(rel);
    return /\.(ts|tsx)$/.test(entry.name) ? [rel] : [];
  });
}

function exportedUnionLiterals(relPath: string, typeName: string): string[] {
  const source = readFileSync(path.join(ROOT, relPath), 'utf8');
  const sf = ts.createSourceFile(relPath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  for (const st of sf.statements) {
    if (!ts.isTypeAliasDeclaration(st) || st.name.text !== typeName) continue;
    const literals: string[] = [];
    const collect = (node: ts.Node): void => {
      if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) {
        literals.push(node.literal.text);
      }
      ts.forEachChild(node, collect);
    };
    collect(st.type);
    return literals;
  }
  throw new Error(`未找到类型 ${typeName}: ${relPath}`);
}

describe('拆分结构防回归检查', () => {
  test('业务代码不再使用兼容聚合 useOrbitStore，统一走 session / punch / hub 域 Store', () => {
    const violations = sourceFiles('src')
      .filter((file) => !file.startsWith(path.join('src', 'stores', 'useOrbitStore')))
      .filter((file) => /(?<![/\w])useOrbitStore\b/.test(readFileSync(path.join(ROOT, file), 'utf8')));
    expect(violations).toEqual([]);
  });

  test('拆分家族内不存在重复的顶层声明（统一由 shared 模块提供）', () => {
    const failures: string[] = [];
    for (const family of SPLIT_FAMILIES) {
      const seen = new Map<string, string>();
      for (const file of family.files) {
        for (const decl of topLevelDeclarations(file)) {
          const key = `${decl.name}::${decl.text}`;
          const previous = seen.get(key);
          if (previous) failures.push(`${family.name}: ${decl.name} 同时存在于 ${previous} 与 ${file}`);
          else seen.set(key, file);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  test('关键入口保留兼容导出且共享实现保持单例', async () => {
    const memberDialog = readFileSync(path.join(ROOT, 'src/components/MemberProfileDialog.tsx'), 'utf8');
    expect(memberDialog).toMatch(/export type \{[^}]*MemberProfileDialogProps[^}]*\} from '\.\/memberProfileHelpers'/);

    const calendarEntry = await import('../src/pages/schedule/CalendarItemDialogs');
    const calendarShared = await import('../src/pages/schedule/calendarMeetingSettings');
    expect(calendarEntry.validateStudioMeetingSettings).toBe(calendarShared.validateStudioMeetingSettings);
    expect(calendarEntry.buildStudioMeetingSettingsPayload).toBe(calendarShared.buildStudioMeetingSettingsPayload);

    const mailEntrySource = readFileSync(path.join(ROOT, 'server/src/modules/mail/mail.service.ts'), 'utf8');
    expect(mailEntrySource).toContain("export { computeRetryDelaySeconds } from './mailShared.js';");
    const mailMethodsSource = readFileSync(path.join(ROOT, 'server/src/modules/mail/mailDeliveryMethods.ts'), 'utf8');
    expect(mailMethodsSource).toMatch(/import \{[^}]*computeRetryDelaySeconds[^}]*\} from '\.\/mailShared\.js';/);
    expect(mailMethodsSource).not.toMatch(/function computeRetryDelaySeconds\b/);

    const miniappFiles = [
      'server/src/modules/miniapps/miniapps.service.ts',
      'server/src/modules/miniapps/miniAppsCatalogMethods.ts',
      'server/src/modules/miniapps/miniAppsPublishMethods.ts',
      'server/src/modules/miniapps/miniappsShared.ts',
    ];
    const errorClassDefinitions = miniappFiles.flatMap((file) =>
      [...readFileSync(path.join(ROOT, file), 'utf8').matchAll(/class GitHubMirrorPermanentError\b/g)].map(() => file));
    expect(errorClassDefinitions).toEqual(['server/src/modules/miniapps/miniappsShared.ts']);

    const hostFiles = [
      'electron/storage/localDb/types.ts',
      'electron/windows/windowManager/types.ts',
      'electron/auth/authService/types.ts',
      'electron/miniapp/containerManager/types.ts',
    ];
    for (const hostFile of hostFiles) {
      expect(readFileSync(path.join(ROOT, hostFile), 'utf8')).not.toContain('[key: string]');
    }
    expect(readFileSync(path.join(ROOT, 'electron/auth/authService.ts'), 'utf8'))
      .toContain('pendingExternalCancel: (() => void) | null = null;');
  });

  test('通用扩展描述符与能力策略模块不出现业务 appId 字面量', () => {
    // 通用运行时与能力路由必须通过 descriptor 属性判断，不得写死业务 appId。
    const genericFiles = [
      'src/shared/extension.ts',
      'server/src/modules/miniapps/extensionPolicy.ts',
      'electron/extensions/runtime.ts',
      'electron/miniapp/overlaySurface.ts',
      'electron/extensions/overlayRelease.ts',
      'src/services/overlayExtension.ts',
    ];
    for (const file of genericFiles) {
      const source = readFileSync(path.join(ROOT, file), 'utf8');
      expect(source).not.toMatch(/orbit-desktop-pet|orbit-floating-ball/);
    }
  });

  test('悬浮运行时、能力路由与主进程通用文件不出现业务 appId 字面量', () => {
    // 容器、扩展适配层与主进程通用编排不得直接写死业务 appId。
    const runtimeFiles = [
      ...sourceFiles(path.join('electron', 'miniapp')),
      ...sourceFiles(path.join('electron', 'extensions')),
      ...sourceFiles(path.join('electron', 'main')),
    ];
    for (const file of runtimeFiles) {
      const source = readFileSync(path.join(ROOT, file), 'utf8');
      expect(source).not.toMatch(/orbit-floating-ball|orbit-desktop-pet/);
    }
  });

  test('通用容器不直接包含桌宠协议与敏感能力分支', () => {
    const containerFiles = sourceFiles(path.join('electron', 'miniapp'));
    for (const file of containerFiles) {
      const source = readFileSync(path.join(ROOT, file), 'utf8');
      expect(source).not.toMatch(/orbit-pet|pet\.feed|events\.bot|isAllowedPetFrameNavigation|frame-src orbit-pet/);
    }
  });

  test('通用源码不出现业务 appId 字面量（示例扩展、测试与文档除外）', () => {
    // example-extensions、test/（含 legacy 快照）与 docs/ 不在本守卫扫描范围内；
    // electron/src 中的 legacy 兼容 shim 仅保留旧命名，不承载官方身份，也应保持无业务 appId。
    const genericDirs = ['src', 'electron', path.join('server', 'src')];
    const violations = genericDirs
      .flatMap((dir) => sourceFiles(dir))
      .filter((file) => /orbit-desktop-pet|orbit-floating-ball/.test(
        readFileSync(path.join(ROOT, file), 'utf8'),
      ));
    expect(violations).toEqual([]);
  });

  test('桌宠协议与桌宠专属能力字面量只允许出现在宿主能力适配层', () => {
    const petHostFile = path.join('electron', 'extensions', 'petHost.ts');
    const runtimeFiles = [
      ...sourceFiles(path.join('electron', 'miniapp')),
      ...sourceFiles(path.join('electron', 'extensions')),
      ...sourceFiles(path.join('electron', 'main')),
    ].filter((file) => file !== petHostFile);
    for (const file of runtimeFiles) {
      const source = readFileSync(path.join(ROOT, file), 'utf8');
      expect(source).not.toMatch(/orbit-pet|pet\.feed|events\.bot/);
    }
  });

  test('不存在 officialExtensions 文件或官方扩展符号常量', () => {
    const sourceDirs = ['src', 'electron', path.join('server', 'src')];
    const files = sourceDirs.flatMap((dir) => sourceFiles(dir));
    expect(files.filter((file) => /officialExtensions/i.test(file))).toEqual([]);
    const violations = files.filter((file) =>
      /officialExtensions|\bOFFICIAL_|\bisOfficialExtension\b/.test(
        readFileSync(path.join(ROOT, file), 'utf8'),
      ));
    expect(violations).toEqual([]);
  });

  test('扩展描述符 kind / trust / distribution 不再包含 official 或 system', () => {
    const targets = [
      {
        file: 'src/shared/extension.ts',
        kind: ['tool', 'game', 'extension'],
        trust: ['local', 'team', 'public'],
        distribution: ['local', 'workshop'],
      },
      {
        file: path.join('server', 'src', 'modules', 'miniapps', 'extensionPolicy.ts'),
        kind: ['tool', 'game', 'extension'],
        trust: ['local', 'team', 'public'],
        distribution: ['local', 'workshop'],
      },
    ];
    for (const target of targets) {
      expect(exportedUnionLiterals(target.file, 'ExtensionKind').sort()).toEqual([...target.kind].sort());
      expect(exportedUnionLiterals(target.file, 'ExtensionTrust').sort()).toEqual([...target.trust].sort());
      expect(exportedUnionLiterals(target.file, 'ExtensionDistribution').sort())
        .toEqual([...target.distribution].sort());
      const source = readFileSync(path.join(ROOT, target.file), 'utf8');
      expect(source).not.toMatch(/['"](official|system)['"]/);
    }
  });

  test('桌宠协议与能力字面量仅出现在宿主能力适配层及共享能力目录', () => {
    const allowed = new Set([
      path.join('electron', 'extensions', 'petHost.ts'),
      path.join('electron', 'pet', 'petProtocol.ts'),
      path.join('electron', 'pet', 'petPackManager.ts'),
      path.join('src', 'shared', 'extension.ts'),
      path.join('src', 'shared', 'miniapp.ts'),
    ]);
    const files = [...sourceFiles('src'), ...sourceFiles('electron')];
    const violations = files
      .filter((file) => !allowed.has(file))
      .filter((file) => /orbit-pet|pet\.feed|events\.bot/.test(
        readFileSync(path.join(ROOT, file), 'utf8'),
      ));
    expect(violations).toEqual([]);
  });

  test('package.json 与 CI 工作流不再引用 official-apps 旧命名', () => {
    const workflowDir = path.join('.github', 'workflows');
    const files = [
      'package.json',
      ...readdirSync(path.join(ROOT, workflowDir))
        .filter((name) => /\.ya?ml$/.test(name))
        .map((name) => path.join(workflowDir, name)),
    ];
    for (const file of files) {
      const source = readFileSync(path.join(ROOT, file), 'utf8');
      expect(source).not.toMatch(/official-apps|official_apps/);
    }
  });
});
