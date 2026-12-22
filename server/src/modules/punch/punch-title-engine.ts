/**
 * 称号系统纯计算引擎（零外部时区库依赖，严格按 Asia/Shanghai UTC+8 自然日与考核周评估全部 29 个称号）。
 * 覆盖原 LecPunch 11 个基础称号 + Orbit 18 个扩展称号（含课表联动与无课表分层兜底、长期持久化与显隐控制）。
 *
 * 拆分后的对外入口（barrel）：实现位于 `./titles/*`，对外导出保持完全兼容。
 */
export type {
  EvaluateTeamTitlesInput,
  MemberTitleEvaluation,
  NewTitleAchievementRecord,
  TitleEngineAngelDevilEvent,
  TitleEngineCardInteraction,
  TitleEngineGambleEvent,
  TitleEngineMember,
  TitleEngineReleaseContributor,
  TitleEngineSession,
} from './titles/types.js';

export {
  addShanghaiDays,
  getShanghaiParts,
  getTitleLookbackStartDate,
  shanghaiDayKeyOfMs,
  shanghaiDayStartMs,
  shanghaiWeekKeyOfMs,
} from './titles/time.js';

export {
  extractNonOverlappingStreakKeys,
  hasConsecutiveReleaseContributions,
} from './titles/streak.js';

export {
  extractAngelDevilEventFromReceipt,
  extractCardInteractionsFromReceipt,
  extractGambleEventFromReceipt,
  hasSsrPityInReceipt,
} from './titles/receipts.js';

export { projectMemberTitleDisplay } from './titles/display.js';

export { evaluateTeamTitles } from './titles/evaluate.js';
