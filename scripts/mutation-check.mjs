#!/usr/bin/env node
/**
 * 轻量变异测试（Mutation Check）：
 * 对核心纯函数引擎注入定向小变异，验证差分测试能否抓住。
 * 任何变异存活（测试仍通过）都以非零退出码失败，防止测试套件变宽松。
 *
 * 用法：node scripts/mutation-check.mjs [--verbose]
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const cwd = process.cwd();
const serverDir = path.basename(cwd) === 'server' ? cwd : path.join(cwd, 'server');
const orbitRoot = path.resolve(serverDir, '..');
const verbose = process.argv.includes('--verbose');
const validateOnly = process.argv.includes('--validate');

const CARD_CONST = 'src/modules/punch/cards/constants.ts';
const CARD_HELPERS = 'src/modules/punch/cards/helpers.ts';
const CARD_CATALOG = 'src/modules/punch/cards/catalog.ts';
const CARD_DRAW = 'src/modules/punch/cards/random.ts';
const TITLE_TIME = 'src/modules/punch/titles/time.ts';
const TITLE_RECEIPTS = 'src/modules/punch/titles/receipts.ts';
const TITLE_STREAK = 'src/modules/punch/titles/streak.ts';
const LOCAL_DB_SCHEDULES = 'electron/storage/localDb/schedules.ts';
const LOCAL_DB_CACHE = 'electron/storage/localDb/cache.ts';
const LOCAL_DB_MINIAPPS = 'electron/storage/localDb/miniapps.ts';
const LOCAL_DB_CALENDAR = 'electron/storage/localDb/calendar.ts';
const WM_MAIN = 'electron/windows/windowManager/mainWindow.ts';
const WM_DOC_STATE = 'electron/windows/windowManager/docState.ts';
const WM_DOC_AUTH = 'electron/windows/windowManager/docAuth.ts';
const WM_PET = 'electron/windows/windowManager/pet.ts';
const WM_FLOAT_STATE = 'electron/windows/windowManager/floatingState.ts';
const WM_FLOAT_WINDOW = 'electron/windows/windowManager/floatingWindow.ts';
const AUTH_TYPES = 'electron/auth/authService/types.ts';
const AUTH_TOKENS = 'electron/auth/authService/tokens.ts';
const AUTH_SESSION = 'electron/auth/authService/session.ts';
const AUTH_ACCOUNT = 'electron/auth/authService/account.ts';
const AUTH_STUDIO = 'electron/auth/authService/studio.ts';
const CM_TYPES = 'electron/miniapp/containerManager/types.ts';
const CM_RUNTIME = 'electron/miniapp/containerManager/runtime.ts';
const CM_MOUNT = 'electron/miniapp/containerManager/mount.ts';
const CM_CORE = 'electron/miniapp/containerManager/sdk/core.ts';
const CM_MULTI = 'electron/miniapp/containerManager/sdk/multiplayer.ts';
const MAIN_STATE = 'electron/main/state.ts';
const MAIN_QUICK_PUNCH = 'electron/main/quickPunch.ts';
const MAIN_DOC_IPC = 'electron/main/docIpc.ts';
const MAIN_SYSTEM_IPC = 'electron/main/systemIpc.ts';
const ORBIT_STORE_RUNTIME = 'src/stores/useOrbitStore/runtime.ts';
const ORBIT_STORE_SESSION_NAV = 'src/stores/useOrbitStore/sessionNav.ts';
const ORBIT_STORE_STARTUP = 'src/stores/useOrbitStore/startup.ts';
const ORBIT_STORE_NAV = 'src/stores/useOrbitStore/nav.ts';
const ORBIT_STORE_AUTH = 'src/stores/useOrbitStore/auth.ts';
const ORBIT_STORE_BLOG = 'src/stores/useOrbitStore/blog.ts';
const ORBIT_STORE_HUB = 'src/stores/useOrbitStore/hub.ts';
const ORBIT_STORE_UI = 'src/stores/useOrbitStore/ui.ts';
const ORBIT_STORE_PUNCH = 'src/stores/useOrbitStore/punch.ts';
const ORBIT_STORE_SYNC = 'src/stores/useOrbitStore/sync.ts';
const ORBIT_STORE_REALTIME = 'src/stores/useOrbitStore/realtime.ts';
const ORBIT_STORE_TITLES = 'src/stores/useOrbitStore/titles.ts';
const SETTINGS_INDEX = 'src/pages/settings/index.tsx';
const SETTINGS_HEADER = 'src/pages/settings/SettingsHeader.tsx';
const SETTINGS_ACCOUNT = 'src/pages/settings/AccountSettingsPanel.tsx';
const SETTINGS_APPEARANCE = 'src/pages/settings/AppearanceSettingsPanel.tsx';
const SETTINGS_REMINDERS = 'src/pages/settings/RemindersSettingsPanel.tsx';
const SETTINGS_STORAGE = 'src/pages/settings/StorageSettingsPanel.tsx';
const SETTINGS_DIALOGS = 'src/pages/settings/AccountDialogs.tsx';
const HOME_CONSTANTS = 'src/shared/homeWidgets/constants.ts';
const HOME_CATALOG = 'src/shared/homeWidgets/catalog.ts';
const HOME_PRESETS = 'src/shared/homeWidgets/presets.ts';
const HOME_GEOMETRY = 'src/shared/homeWidgets/geometry.ts';
const HOME_LAYOUT = 'src/shared/homeWidgets/layout.ts';
const HOME_EDIT = 'src/shared/homeWidgets/edit.ts';
const GROWTH_INDEX = 'src/pages/punch-growth/index.tsx';
const GROWTH_DRAWER = 'src/pages/punch-growth/GrowthDrawerParts.tsx';
const GROWTH_TITLES = 'src/pages/punch-growth/GrowthTitleCollection.tsx';
const STUDIO_INDEX = 'src/pages/punch-studio/index.tsx';
const STUDIO_STRIP = 'src/pages/punch-studio/MemberSocialStrip.tsx';
const STUDIO_CARD = 'src/pages/punch-studio/PunchStudioMemberCard.tsx';
const STUDIO_RANKING = 'src/pages/punch-studio/StudioRankingList.tsx';
const PUNCH_CONSTANTS = 'src/shared/punch/constants.ts';
const PUNCH_TITLES = 'src/shared/punch/titleTypes.ts';
const PUNCH_TIME = 'src/shared/punch/timeFunctions.ts';
const PUNCH_FORMAT = 'src/shared/punch/adminFormatting.ts';
const SCHED_SCHEMAS = 'src/shared/schedule/schemas.ts';
const SCHED_DATETIME = 'src/shared/schedule/dateTime.ts';
const SCHED_WEEKS = 'src/shared/schedule/weeks.ts';
const SCHED_SWPU = 'src/shared/schedule/swpuParser.ts';
const SCHED_ICAL = 'src/shared/schedule/ical.ts';
const SCHED_SHARE = 'src/shared/schedule/share.ts';
const SCHED_REMIND = 'src/shared/schedule/reminders.ts';
const MAIL_LINKS = 'src/shared/mailTemplates/links.ts';
const MAIL_BANNER = 'src/shared/mailTemplates/banner.ts';
const MAIL_SYSTEM = 'src/shared/mailTemplates/systemTemplates.ts';
const MAIL_RENDER = 'src/shared/mailTemplates/render.ts';
const MAIL_VARS = 'src/shared/mailTemplates/variables.ts';
const SERVER_MINIAPPS_METHODS = 'src/modules/miniapps/miniAppsServiceMethods.ts';
const SERVER_MAIL_SHARED = 'src/modules/mail/mailShared.ts';
const CALENDAR_MEETING_SETTINGS = 'src/pages/schedule/calendarMeetingSettings.ts';
const WINDOW_MANAGER = 'electron/windows/windowManager.ts';

const mutations = [
  // punch-card-engine
  { file: CARD_CONST, label: 'CARD_PITY_LIMITS.ssr 70→71', find: 'export const CARD_PITY_LIMITS = { sr: 30, ssr: 70 } as const;', replace: 'export const CARD_PITY_LIMITS = { sr: 30, ssr: 71 } as const;' },
  { file: CARD_CONST, label: 'WEEKLY_FREE_DRAWS 2→3', find: 'export const WEEKLY_FREE_DRAWS = 2;', replace: 'export const WEEKLY_FREE_DRAWS = 3;' },
  { file: CARD_CONST, label: 'COIN_COST_PER_DRAW 60→61', find: 'export const COIN_COST_PER_DRAW = 60;', replace: 'export const COIN_COST_PER_DRAW = 61;' },
  { file: CARD_CONST, label: 'WEEKLY_MAX_PAID_DRAWS 20→21', find: 'export const WEEKLY_MAX_PAID_DRAWS = 20;', replace: 'export const WEEKLY_MAX_PAID_DRAWS = 21;' },
  { file: CARD_CONST, label: 'CARD_SSR_SOFT_PITY_START 40→41', find: 'export const CARD_SSR_SOFT_PITY_START = 40;', replace: 'export const CARD_SSR_SOFT_PITY_START = 41;' },
  { file: CARD_CONST, label: 'BATCH_FUSE_MAX_GROUPS 10→9', find: 'export const BATCH_FUSE_MAX_GROUPS = 10;', replace: 'export const BATCH_FUSE_MAX_GROUPS = 9;' },
  { file: CARD_HELPERS, label: 'resolveConversionBoostTier 返回常量 0', find: 'if (input.boostTier !== undefined) return input.boostTier;', replace: 'if (input.boostTier !== undefined) return 0;' },
  { file: CARD_HELPERS, label: 'toPublicCardId 边界 >=0→>0', find: "return idx >= 0 ? `card-${String(idx + 1).padStart(2, '0')}` : internalId;", replace: "return idx > 0 ? `card-${String(idx + 1).padStart(2, '0')}` : internalId;" },
  { file: CARD_HELPERS, label: 'getCardTargetMode r-add 匹配失效', find: "if (id === 'r-add') return 'self-or-other';", replace: "if (id === 'r-add-x') return 'self-or-other';" },
  { file: CARD_CATALOG, label: 'isCardCopyable 取反', find: 'return !NON_COPYABLE_CARDS.has(internalCardId);', replace: 'return NON_COPYABLE_CARDS.has(internalCardId);' },
  { file: CARD_HELPERS, label: 'getWeeklyPaidDrawLimitBreakdown 少算 cardBonus', find: 'totalLimit: WEEKLY_MAX_PAID_DRAWS + overtimeBonus + cardBonus,', replace: 'totalLimit: WEEKLY_MAX_PAID_DRAWS + overtimeBonus - cardBonus,' },
  { file: CARD_HELPERS, label: 'resolveInternalCardId 编号位数 padStart 2→3', find: "`card-${String(idx + 1).padStart(2, '0')}` === trimmed", replace: "`card-${String(idx + 1).padStart(3, '0')}` === trimmed" },
  { file: CARD_HELPERS, label: 'getEffectiveCardDrawWeights 软保底阈值边界 <→<=', find: 'if (safePity < CARD_SSR_SOFT_PITY_START) {', replace: 'if (safePity <= CARD_SSR_SOFT_PITY_START) {' },
  // punch-title-engine
  { file: TITLE_TIME, label: 'MAX_VALID_SESSION_SECONDS 18000→19000', find: 'const MAX_VALID_SESSION_SECONDS = 18_000;', replace: 'const MAX_VALID_SESSION_SECONDS = 19_000;' },
  { file: TITLE_TIME, label: 'SHANGHAI_OFFSET_MS 8h→9h', find: 'const SHANGHAI_OFFSET_MS = 8 * 3_600_000;', replace: 'const SHANGHAI_OFFSET_MS = 9 * 3_600_000;' },
  { file: TITLE_TIME, label: 'addShanghaiDays 结果偏移 +1 天', find: 'const next = new Date(Date.UTC(y, m - 1, d + delta));', replace: 'const next = new Date(Date.UTC(y, m - 1, d + delta + 1));' },
  { file: TITLE_TIME, label: 'getTitleLookbackStartDate 往回多减 1 天', find: 'return new Date(shanghaiDayStartMs(addShanghaiDays(prevMonthFirstKey, -1)));', replace: 'return new Date(shanghaiDayStartMs(addShanghaiDays(prevMonthFirstKey, -2)));' },
  { file: TITLE_TIME, label: 'shanghaiWeekKeyOfMs 周一计算偏移 1 天', find: 'const mondayUtcMs = Date.UTC(p.year, p.month - 1, p.day - (p.weekday - 1));', replace: 'const mondayUtcMs = Date.UTC(p.year, p.month - 1, p.day - p.weekday);' },
  { file: TITLE_RECEIPTS, label: 'extractGambleEventFromReceipt 幸运匹配失效', find: "if (judgement.detail.includes('幸运')) won = true;", replace: "if (judgement.detail.includes('幸运X')) won = true;" },
  { file: TITLE_RECEIPTS, label: 'extractCardInteractionsFromReceipt 五谷丰登匹配失效', find: "if (cardName === '五谷丰登' && effect.outcome === 'applied') {", replace: "if (cardName === '五谷丰登X' && effect.outcome === 'applied') {" },
  { file: TITLE_RECEIPTS, label: 'extractAngelDevilEventFromReceipt card-12 别名失效', find: "const isAngel = id === 'sr-angel' || id === 'card-12' || name === '天使卡';", replace: "const isAngel = id === 'sr-angel' || id === 'card-99' || name === '天使卡';" },
  { file: TITLE_RECEIPTS, label: 'hasSsrPityInReceipt 判断条件放宽', find: "return result.action === 'draw' && result.ssrPity === true;", replace: "return result.action === 'draw' || result.ssrPity === true;" },
  { file: TITLE_STREAK, label: 'extractNonOverlappingStreakKeys 轮次条件 === → >', find: 'if (runLen === minLen) {', replace: 'if (runLen > minLen) {' },
  // electron/storage/localDb.ts
  { runner: 'root', testFile: 'test/differential/localDb.diff.test.ts', file: LOCAL_DB_SCHEDULES, label: 'createSchedule setActive 默认值 true→false', find: 'const setActive = input.setActive ?? true;', replace: 'const setActive = input.setActive ?? false;' },
  { runner: 'root', testFile: 'test/differential/localDb.diff.test.ts', file: LOCAL_DB_CACHE, label: 'clearScope 误删 doc_recents 而非 kv_cache', find: "this.db!.prepare('DELETE FROM kv_cache WHERE scope = ?').run(scope);", replace: "this.db!.prepare('DELETE FROM doc_recents WHERE scope = ?').run(scope);" },
  { runner: 'root', testFile: 'test/differential/localDb.diff.test.ts', file: LOCAL_DB_MINIAPPS, label: 'getAppPref 空记录返回 pinned', find: 'if (!row) return { appId };', replace: 'if (!row) return { appId, pinned: true };' },
  { runner: 'root', testFile: 'test/differential/localDb.diff.test.ts', file: LOCAL_DB_CACHE, label: 'listDocRecents 丢弃 query 过滤', find: 'return recentDocPages(this.docVisits(scope), getOrbitEndpoints().docWebUrl, query, limit);', replace: 'return recentDocPages(this.docVisits(scope), getOrbitEndpoints().docWebUrl, undefined, limit);' },
  { runner: 'root', testFile: 'test/differential/localDb.diff.test.ts', file: LOCAL_DB_CALENDAR, label: 'upsertCalendarTask 未完成时写入 completedAt', find: 'completedAt: completed ? (existing?.completedAt ?? now) : null,', replace: 'completedAt: completed ? (existing?.completedAt ?? now) : now,' },
  { runner: 'root', testFile: 'test/differential/localDb.diff.test.ts', file: LOCAL_DB_SCHEDULES, label: 'createSchedule id 截断长度 12→10', find: 'const id = `sched_${crypto.randomUUID().slice(0, 12)}`;', replace: 'const id = `sched_${crypto.randomUUID().slice(0, 10)}`;' },
  { runner: 'root', testFile: 'test/differential/windowManager.diff.test.ts', file: WM_MAIN, label: 'syncTheme 不再设置 nativeTheme.themeSource', find: 'nativeTheme.themeSource = theme;', replace: "nativeTheme.themeSource = 'system';" },
  { runner: 'root', testFile: 'test/differential/windowManager.diff.test.ts', file: WM_DOC_STATE, label: 'getDocState active 恒为 false', find: 'active: this.docActive,', replace: 'active: false,' },
  { runner: 'root', testFile: 'test/differential/windowManager.diff.test.ts', file: WM_DOC_AUTH, label: 'updateDocPageContext 不保存上下文', find: 'this.docPageContext = ctx;', replace: 'this.docPageContext = null;' },
  { runner: 'root', testFile: 'test/differential/windowManager.diff.test.ts', file: WM_PET, label: 'getDesktopPetState 锚点写死 0.5', find: 'anchorX: cfg.desktopPetAnchorX,', replace: 'anchorX: 0.5,' },
  { runner: 'root', testFile: 'test/differential/windowManager.diff.test.ts', file: WM_FLOAT_STATE, label: 'updateFloatingPunchSummary 不合并新值', find: 'this.floatingSummary = { ...this.floatingSummary, ...summary };', replace: 'this.floatingSummary = { ...this.floatingSummary };' },
  { runner: 'root', testFile: 'test/differential/windowManager.diff.test.ts', file: WM_FLOAT_WINDOW, label: 'setFloatingBallExpanded 状态恒为 false', find: 'this.floatingExpanded = expanded;', replace: 'this.floatingExpanded = false;' },
  { runner: 'root', testFile: 'test/differential/authService.diff.test.ts', file: AUTH_TYPES, label: 'normalizeTokenSlot 映射错误', find: "return target === 'sso' ? 'sso' : 'orbit';", replace: "return target === 'sso' ? 'orbit' : 'orbit';" },
  { runner: 'root', testFile: 'test/differential/authService.diff.test.ts', file: AUTH_TOKENS, label: 'getApiToken 请求 resource 槽位颠倒', find: "if (slot === 'orbit') {", replace: "if (slot === 'sso') {" },
  { runner: 'root', testFile: 'test/differential/authService.diff.test.ts', file: AUTH_SESSION, label: 'getState isStudioMember 恒为 false', find: 'const isStudioMember = orgs.includes(cfg.ssoOrganizationId);', replace: 'const isStudioMember = false;' },
  { runner: 'root', testFile: 'test/differential/authService.diff.test.ts', file: AUTH_ACCOUNT, label: 'patchAvatarUrl 写死错误头像', find: "avatar: avatarUrl ?? undefined,", replace: "avatar: 'https://wrong.test/a.png'," },
  { runner: 'root', testFile: 'test/differential/authService.diff.test.ts', file: AUTH_STUDIO, label: 'listStudioMembers 跳过 Orbit 实时花名册', find: 'if (orbitRes.ok && orbitRes.items.length > 0) {', replace: 'if (orbitRes.ok && orbitRes.items.length > 9999) {' },
  { runner: 'root', testFile: 'test/differential/containerManager.diff.test.ts', file: CM_TYPES, label: 'isLocalhostDevUrl 恒为 false', find: "return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';", replace: 'return false;' },
  { runner: 'root', testFile: 'test/differential/containerManager.diff.test.ts', file: CM_RUNTIME, label: 'toState loading 恒为 false', find: 'loading: inst.loading,', replace: 'loading: false,' },
  { runner: 'root', testFile: 'test/differential/containerManager.diff.test.ts', file: CM_MOUNT, label: 'switchMode 不更新 mode', find: 'inst.mode = nextMode;', replace: 'inst.mode = prevMode;' },
  { runner: 'root', testFile: 'test/differential/containerManager.diff.test.ts', file: CM_CORE, label: 'env:getInfo 返回错误 appId', find: 'appId: inst.appId,', replace: "appId: 'wrong-app'," },
  { runner: 'root', testFile: 'test/differential/containerManager.diff.test.ts', file: CM_MULTI, label: 'storage:set 拒绝所有存档', find: "Buffer.byteLength(serialized, 'utf8') > 64 * 1024", replace: "Buffer.byteLength(serialized, 'utf8') > 0" },
  { runner: 'root', testFile: 'test/differential/main.diff.test.ts', file: MAIN_STATE, label: 'handleProtocolUrl 传错 challengeId', find: 'challengeId: parsed.challengeId,', replace: "challengeId: 'wrong'," },
  { runner: 'root', testFile: 'test/differential/main.diff.test.ts', file: MAIN_QUICK_PUNCH, label: '未登录快捷打卡提示被改写', find: "return { ok: false, message: '请先在主窗口登录。' };", replace: "return { ok: false, message: 'wrong' };" },
  { runner: 'root', testFile: 'test/differential/main.diff.test.ts', file: MAIN_DOC_IPC, label: 'doc deactivate 误调 activateDoc', find: "handle('deactivate', () => state.windowManager.deactivateDoc());", replace: "handle('deactivate', () => state.windowManager.activateDoc());" },
  { runner: 'root', testFile: 'test/differential/main.diff.test.ts', file: MAIN_SYSTEM_IPC, label: 'storage:setCache 误清空 scope', find: 'state.localDb.setCache(currentScopeKey(), payload.key, payload.value);', replace: 'state.localDb.clearScope(currentScopeKey());' },
  { runner: 'root', testFile: 'test/differential/useOrbitStore.diff.test.ts', file: ORBIT_STORE_RUNTIME, label: 'selectAccountScope 代际偏移', find: 'return accountScope(state.auth, state.authEpoch);', replace: 'return accountScope(state.auth, state.authEpoch + 1);' },
  { runner: 'root', testFile: 'test/differential/useOrbitStore.diff.test.ts', file: ORBIT_STORE_SESSION_NAV, label: 'readSessionNavState 默认页错误', find: 'activeTab: OrbitNavKey.PunchToday,', replace: 'activeTab: OrbitNavKey.Doc,' },
  { runner: 'root', testFile: 'test/differential/useOrbitStore.diff.test.ts', file: ORBIT_STORE_STARTUP, label: 'bootstrap 未登录不弹登录框', find: 'loginModalOpen: !auth.authenticated,', replace: 'loginModalOpen: false,' },
  { runner: 'root', testFile: 'test/differential/useOrbitStore.diff.test.ts', file: ORBIT_STORE_NAV, label: 'setActiveTab 切页不生效', find: 'set({ activeTab: tab, settingsCategory });', replace: 'set({ activeTab: OrbitNavKey.PunchToday, settingsCategory });' },
  { runner: 'root', testFile: 'test/differential/useOrbitStore.diff.test.ts', file: ORBIT_STORE_AUTH, label: 'setAuthState 已登录仍显示登录框', find: 'set({ auth: syncPermissions(auth, epoch), permissionsRetryNeeded: false, authEpoch: epoch, loginModalOpen: !auth.authenticated });', replace: 'set({ auth: syncPermissions(auth, epoch), permissionsRetryNeeded: false, authEpoch: epoch, loginModalOpen: true });' },
  { runner: 'root', testFile: 'test/differential/useOrbitStore.diff.test.ts', file: ORBIT_STORE_BLOG, label: 'setMyBlog 忽略代际校验', find: 'if (expectedEpoch === undefined || expectedEpoch === get().authEpoch) set({ myBlog });', replace: 'if (true) set({ myBlog });' },
  { runner: 'root', testFile: 'test/differential/useOrbitStore.diff.test.ts', file: ORBIT_STORE_HUB, label: 'refreshHubData 丢弃在线排行', find: 'if (request === runtime.hubOverviewRequest && stillOnHub()) set({ hubLeaderboard: board.items });', replace: 'if (request === runtime.hubOverviewRequest && stillOnHub()) set({ hubLeaderboard: [] });' },
  { runner: 'root', testFile: 'test/differential/useOrbitStore.diff.test.ts', file: ORBIT_STORE_UI, label: 'dismissUpdateBanner 不隐藏横幅', find: 'dismissUpdateBanner: () => set({ updateBannerDismissed: true }),', replace: 'dismissUpdateBanner: () => set({ updateBannerDismissed: false }),' },
  { runner: 'root', testFile: 'test/differential/useOrbitStore.diff.test.ts', file: ORBIT_STORE_PUNCH, label: 'submitFloatingPunch 方向判断取反', find: "const checkedIn = action === 'checkIn';", replace: "const checkedIn = action === 'checkOut';" },
  { runner: 'root', testFile: 'test/differential/useOrbitStore.diff.test.ts', file: ORBIT_STORE_SYNC, label: '心跳环境未命中不累计', find: 'runtime.consecutiveEnvMisses += 1;', replace: 'runtime.consecutiveEnvMisses = 0;' },
  { runner: 'root', testFile: 'test/differential/useOrbitStore.diff.test.ts', file: ORBIT_STORE_REALTIME, label: 'denyHubRoomInvite 状态写错', find: '? { ...n, actionStatus: ApprovalState.Denied, isRead: true } : n,', replace: '? { ...n, actionStatus: ApprovalState.Approved, isRead: true } : n,' },
  { runner: 'root', testFile: 'test/differential/useOrbitStore.diff.test.ts', file: ORBIT_STORE_TITLES, label: 'ackNotification Toast 标题被改写', find: "notifyToast({ tone: 'success', title: '已标记为已读' });", replace: "notifyToast({ tone: 'success', title: '已读' });" },
  { runner: 'root', testFile: 'test/differential/settingsPage.diff.test.tsx', file: SETTINGS_INDEX, label: 'Windows 自启平台判断错误', find: "if (client.platform !== 'win32') return;", replace: "if (client.platform !== 'darwin') return;" },
  { runner: 'root', testFile: 'test/differential/settingsPage.diff.test.tsx', file: SETTINGS_INDEX, label: '改密最小长度校验放宽', find: 'if (newPassword.length < 8) {', replace: 'if (newPassword.length < 4) {' },
  { runner: 'root', testFile: 'test/differential/settingsPage.diff.test.tsx', file: SETTINGS_HEADER, label: '管理中心按钮文案被改写', find: '前往管理中心', replace: '管理中心' },
  { runner: 'root', testFile: 'test/differential/settingsPage.diff.test.tsx', file: SETTINGS_ACCOUNT, label: '修改密码按钮误开头像弹窗', find: 'onClick={() => onOpenPasswordDialog()}', replace: 'onClick={() => onOpenAvatarDialog()}' },
  { runner: 'root', testFile: 'test/differential/settingsPage.diff.test.tsx', file: SETTINGS_APPEARANCE, label: '底板流动开关取反', find: 'onCheckedChange={(checked) => void safeUpdateConfig({ backdropMotion: checked })}', replace: 'onCheckedChange={(checked) => void safeUpdateConfig({ backdropMotion: !checked })}' },
  { runner: 'root', testFile: 'test/differential/settingsPage.diff.test.tsx', file: SETTINGS_REMINDERS, label: '悬浮球开关取反', find: 'onCheckedChange={(checked) => void safeUpdateConfig({ floatingBallEnabled: checked })}', replace: 'onCheckedChange={(checked) => void safeUpdateConfig({ floatingBallEnabled: !checked })}' },
  { runner: 'root', testFile: 'test/differential/settingsPage.diff.test.tsx', file: SETTINGS_STORAGE, label: '更新日志按钮误开清缓存', find: 'onClick={() => onOpenChangelog()}', replace: 'onClick={() => onOpenClearCache()}' },
  { runner: 'root', testFile: 'test/differential/settingsPage.diff.test.tsx', file: SETTINGS_DIALOGS, label: '改密弹窗提交被阻断', find: '<form className={styles.dialogForm} onSubmit={onSubmit}>', replace: '<form className={styles.dialogForm} onSubmit={(event) => event.preventDefault()}>' },
  { runner: 'root', testFile: 'test/differential/homeWidgets.diff.test.ts', file: HOME_CONSTANTS, label: '布局存储版本号错误', find: 'export const HOME_GRID_STORAGE_VERSION = 2;', replace: 'export const HOME_GRID_STORAGE_VERSION = 3;' },
  { runner: 'root', testFile: 'test/differential/homeWidgets.diff.test.ts', file: HOME_CATALOG, label: '专注打卡组件标题被改写', find: "title: '专注打卡',", replace: "title: '打卡'," },
  { runner: 'root', testFile: 'test/differential/homeWidgets.diff.test.ts', file: HOME_PRESETS, label: '默认预设名称被改写', find: "name: '均衡默认',", replace: "name: '均衡'," },
  { runner: 'root', testFile: 'test/differential/homeWidgets.diff.test.ts', file: HOME_CONSTANTS, label: '行高宽高比偏移', find: 'export const CELL_ASPECT_RATIO = 0.86;', replace: 'export const CELL_ASPECT_RATIO = 0.87;' },
  { runner: 'root', testFile: 'test/differential/homeWidgets.diff.test.ts', file: HOME_LAYOUT, label: '同基准列数快速路径被移除', find: 'if (cols === doc.baseCols) {', replace: 'if (false) {' },
  { runner: 'root', testFile: 'test/differential/homeWidgets.diff.test.ts', file: HOME_EDIT, label: '必选组件可被删除', find: 'if (def?.required) {', replace: 'if (false) {' },
  { runner: 'root', testFile: 'test/differential/punchGrowthPage.diff.test.tsx', file: GROWTH_INDEX, label: '周报草稿防抖时间被拉长', find: '    }, 600);', replace: '    }, 6000);' },
  { runner: 'root', testFile: 'test/differential/punchGrowthPage.diff.test.tsx', file: GROWTH_DRAWER, label: '历史周下钻标题错误', find: 'return `${recordWeek} 当周打卡`;', replace: 'return `${recordWeek} 打卡`;' },
  { runner: 'root', testFile: 'test/differential/punchGrowthPage.diff.test.tsx', file: GROWTH_DRAWER, label: '看全部误关闭侧栏', find: 'onClick={() => onClearFilter()}', replace: 'onClick={() => onClose()}' },
  { runner: 'root', testFile: 'test/differential/punchGrowthPage.diff.test.tsx', file: GROWTH_TITLES, label: '升阶规则无法折叠', find: 'onClick={() => setTierRulesOpen((v) => !v)}', replace: 'onClick={() => setTierRulesOpen((v) => v)}' },
  { runner: 'root', testFile: 'test/differential/punchGrowthPage.diff.test.tsx', file: GROWTH_TITLES, label: '隐藏称号按钮文案颠倒', find: "{item.hidden ? '开启展示' : '关闭展示'}", replace: "{item.hidden ? '关闭展示' : '开启展示'}" },
  { runner: 'root', testFile: 'test/differential/punchStudioPage.diff.test.tsx', file: STUDIO_INDEX, label: '排行榜默认筛选错误', find: "const [rankFilter, setRankFilter] = useState<'all' | 'qualified'>('all');", replace: "const [rankFilter, setRankFilter] = useState<'all' | 'qualified'>('qualified');" },
  { runner: 'root', testFile: 'test/differential/punchStudioPage.diff.test.tsx', file: STUDIO_STRIP, label: '社交标签容器类名丢失', find: 'className={styles.memberSocialPills}', replace: 'className=""' },
  { runner: 'root', testFile: 'test/differential/punchStudioPage.diff.test.tsx', file: STUDIO_CARD, label: '成员卡片时长格式化为整小时', find: 'if (hours >= 1) return `${hours.toFixed(1)}h`;', replace: 'if (hours >= 1) return `${hours.toFixed(0)}h`;' },
  { runner: 'root', testFile: 'test/differential/punchStudioPage.diff.test.tsx', file: STUDIO_RANKING, label: '达标标签文案写错', find: '<Tag size="sm" tone="success">达标</Tag>', replace: '<Tag size="sm" tone="success">未达标</Tag>' },
  { runner: 'root', testFile: 'test/differential/punchShared.diff.test.ts', file: PUNCH_CONSTANTS, label: '默认周目标被改写', find: 'export const DEFAULT_WEEK_TARGET_SECONDS = 28 * 3600;', replace: 'export const DEFAULT_WEEK_TARGET_SECONDS = 27 * 3600;' },
  { runner: 'root', testFile: 'test/differential/punchShared.diff.test.ts', file: PUNCH_TITLES, label: '称号升阶进位基数错误', find: 'export const TITLE_TIER_BASE = 5;', replace: 'export const TITLE_TIER_BASE = 6;' },
  { runner: 'root', testFile: 'test/differential/punchShared.diff.test.ts', file: PUNCH_TIME, label: '考勤周时区错误', find: "timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',", replace: "timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit'," },
  { runner: 'root', testFile: 'test/differential/punchShared.diff.test.ts', file: PUNCH_FORMAT, label: '人工调时负数符号丢失', find: "return `${seconds > 0 ? '+' : '−'}${display}`;", replace: "return `${seconds > 0 ? '+' : '-'}${display}`;" },
  { runner: 'root', testFile: 'test/differential/scheduleShared.diff.test.ts', file: SCHED_SCHEMAS, label: '默认作息表 ID 被改写', find: "export const DEFAULT_TIMETABLE_ID = 'swpu-chengdu-default';", replace: "export const DEFAULT_TIMETABLE_ID = 'wrong';" },
  { runner: 'root', testFile: 'test/differential/scheduleShared.diff.test.ts', file: SCHED_DATETIME, label: '本地日期月份偏移', find: 'return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;', replace: 'return `${d.getFullYear()}-${pad2(d.getMonth())}-${pad2(d.getDate())}`;' },
  { runner: 'root', testFile: 'test/differential/scheduleShared.diff.test.ts', file: SCHED_WEEKS, label: '周次位图索引偏移', find: "if (trimmed[i] === '1') weeks.push(i + 1);", replace: "if (trimmed[i] === '1') weeks.push(i);" },
  { runner: 'root', testFile: 'test/differential/scheduleShared.diff.test.ts', file: SCHED_SWPU, label: '西柚排课来源写错', find: 'source: TimetableSource.SwpuWisedu,', replace: 'source: TimetableSource.Manual,' },
  { runner: 'root', testFile: 'test/differential/scheduleShared.diff.test.ts', file: SCHED_ICAL, label: 'ICS 文本未转义逗号', find: ".replace(/,/g, '\\\\,')", replace: ".replace(/,/g, ',')" },
  { runner: 'root', testFile: 'test/differential/scheduleShared.diff.test.ts', file: SCHED_SHARE, label: '分享包格式标识写错', find: "format: 'orbit-schedule-v1',", replace: "format: 'orbit-schedule-v0'," },
  { runner: 'root', testFile: 'test/differential/scheduleShared.diff.test.ts', file: SCHED_REMIND, label: '当前时间线比例偏移', find: 'const ratio = (nowMinutes - cur.start) / Math.max(1, cur.end - cur.start);', replace: 'const ratio = (nowMinutes - cur.start) / Math.max(1, cur.end - cur.start) / 2;' },
  { runner: 'root', testFile: 'test/differential/mailTemplates.diff.test.ts', file: MAIL_LINKS, label: '绝对链接校验被跳过', find: 'if (isAbsoluteMailUrl(href)) return true;', replace: 'if (isAbsoluteMailUrl(href)) return false;' },
  { runner: 'root', testFile: 'test/differential/mailTemplates.diff.test.ts', file: MAIL_SYSTEM, label: '默认免责声明文案被改写', find: "export const DEFAULT_DISCLAIMER =\n  '本邮件包含乐程软件工作室（LEC Studio）招新及团队内部通知信息，仅限发送给上述收件人，请妥善保存。如您误收本邮件，请忽略或联系招新负责同学。';", replace: "export const DEFAULT_DISCLAIMER =\n  '本邮件包含乐程软件工作室招新信息。';" },
  { runner: 'root', testFile: 'test/differential/mailTemplates.diff.test.ts', file: MAIL_SYSTEM, label: 'Offer 主题模板被改写', find: "subjectTemplate: '{{candidateName}}，欢迎你加入乐程软件工作室！',", replace: "subjectTemplate: '{{candidateName}}，欢迎加入乐程！'," },
  { runner: 'root', testFile: 'test/differential/mailTemplates.diff.test.ts', file: MAIL_RENDER, label: '主题编辑器 HTML 未转义', find: 'const html = escapeHtml(subjectTemplate).replace(', replace: 'const html = subjectTemplate.replace(' },
  { runner: 'root', testFile: 'test/differential/mailTemplates.diff.test.ts', file: MAIL_VARS, label: '服务端发送变量组装为空', find: 'return mergeTemplateVariableValues(template, userValues, recipientName, batchOverrides);', replace: 'return {};' },
  // 最后一批拆分的关键共享逻辑 / 运行时回归定向变异
  { testFile: 'specs/github-bundle-mirror.spec.ts', file: SERVER_MINIAPPS_METHODS, label: '永久回源错误误用瞬态 5 分钟冷却', find: "      const cooldownMs = error instanceof GitHubMirrorPermanentError\n        ? GITHUB_MIRROR_PERMANENT_COOLDOWN_MS\n        : GITHUB_MIRROR_TRANSIENT_COOLDOWN_MS;", replace: "      const cooldownMs = error instanceof GitHubMirrorPermanentError\n        ? GITHUB_MIRROR_TRANSIENT_COOLDOWN_MS\n        : GITHUB_MIRROR_PERMANENT_COOLDOWN_MS;" },
  { testFile: 'specs/mail.spec.ts', file: SERVER_MAIL_SHARED, label: '邮件重试退避指数 2→3', find: 'return Math.min(3600, baseDelaySeconds * Math.pow(2, exponent));', replace: 'return Math.min(3600, baseDelaySeconds * Math.pow(3, exponent));' },
  { runner: 'root', testFile: 'test/meetingSchedule.test.tsx', file: CALENDAR_MEETING_SETTINGS, label: '关闭自动文档时错误提交 autoDocEnabled: true', find: '      autoDocEnabled: false,', replace: '      autoDocEnabled: true,' },
  { runner: 'root', testFile: 'test/floatingBallDrag.test.ts', file: WINDOW_MANAGER, label: 'officialBallActive 初值错误为 true', find: '  officialBallActive = false;', replace: '  officialBallActive = true;' },
];

const cache = new Map();
function resolveMutationFile(mutation) {
  return mutation.runner === 'root'
    ? path.join(orbitRoot, mutation.file)
    : path.join(serverDir, mutation.file);
}
function readSource(filePath) {
  if (!cache.has(filePath)) cache.set(filePath, readFileSync(filePath, 'utf8'));
  return cache.get(filePath);
}
function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

let activeMutation = null;
function restoreActiveMutation() {
  if (!activeMutation) return;
  const { filePath, source, originalHash } = activeMutation;
  try {
    writeFileSync(filePath, source, 'utf8');
    const restored = readFileSync(filePath, 'utf8');
    if (sha256(restored) !== originalHash) {
      console.error(`❌ 恢复变异文件校验失败：${filePath}`);
    }
  } catch (error) {
    console.error(`❌ 恢复变异文件失败：${filePath}`, error);
  } finally {
    activeMutation = null;
  }
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    restoreActiveMutation();
    process.exit(130);
  });
}
process.on('uncaughtException', (error) => {
  restoreActiveMutation();
  console.error(error);
  process.exit(1);
});
process.on('exit', restoreActiveMutation);
// spawnSync 阻塞事件循环；每步之间让出事件循环，保证 SIGINT/SIGTERM 处理器能及时执行。
const yieldToEventLoop = () => new Promise((resolve) => setImmediate(resolve));

function runTestCommand(mutation) {
  const runCwd = mutation.runner === 'root' ? orbitRoot : serverDir;
  const runArgs = mutation.testFile
    ? ['test', mutation.testFile]
    : ['test', 'specs/differential/'];
  return spawnSync('bun', runArgs, {
    cwd: runCwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    maxBuffer: 50 * 1024 * 1024,
    timeout: 180_000,
  });
}

const FATAL_OUTPUT_RE = /(SyntaxError|Cannot find module|Cannot find package|ERR_MODULE_NOT_FOUND|Failed to (?:load|resolve|import)|error: Unexpected (?:token|end|identifier)|panic:|Segmentation fault|Killed)/i;
const ASSERTION_OUTPUT_RE = /(error: expect\(|AssertionError|expect\(received\))/;
function classifyFailure(proc) {
  if (proc.error) return { status: 'error', reason: `进程启动失败：${proc.error.message}` };
  if (proc.signal) return { status: 'error', reason: `测试进程被信号终止：${proc.signal}` };
  if (proc.status === null) return { status: 'error', reason: '测试进程超时或被终止（status=null）' };
  const output = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
  if (proc.status === 0) return { status: 'survived' };
  if (FATAL_OUTPUT_RE.test(output)) return { status: 'error', reason: '测试导入/语法/加载失败，不能计为断言捕获' };
  if (!ASSERTION_OUTPUT_RE.test(output)) return { status: 'error', reason: '测试非零退出但未发现断言失败输出，不能计为 killed' };
  return { status: 'killed' };
}

const baselineCache = new Map();
function baselineKey(mutation) {
  if (mutation.testFile) return `${mutation.runner === 'root' ? 'root' : 'server'}:${mutation.testFile}`;
  return mutation.runner === 'root' ? 'root:test/differential/' : 'server:specs/differential/';
}
function assertBaselineGreen(mutation) {
  const key = baselineKey(mutation);
  if (baselineCache.has(key)) return baselineCache.get(key);
  const proc = runTestCommand(mutation);
  const failed = proc.error || proc.signal || proc.status !== 0;
  const output = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
  const ranTests = /Ran \d+ tests?/i.test(output) || /\b\d+\s+pass\b/.test(output);
  if (failed || !ranTests) {
    console.error(`❌ 未变异基线测试未通过或未执行：${key}`);
    if (proc.error) console.error(proc.error);
    console.error(output.slice(-4000));
    process.exit(2);
  }
  const result = { tests: 'green' };
  baselineCache.set(key, result);
  return result;
}

if (validateOnly) {
  const missing = [];
  for (const mutation of mutations) {
    const filePath = resolveMutationFile(mutation);
    const source = readSource(filePath);
    const occurrences = source.split(mutation.find).length - 1;
    if (occurrences !== 1) missing.push(`${mutation.file}: ${mutation.label}（实际 ${occurrences} 处）`);
  }
  if (missing.length > 0) {
    console.error(`❌ 变异定位校验失败（${missing.length}）：\n${missing.join('\n')}`);
    process.exit(2);
  }
  console.log(`✅ 变异定位校验通过：${mutations.length} 处`);
  process.exit(0);
}

const seenBaselineKeys = new Set();
for (const mutation of mutations) {
  const key = baselineKey(mutation);
  if (!seenBaselineKeys.has(key)) {
    seenBaselineKeys.add(key);
    assertBaselineGreen(mutation);
    console.log(`✅ 未变异基线通过：${key}`);
    await yieldToEventLoop();
  }
}

const results = [];
for (const mutation of mutations) {
  const filePath = resolveMutationFile(mutation);
  const source = readSource(filePath);
  const occurrences = source.split(mutation.find).length - 1;
  if (occurrences !== 1) {
    console.error(`❌ 变异定位失败（期望 1 处，实际 ${occurrences} 处）：${mutation.label}`);
    process.exit(2);
  }
  // 每次执行前确认源文件未被前一次中断污染。
  if (readFileSync(filePath, 'utf8') !== source) {
    console.error(`❌ 变异前源文件内容已被修改，拒绝继续：${filePath}`);
    process.exit(2);
  }
  const mutated = source.replace(mutation.find, mutation.replace);
  const originalHash = sha256(source);
  writeFileSync(filePath, mutated, 'utf8');
  activeMutation = { filePath, source, originalHash };
  let result;
  try {
    const proc = runTestCommand(mutation);
    result = classifyFailure(proc);
    if (result.status === 'error') {
      const output = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
      result.detail = output.slice(-2000);
    }
    if (result.status === 'survived' && verbose) {
      console.log(`  存活变异详情：${mutation.label}\n${proc.stdout}\n${proc.stderr}`);
    }
  } finally {
    restoreActiveMutation();
  }
  await yieldToEventLoop();
  const killed = result.status === 'killed';
  results.push({
    file: mutation.file,
    label: mutation.label,
    status: result.status,
    killed,
    ...(result.reason ? { error: result.reason } : {}),
  });
  const icon = result.status === 'killed' ? '🔪 已杀死' : result.status === 'survived' ? '⚠️ 存活' : '❌ 门禁错误';
  console.log(`${icon}  ${mutation.file} · ${mutation.label}${result.reason ? `（${result.reason}）` : ''}`);
  if (result.status === 'error' && verbose) {
    console.error(result.detail ?? '');
  }
}

const survived = results.filter((item) => item.status === 'survived');
const errored = results.filter((item) => item.status === 'error');
const summary = {
  note: '由 node scripts/mutation-check.mjs 生成的变异测试基线；所有变异必须被差分测试断言杀死。',
  total: results.length,
  killed: results.filter((item) => item.killed).length,
  survived: survived.map((item) => `${item.file}: ${item.label}`),
  errors: errored.map((item) => `${item.file}: ${item.label}（${item.error}）`),
  results,
};
writeFileSync(path.join(orbitRoot, 'scripts', 'mutation-baseline.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');

console.log(`\n变异结果：${summary.killed}/${summary.total} killed（存活 ${survived.length}，门禁错误 ${errored.length}）`);
if (errored.length > 0) {
  console.error(`❌ 变异门禁错误（${errored.length}）：`);
  for (const item of errored) console.error(`   - ${item.file}: ${item.label}（${item.error}）`);
  process.exit(1);
}
if (survived.length > 0) {
  console.error(`❌ 存活变异（${survived.length}）：`);
  for (const item of survived) console.error(`   - ${item.file}: ${item.label}`);
  process.exit(1);
}
console.log('✅ 全部变异均被差分测试断言杀死');
