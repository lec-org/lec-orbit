import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as ts from 'typescript';

const ROOT = path.resolve(import.meta.dir, '..');

const SPLIT_FAMILIES: Array<{ name: string; files: string[] }> = [
  { name: 'App', files: ['src/app/App.tsx', 'src/app/AppAppPart1.tsx', 'src/app/AppAppPart2.tsx', 'src/app/appShared.tsx'] },
  { name: 'floating-ball', files: ['src/pages/floating-ball/index.tsx', 'src/pages/floating-ball/indexFloatingBallPagePart1.tsx', 'src/pages/floating-ball/indexFloatingBallPagePart2.tsx', 'src/pages/floating-ball/floatingBallShared.tsx'] },
  { name: 'hub', files: ['src/pages/hub/index.tsx', 'src/pages/hub/indexHubWorkspacePart1.tsx', 'src/pages/hub/indexHubWorkspacePart2.tsx', 'src/pages/hub/indexHubWorkspacePart3.tsx', 'src/pages/hub/indexHubWorkspacePart4.tsx', 'src/pages/hub/hubWorkspaceShared.tsx'] },
  { name: 'inbox', files: ['src/pages/inbox/index.tsx', 'src/pages/inbox/indexInboxContentPart1.tsx', 'src/pages/inbox/indexInboxContentPart2.tsx', 'src/pages/inbox/inboxShared.tsx'] },
  { name: 'punch-cards', files: ['src/pages/punch-cards/index.tsx', 'src/pages/punch-cards/indexPunchCardsPagePart1.tsx', 'src/pages/punch-cards/punchCardsShared.tsx'] },
  { name: 'punch-today', files: ['src/pages/punch-today/index.tsx', 'src/pages/punch-today/indexPunchTodayPagePart1.tsx', 'src/pages/punch-today/indexPunchTodayPagePart2.tsx', 'src/pages/punch-today/punchTodayShared.tsx'] },
  { name: 'schedule', files: ['src/pages/schedule/index.tsx', 'src/pages/schedule/indexSchedulePagePart1.tsx', 'src/pages/schedule/indexSchedulePagePart2.tsx', 'src/pages/schedule/indexSchedulePagePart3.tsx', 'src/pages/schedule/indexSchedulePagePart4.tsx', 'src/pages/schedule/schedulePageShared.tsx'] },
  { name: 'calendar-dialogs', files: ['src/pages/schedule/CalendarItemDialogs.tsx', 'src/pages/schedule/CalendarItemDialogsEventTaskEditorDialogPart1.tsx', 'src/pages/schedule/CalendarItemDialogsEventTaskEditorDialogPart2.tsx', 'src/pages/schedule/CalendarItemDialogsEventTaskEditorDialogPart3.tsx', 'src/pages/schedule/CalendarItemDialogsEventTaskEditorDialogPart4.tsx', 'src/pages/schedule/calendarCategoryDialog.tsx', 'src/pages/schedule/calendarDialogsShared.tsx'] },
  { name: 'miniapps service', files: ['server/src/modules/miniapps/miniapps.service.ts', 'server/src/modules/miniapps/miniAppsServiceMethods.ts', 'server/src/modules/miniapps/miniAppsServiceMethods2.ts', 'server/src/modules/miniapps/miniappsShared.ts'] },
  { name: 'punch cards service', files: ['server/src/modules/punch/punch-cards.service.ts', 'server/src/modules/punch/punchCardsMethods.ts', 'server/src/modules/punch/punchCardsMethods2.ts', 'server/src/modules/punch/punchCardsMethods3.ts', 'server/src/modules/punch/punchCardsShared.ts'] },
  { name: 'team ops', files: ['server/src/modules/punch/punch-team-ops.controller.ts', 'server/src/modules/punch/punchTeamOpsMethods.ts', 'server/src/modules/punch/punchTeamOpsMethods2.ts', 'server/src/modules/punch/punchTeamOpsMethods3.ts', 'server/src/modules/punch/punchTeamOpsShared.ts'] },
  { name: 'calendar occurrence', files: ['server/src/modules/calendar/calendar-occurrence.service.ts', 'server/src/modules/calendar/calendarOccurrenceMethods.ts', 'server/src/modules/calendar/calendarOccurrenceShared.ts'] },
  { name: 'mail service', files: ['server/src/modules/mail/mail.service.ts', 'server/src/modules/mail/mailMethods.ts', 'server/src/modules/mail/mailMethods2.ts', 'server/src/modules/mail/mailMethods3.ts', 'server/src/modules/mail/mailShared.ts'] },
  { name: 'engagement', files: ['server/src/modules/miniapps/miniapps-engagement.service.ts', 'server/src/modules/miniapps/miniAppsEngagementMethods.ts', 'server/src/modules/miniapps/miniappsEngagementShared.ts'] },
  { name: 'studio calendar', files: ['server/src/modules/calendar/studio-calendar.service.ts', 'server/src/modules/calendar/studioCalendarMethods.ts', 'server/src/modules/calendar/studioCalendarShared.ts'] },
  { name: 'titles service', files: ['server/src/modules/punch/punch-titles.service.ts', 'server/src/modules/punch/punchTitlesMethods.ts', 'server/src/modules/punch/punchTitlesShared.ts'] },
  { name: 'stats service', files: ['server/src/modules/punch/punch-stats-assessment.service.ts', 'server/src/modules/punch/punchStatsMethods.ts', 'server/src/modules/punch/punchStatsShared.ts'] },
  { name: 'localDocHost', files: ['electron/doc/localDocHost.ts', 'electron/doc/localDocHostMethods.ts', 'electron/doc/localDocHostShared.ts'] },
  { name: 'releaseUpdater', files: ['electron/updater/releaseUpdater.ts', 'electron/updater/releaseUpdaterMethods.ts', 'electron/updater/releaseUpdaterShared.ts'] },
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

describe('拆分结构防回归检查', () => {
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
    const mailMethodsSource = readFileSync(path.join(ROOT, 'server/src/modules/mail/mailMethods.ts'), 'utf8');
    expect(mailMethodsSource).toContain("import { computeRetryDelaySeconds } from './mailShared.js';");
    expect(mailMethodsSource).not.toMatch(/function computeRetryDelaySeconds\b/);

    const miniappFiles = [
      'server/src/modules/miniapps/miniapps.service.ts',
      'server/src/modules/miniapps/miniAppsServiceMethods.ts',
      'server/src/modules/miniapps/miniAppsServiceMethods2.ts',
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
});
