#!/usr/bin/env node
/**
 * 覆盖率门禁（棘轮模式）：
 *   node scripts/check-coverage.mjs            # 校验
 *   node scripts/check-coverage.mjs --update   # 更新基线（仅允许在合法变更后手动执行）
 *
 * 基线文件：scripts/coverage-baseline.json
 * 规则：
 * - 目标文件的行覆盖率 / 函数覆盖率不得低于基线；
 * - 未覆盖行集合不得新增（只允许持平或减少）；
 * - 新增目标文件必须先显式加入基线。
 *
 * 在 lec-orbit 根目录或 server 目录运行均可。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const cwd = process.cwd();
const serverDir = path.basename(cwd) === 'server' ? cwd : path.join(cwd, 'server');
const orbitRoot = path.resolve(serverDir, '..');
const baselinePath = path.join(orbitRoot, 'scripts', 'coverage-baseline.json');
const update = process.argv.includes('--update');

// 最后一批拆分的 91 个 TS/TSX 文件中，90 个已纳入覆盖率目标；
// src/pages/schedule/scheduleRightRailTypes.ts 仅为纯类型声明，不产生可执行覆盖率。
const targetFiles = [
  'src/modules/punch/punch-card-engine.ts',
  'src/modules/punch/cards/applyAction.ts',
  'src/modules/punch/cards/catalog.ts',
  'src/modules/punch/cards/constants.ts',
  'src/modules/punch/cards/conversion.ts',
  'src/modules/punch/cards/draw.ts',
  'src/modules/punch/cards/helpers.ts',
  'src/modules/punch/cards/random.ts',
  'src/modules/punch/cards/state.ts',
  'src/modules/punch/punch-title-engine.ts',
  'src/modules/punch/titles/display.ts',
  'src/modules/punch/titles/evaluate.ts',
  'src/modules/punch/titles/metrics.ts',
  'src/modules/punch/titles/progress.ts',
  'src/modules/punch/titles/receipts.ts',
  'src/modules/punch/titles/schedule.ts',
  'src/modules/punch/titles/streak.ts',
  'src/modules/punch/titles/time.ts',
  'electron/storage/localDb.ts',
  'electron/storage/localDb/cache.ts',
  'electron/storage/localDb/calendar.ts',
  'electron/storage/localDb/calendarSubscriptions.ts',
  'electron/storage/localDb/capsule.ts',
  'electron/storage/localDb/courses.ts',
  'electron/storage/localDb/miniapps.ts',
  'electron/storage/localDb/schedules.ts',
  'electron/storage/localDb/schema.ts',
  'electron/storage/localDb/timetables.ts',
  'electron/storage/localDb/types.ts',
  'electron/windows/windowManager.ts',
  'electron/windows/windowManager/docActions.ts',
  'electron/windows/windowManager/docAuth.ts',
  'electron/windows/windowManager/docLifecycle.ts',
  'electron/windows/windowManager/docState.ts',
  'electron/windows/windowManager/mainWindow.ts',
  'electron/auth/authService.ts',
  'electron/auth/authService/account.ts',
  'electron/auth/authService/session.ts',
  'electron/auth/authService/signInBrowser.ts',
  'electron/auth/authService/signInExperience.ts',
  'electron/auth/authService/studio.ts',
  'electron/auth/authService/tokens.ts',
  'electron/auth/authService/types.ts',
  'electron/miniapp/containerManager.ts',
  'electron/miniapp/containerManager/launch.ts',
  'electron/miniapp/containerManager/lifecycle.ts',
  'electron/miniapp/containerManager/mount.ts',
  'electron/miniapp/containerManager/runtime.ts',
  'electron/miniapp/containerManager/types.ts',
  'electron/miniapp/containerManager/sdk/cloudRealtime.ts',
  'electron/miniapp/containerManager/sdk/core.ts',
  'electron/miniapp/containerManager/sdk/economy.ts',
  'electron/miniapp/containerManager/sdk/index.ts',
  'electron/miniapp/containerManager/sdk/multiplayer.ts',
  'electron/main.ts',
  'electron/main/authIpc.ts',
  'electron/main/blogIpc.ts',
  'electron/main/certificate.ts',
  'electron/main/docIpc.ts',
  'electron/main/hubIpc.ts',
  'electron/main/ipc.ts',
  'electron/main/lifecycle.ts',
  'electron/main/quickPunch.ts',
  'electron/main/scheduleIpc.ts',
  'electron/main/startup.ts',
  'electron/main/state.ts',
  'electron/main/systemIpc.ts',
  'electron/legacyHealth.ts',
  'electron/legacyPet.ts',
  'src/stores/useOrbitStore.ts',
  'src/stores/useOrbitStore/auth.ts',
  'src/stores/useOrbitStore/blog.ts',
  'src/stores/useOrbitStore/hub.ts',
  'src/stores/useOrbitStore/nav.ts',
  'src/stores/useOrbitStore/punch.ts',
  'src/stores/useOrbitStore/realtime.ts',
  'src/stores/useOrbitStore/runtime.ts',
  'src/stores/useOrbitStore/sessionNav.ts',
  'src/stores/useOrbitStore/startup.ts',
  'src/stores/useOrbitStore/store.ts',
  'src/stores/useOrbitStore/sync.ts',
  'src/stores/useOrbitStore/titles.ts',
  'src/stores/useOrbitStore/ui.ts',
  'src/pages/settings/index.tsx',
  'src/pages/settings/SettingsHeader.tsx',
  'src/pages/settings/AccountSettingsPanel.tsx',
  'src/pages/settings/AppearanceSettingsPanel.tsx',
  'src/pages/settings/RemindersSettingsPanel.tsx',
  'src/pages/settings/StorageSettingsPanel.tsx',
  'src/pages/settings/AccountDialogs.tsx',
  'src/pages/settings/OfficialOverlayControl.tsx',
  'src/shared/homeWidgets.ts',
  'src/shared/homeWidgets/catalog.ts',
  'src/shared/homeWidgets/constants.ts',
  'src/shared/homeWidgets/edit.ts',
  'src/shared/homeWidgets/geometry.ts',
  'src/shared/homeWidgets/layout.ts',
  'src/shared/homeWidgets/presets.ts',
  'src/pages/punch-growth/index.tsx',
  'src/pages/punch-growth/GrowthDrawerPanel.tsx',
  'src/pages/punch-growth/GrowthTitleCollection.tsx',
  'src/pages/punch-studio/index.tsx',
  'src/pages/punch-studio/MemberSocialStrip.tsx',
  'src/pages/punch-studio/PunchStudioMemberCard.tsx',
  'src/pages/punch-studio/StudioRankingList.tsx',
  'src/shared/punch.ts',
  'src/shared/punch/constants.ts',
  'src/shared/punch/titleTypes.ts',
  'src/shared/punch/timeFunctions.ts',
  'src/shared/punch/adminFormatting.ts',
  'src/shared/schedule.ts',
  'src/shared/schedule/schemas.ts',
  'src/shared/schedule/dateTime.ts',
  'src/shared/schedule/weeks.ts',
  'src/shared/schedule/swpuParser.ts',
  'src/shared/schedule/ical.ts',
  'src/shared/schedule/share.ts',
  'src/shared/schedule/reminders.ts',
  'src/shared/mailTemplates.ts',
  'src/shared/mailTemplates/links.ts',
  'src/shared/mailTemplates/banner.ts',
  'src/shared/mailTemplates/systemTemplates.ts',
  'src/shared/mailTemplates/render.ts',
  'src/shared/mailTemplates/variables.ts',
  'src/shared/mailTemplates/localStore.ts',
  'src/modules/calendar/calendar-occurrence.service.ts',
  'src/modules/calendar/calendarOccurrenceApply.ts',
  'src/modules/calendar/studio-calendar.service.ts',
  'src/modules/calendar/studioCalendarUpdate.ts',
  'src/modules/economy/economy-gateway.service.ts',
  'src/modules/economy/economy-ledger.service.ts',
  'src/modules/economy/economyGatewayWagerMethods.ts',
  'src/modules/economy/economyGatewayCoinMethods.ts',
  'src/modules/economy/economyLedgerEscrowMethods.ts',
  'src/modules/mail/mail-templates.ts',
  'src/modules/mail/mail.service.ts',
  'src/modules/mail/mailQueueMethods.ts',
  'src/modules/mail/mailDeliveryMethods.ts',
  'src/modules/mail/mailTemplateMethods.ts',
  'src/modules/mail/mailQueryMethods.ts',
  'src/modules/mail/mailTemplatesCore.ts',
  'src/modules/mail/mailTemplatesRender.ts',
  'src/modules/miniapps/miniAppsStatsMethods.ts',
  'src/modules/miniapps/miniAppsRoomInviteMethods.ts',
  'src/modules/miniapps/miniAppsPresenceMethods.ts',
  'src/modules/miniapps/miniAppsCatalogMethods.ts',
  'src/modules/miniapps/miniAppsPublishMethods.ts',
  'src/modules/miniapps/miniapps-engagement.service.ts',
  'src/modules/miniapps/miniapps.service.ts',
  'src/modules/punch/punch-cards.service.ts',
  'src/modules/punch/punch-stats-assessment.service.ts',
  'src/modules/punch/punch-team-ops.controller.ts',
  'src/modules/punch/punch-titles.service.ts',
  'src/modules/punch/punchCardsGameState.ts',
  'src/modules/punch/punchCardsActionMethods.ts',
  'src/modules/punch/punchCardsEntertainmentMethods.ts',
  'src/modules/punch/punchStatsRankingMethods.ts',
  'src/modules/punch/punchTeamOpsReportMethods.ts',
  'src/modules/punch/punchTeamOpsLedgerMethods.ts',
  'src/modules/punch/punchTeamOpsNotificationMethods.ts',
  'src/modules/punch/punchTitlesCardData.ts',
  'src/components/MemberProfileDialog.tsx',
  'src/components/memberProfileHelpers.tsx',
  'src/services/orbitServerApi.ts',
  'src/services/orbitServerApiTypes.ts',
  'src/services/orbitServerRealtime.ts',
  'src/services/punchApi.ts',
  'src/services/punchApiHelpers.ts',
  'electron/doc/localDocHost.ts',
  'electron/doc/localDocHostHandlers.ts',
  'electron/updater/releaseUpdater.ts',
  'electron/updater/releaseUpdaterOperations.ts',
  'src/app/App.tsx',
  'src/app/hooks/useAppLifecycle.tsx',
  'src/app/hooks/useAppShellChrome.tsx',
  'src/pages/captain-admin/MailComposeView.tsx',
  'src/pages/captain-admin/MailFormattingToolbar.tsx',
  'src/pages/captain-admin/MailRichEditor.tsx',
  'src/pages/captain-admin/MailRichEditorHelpers.tsx',
  'src/pages/captain-admin/MailSubjectChipEditor.tsx',
  'src/pages/captain-admin/MailVariableField.tsx',
  'src/pages/hub/index.tsx',
  'src/pages/hub/hooks/useHubWorkspaceState.tsx',
  'src/pages/hub/hooks/useHubUploadActions.tsx',
  'src/pages/hub/hooks/useHubWorkspacePanels.tsx',
  'src/pages/hub/hooks/useHubWorkspaceView.tsx',
  'src/pages/inbox/inboxChannels.tsx',
  'src/pages/inbox/index.tsx',
  'src/pages/inbox/hooks/useInboxActions.tsx',
  'src/pages/inbox/hooks/useInboxView.tsx',
  'src/pages/punch-cards/index.tsx',
  'src/pages/punch-cards/hooks/usePunchCardsController.tsx',
  'src/pages/punch-today/GlyphEmber.tsx',
  'src/pages/punch-today/HomeWidgetCards.tsx',
  'src/pages/punch-today/glyphEmberController.ts',
  'src/pages/punch-today/glyphEmberMath.ts',
  'src/pages/punch-today/index.tsx',
  'src/pages/punch-today/hooks/usePunchTodayState.tsx',
  'src/pages/punch-today/hooks/usePunchTodayLayout.tsx',
  'src/pages/punch-today/widgets/DutyRosterWidget.tsx',
  'src/pages/punch-today/widgets/FocusReminderWidget.tsx',
  'src/pages/schedule/CalendarItemDialogs.tsx',
  'src/pages/schedule/dialogs/event-task-editor/useEventTaskEditorForm.tsx',
  'src/pages/schedule/dialogs/event-task-editor/useEventTaskEditorSubmit.tsx',
  'src/pages/schedule/dialogs/event-task-editor/EventTaskEditorForm.tsx',
  'src/pages/schedule/dialogs/event-task-editor/EventTaskEditorFooter.tsx',
  'src/pages/schedule/ScheduleManageDialogs.tsx',
  'src/pages/schedule/ScheduleRightRail.tsx',
  'src/pages/schedule/calendarCategoryDialog.tsx',
  'src/pages/schedule/index.tsx',
  'src/pages/schedule/hooks/useSchedulePageState.tsx',
  'src/pages/schedule/hooks/useSchedulePageActions.tsx',
  'src/pages/schedule/hooks/useSchedulePageEventPopover.tsx',
  'src/pages/schedule/hooks/useSchedulePageView.tsx',
  'src/pages/schedule/manageDialogs/CourseListDialog.tsx',
  'src/pages/schedule/manageDialogs/TimetableEditorDialog.tsx',
];

function normalizeCoveragePath(file, cwd) {
  const absolute = path.isAbsolute(file);
  const relative = absolute ? path.relative(cwd, file) : file;
  return relative.replace(/\\/g, '/').replace(/^\.\//, '');
}

function parseCoverageTable(stdout, cwd) {
  const result = new Map();
  for (const line of stdout.split('\n')) {
    const match = line.match(
      /^\s*(\S+\.(?:ts|tsx|js|mjs|cjs))\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*(.*?)\s*$/,
    );
    if (!match) continue;
    const [, rawFile, functions, lines, uncoveredText] = match;
    const file = normalizeCoveragePath(rawFile, cwd);
    const uncoveredLines = [];
    for (const part of uncoveredText.split(',')) {
      const piece = part.trim();
      if (!piece) continue;
      const range = piece.match(/^(\d+)-(\d+)$/);
      if (range) {
        const start = Number(range[1]);
        const end = Number(range[2]);
        for (let n = start; n <= end; n += 1) uncoveredLines.push(n);
      } else if (/^\d+$/.test(piece)) {
        uncoveredLines.push(Number(piece));
      }
    }
    result.set(file, {
      functions: Number(functions),
      lines: Number(lines),
      uncoveredLines: uncoveredLines.sort((a, b) => a - b),
    });
  }
  return result;
}

function runCoverageCommand(cwd, args) {
  const proc = spawnSync('bun', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    maxBuffer: 50 * 1024 * 1024,
  });
  if (proc.status !== 0) {
    process.stderr.write(proc.stdout ?? '');
    process.stderr.write(proc.stderr ?? '');
    throw new Error(`bun ${args.join(' ')} 失败，退出码 ${proc.status}`);
  }
  // bun test 在非 TTY 下把覆盖率表输出到 stderr，这里合并解析。
  return parseCoverageTable(`${proc.stdout ?? ''}\n${proc.stderr ?? ''}`, cwd);
}

function resolveSourceFileForCoverage(relPath) {
  const candidates = [path.join(orbitRoot, relPath), path.join(serverDir, relPath)];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function lineHashesFor(relPath, uncoveredLines) {
  const sourcePath = resolveSourceFileForCoverage(relPath);
  if (!sourcePath) return [];
  const lines = readFileSync(sourcePath, 'utf8').split(/\r?\n/);
  return uncoveredLines.map((lineNumber) => {
    const text = (lines[lineNumber - 1] ?? '').trim();
    return createHash('sha1').update(text).digest('hex');
  });
}

function addLineHashes(entry, relPath) {
  return {
    ...entry,
    uncoveredLineHashes: lineHashesFor(relPath, entry.uncoveredLines ?? []),
  };
}

const coverageGroups = [
  { cwd: serverDir, args: ['test', 'specs/', '--coverage'] },
  { cwd: orbitRoot, args: ['test', '--isolate', 'test/', '--coverage'] },
];

const actualAll = new Map();
for (const group of coverageGroups) {
  for (const [file, entry] of runCoverageCommand(group.cwd, group.args)) actualAll.set(file, entry);
}
const actual = {};
for (const file of targetFiles) {
  const entry = actualAll.get(file);
  if (!entry) {
    console.error(`❌ 未在覆盖率报告里找到目标文件：${file}`);
    process.exit(1);
  }
  actual[file] = entry;
}

if (update) {
  const existingBaseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : {};
  const updatedFiles = Object.fromEntries(
    targetFiles.map((file) => [file, addLineHashes(actual[file], file)]),
  );
  const platforms = { ...(existingBaseline.platforms ?? {}) };
  if (process.platform !== 'darwin') {
    platforms[process.platform] = updatedFiles;
  }
  const baseline = {
    note: '由 node scripts/check-coverage.mjs --update 生成；目标文件覆盖率只降不升，未覆盖行集合不得新增（棘轮门禁）；platforms 保存不同平台函数覆盖率差异。',
    command: 'bun test specs/ --coverage && bun test --isolate test/ --coverage',
    files: updatedFiles,
    ...(Object.keys(platforms).length > 0 ? { platforms } : {}),
  };
  writeFileSync(baselinePath, JSON.stringify(baseline, null, 2) + '\n', 'utf8');
  console.log(`✅ 已更新覆盖率基线：${path.relative(orbitRoot, baselinePath)}`);
  for (const file of targetFiles) {
    const entry = actual[file];
    console.log(`   ${file}: lines ${entry.lines}% / funcs ${entry.functions}% / uncovered ${entry.uncoveredLines.length} 行`);
  }
  process.exit(0);
}

if (!existsSync(baselinePath)) {
  console.error('❌ 缺少覆盖率基线文件，请先执行 node scripts/check-coverage.mjs --update');
  process.exit(1);
}

const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
const platformBaseline = baseline.platforms?.[process.platform] ?? {};
let failed = false;
for (const file of targetFiles) {
  const base = platformBaseline[file] ?? baseline.files?.[file];
  if (!base) {
    console.error(`❌ 基线中缺少 ${file}，请执行 --update`);
    failed = true;
    continue;
  }
  const cur = actual[file];
  let fileFailed = false;
  if (cur.lines + 0.001 < base.lines) {
    console.error(`❌ ${file} 行覆盖率下降：${base.lines}% → ${cur.lines}%`);
    fileFailed = true;
  }
  if (cur.functions + 0.001 < base.functions) {
    console.error(`❌ ${file} 函数覆盖率下降：${base.functions}% → ${cur.functions}%`);
    fileFailed = true;
  }
  let newUncovered = [];
  if (Array.isArray(base.uncoveredLineHashes)) {
    const allowedCounts = new Map();
    for (const hash of base.uncoveredLineHashes) {
      allowedCounts.set(hash, (allowedCounts.get(hash) ?? 0) + 1);
    }
    const currentHashes = lineHashesFor(file, cur.uncoveredLines);
    const seenCounts = new Map();
    for (let index = 0; index < currentHashes.length; index += 1) {
      const hash = currentHashes[index];
      const count = (seenCounts.get(hash) ?? 0) + 1;
      seenCounts.set(hash, count);
      if (count > (allowedCounts.get(hash) ?? 0)) {
        newUncovered.push(cur.uncoveredLines[index]);
      }
    }
  } else {
    const allowed = new Set(base.uncoveredLines ?? []);
    newUncovered = cur.uncoveredLines.filter((line) => !allowed.has(line));
  }
  if (newUncovered.length > 0) {
    console.error(`❌ ${file} 出现新的未覆盖行：${newUncovered.join(', ')}`);
    fileFailed = true;
  }
  if (fileFailed) {
    failed = true;
  } else {
    console.log(
      `✅ ${file}: lines ${cur.lines}% (baseline ${base.lines}%) / funcs ${cur.functions}% (baseline ${base.functions}%)`,
    );
  }
}

if (failed) {
  console.error('\n覆盖率门禁未通过。请补充测试；如确实是有意调整，再执行 node scripts/check-coverage.mjs --update。');
  process.exit(1);
}
console.log('✅ 覆盖率门禁通过');
