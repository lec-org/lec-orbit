import type { AttendanceState, CardAlignment } from '../../../common/business-enums.js';
import type { BusyScheduleSnapshot } from '../../calendar/entities/member-busy-snapshot.entity.js';
import type { MemberTitleBadge, TitleEvaluationItem } from '../punch-title-catalog.js';

export interface TitleEngineMember {
  id: string;
  enrollYear: number;
  createdAt?: Date;
  equippedTitleId?: string | null;
  /** 已持久化解锁的长期称号 ID 列表。 */
  persistentTitleIds?: string[];
  /** 成员主动关闭展示的称号 ID 列表（仅对 hideable 称号生效）。 */
  hiddenTitleIds?: string[];
  /** 成员绑定的 GitHub 用户名（用于「贡献王」匹配）。 */
  githubUsername?: string | null;
  /** 成员卡牌图鉴已解锁种类数（用于「收集者」「收集之王」）。 */
  discoveredCardCount?: number;
  /** 成员同步到云端的个人课表快照（来自 PR #13 member_busy_snapshots，用于「最老实之人」）。 */
  scheduleSnapshot?: BusyScheduleSnapshot | null;
}

export interface TitleEngineSession {
  userId: string;
  checkInAt: Date;
  checkOutAt?: Date;
  durationSeconds?: number;
  status: `${AttendanceState}`;
  weekKey: string;
}

export interface TitleEngineCardInteraction {
  actorId: string;
  targetId: string;
  polarity: 'positive' | 'negative';
  atMs: number;
  /** 负面效果是否真正生效（未被盾/无懈可击阻挡或反弹）；未提供时默认视为 true。 */
  applied?: boolean;
}

export interface TitleEngineGambleEvent {
  atMs: number;
  won: boolean;
}

export type TitleEngineAngelDevilEvent = {
  receiptKey: string;
  kind: `${CardAlignment}`;
  atMs: number;
  affectedCount: number;
};

export interface TitleEngineReleaseContributor {
  tagName: string;
  publishedAt: Date;
  contributorLogins: string[];
}

export interface EvaluateTeamTitlesInput {
  now: Date;
  members: TitleEngineMember[];
  sessions: TitleEngineSession[];
  /** key 格式：`${userId}:${weekKey}` → 手动补正总秒数。 */
  manualAdjustmentsByUserWeek: Map<string, number>;
  /** key 格式：`${userId}:${weekKey}` → 卡牌娱乐时长 + 交易时长总秒数。 */
  entertainmentByUserWeek: Map<string, number>;
  /** 本周发生的跨人卡牌正/负面交互事件。 */
  currentWeekCardInteractions: TitleEngineCardInteraction[];
  /** 成员全历史「我赌你的枪里没有子弹」使用记录（用于「赌王」「求求你戒赌吧」）。 */
  gambleEventsByUser?: Map<string, TitleEngineGambleEvent[]>;
  /** 成员全历史有效发动「天使卡」「万箭穿心」的事件。 */
  angelDevilEventsByUser?: Map<string, TitleEngineAngelDevilEvent[]>;
  /** 全历史曾触发 SSR 大保底的成员 ID 集合（兼容旧调用方）。 */
  ssrPityUsers?: Set<string>;
  /** 成员全历史触发 SSR 大保底的去重回执键列表（用于按次累计「自古枪兵幸运e」升阶）。 */
  ssrPityReceiptKeysByUser?: Map<string, string[]>;
  /** Orbit 历史 Release 的合并 PR 作者列表（用于「贡献王」）。 */
  releaseContributors?: TitleEngineReleaseContributor[];
  /** 当前卡牌目录总种类数（默认 21，用于「收集之王」）。 */
  totalCatalogCards?: number;
  /** 数据库已持久化的成就幂等键集合：userId -> (titleId -> Set<occurrenceKey>)。 */
  existingAchievementKeysByUser?: Map<string, Map<string, Set<string>>>;
}

export interface NewTitleAchievementRecord {
  titleId: string;
  occurrenceKey: string;
}

export interface MemberTitleEvaluation {
  equippedTitleId: string | null;
  hiddenTitleIds: string[];
  /** 本次评估中新解锁且尚未写入 persistentTitleIds 的长期称号 ID 列表。 */
  newlyUnlockedPersistentTitleIds: string[];
  /** 本次评估中新发现且尚未写入 punch_title_achievements 的幂等成就达成记录。 */
  newAchievementRecords: NewTitleAchievementRecord[];
  displayTitles: MemberTitleBadge[];
  catalog: TitleEvaluationItem[];
}
