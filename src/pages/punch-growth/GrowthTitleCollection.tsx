import type { JSX } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { Card } from '@lec-space/ui/plain-card';
import { Empty } from '@lec-space/ui/empty';
import { Tag } from '@lec-space/ui/tag';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Crown,
  Info,
  Moon,
  Sparkles,
  Star,
  Sun,
} from 'lucide-react';
import type { MyTitlesView } from '@shared/punch';
import { computeTitleAchievementTier, formatTitleTierText } from '@shared/punch';
import { TitleBadge, TitleTierIcons } from '@/components/TitleBadge';
import styles from './PunchGrowth.module.css';

export function GrowthTitleCollection({
  account,
  myTitles,
  isTitleEligible,
  unlockedTitleCount,
  everAchievedTitleCount,
  totalTitleCount,
  equippingId,
  setEquippingId,
  equipTitle,
  setTitleVisibility,
  tierRulesOpen,
  setTierRulesOpen,
}: {
  account: string | null;
  myTitles: MyTitlesView | null;
  isTitleEligible: boolean;
  unlockedTitleCount: number;
  everAchievedTitleCount: number;
  totalTitleCount: number;
  equippingId: string | null;
  setEquippingId: (value: string | null) => void;
  equipTitle: (titleId: string | null) => Promise<void>;
  setTitleVisibility: (titleId: string, hidden: boolean) => Promise<void>;
  tierRulesOpen: boolean;
  setTierRulesOpen: (updater: (value: boolean) => boolean) => void;
}): JSX.Element {
    if (!account || !myTitles || myTitles.catalog.length === 0) {
      const resolveEmptyTitle = () => {
        if (!account) {
          return '登录后查看称号图鉴';
        }
        if (!myTitles) {
          return '称号图鉴待同步';
        }
        return '暂无称号';
      };
      return <Empty
        title={resolveEmptyTitle()}
        description="同步完成后即可浏览工作室全部称号说明与达成条件"
      />;
    }
    return <div className={styles.drawerTitlesList}>
      <div className={styles.drawerSubBanner}>
        <Sparkles size={13} />
        <span>
          {isTitleEligible
            ? `当前生效 ${unlockedTitleCount} / ${totalTitleCount} · 历史点亮 ${everAchievedTitleCount} 项 · 佩戴后实时展示在周榜`
            : `共 ${totalTitleCount} 项工作室称号 · 当前届别仅作图鉴浏览（大一至大三可解锁佩戴）`}
        </span>
      </div>

      {/* 成就升阶规则说明卡（标准 5 进制：逢 5 进 1，星 → 月亮 → 太阳 → 皇冠） */}
      <Card className={styles.tierRulesCard} aria-label="称号成就升阶规则">
        <Button variant="ghost" size="sm"
          type="button"
          className={styles.tierRulesHead}
          onClick={() => setTierRulesOpen((v) => !v)}
          aria-expanded={tierRulesOpen}
        >
          <span className={styles.tierRulesTitle}>
            <Info size={13} />
            <span>成就升阶规则详情（逢 5 进 1）</span>
          </span>
          <span className={styles.tierRulesToggle}>
            {tierRulesOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </span>
        </Button>
        <div className={styles.tierLadderRow}>
          <span className={styles.tierLadderChip}>第 1 次 · 解锁</span>
          <span className={styles.tierLadderArrow}>→</span>
          <span className={styles.tierLadderChip}>
            <Star size={11} className={styles.tierRuleStar} fill="currentColor" />
            1–4 星（2–5 次）
          </span>
          <span className={styles.tierLadderArrow}>→</span>
          <span className={styles.tierLadderChip}>
            <Moon size={11} className={styles.tierRuleMoon} fill="currentColor" />
            1 月亮（6 次）
          </span>
          <span className={styles.tierLadderArrow}>→</span>
          <span className={styles.tierLadderChip}>
            <Sun size={11} className={styles.tierRuleSun} fill="currentColor" />
            1 太阳（26 次）
          </span>
          <span className={styles.tierLadderArrow}>→</span>
          <span className={styles.tierLadderChip}>
            <Crown size={11} className={styles.tierRuleCrown} fill="currentColor" />
            1 皇冠（126 次）
          </span>
        </div>
        {tierRulesOpen && (
          <ul className={styles.tierRulesList}>
            <li>
              <strong>进位方式（5 进制 · 逢 5 进 1）：</strong>
              达成 1 次解锁基础成就，第 2 次升为 1 星；每累计 5 颗同级图标自动进位（5 ⭐ = 1 🌙 月亮，5 🌙 = 1 ☀️ 太阳，5 ☀️ = 1 👑 皇冠）。
            </li>
            <li>
              <strong>适用范围：</strong>
              24 项周期 / 连胜 / 连续天数 / 事件称号均支持无限累计升阶；仅「收集者」「收集之王」为一次性图鉴里程碑。
            </li>
            <li>
              <strong>防刷去重口径：</strong>
              周/月类按考核周或自然月去重（每周期最多 +1）；连续 3 天类按不重叠 3 天段累计；赌王/戒赌按独立 5 连胜/5 连败轮次累计；大保底按每次抽卡回执累计；贡献王按连续 3 次正式发版 PR 轮次累计。
            </li>
            <li>
              <strong>强制状态称号：</strong>
              「求求你戒赌吧」「想吃紫蛋了」「相思了」「快思了」「体力不支」触发时强制亮牌并附带当前阶位；解除条件后撤下亮牌，但历史累计次数与阶位永久保留在图鉴中，下次触发直接延续升阶。
            </li>
          </ul>
        )}
      </Card>

      {myTitles.catalog.map((item) => {
        const isBusy = equippingId === item.id;
        const unlockCount = item.unlockCount ?? (item.unlocked ? 1 : 0);
        const stackable = item.stackable !== false;
        const tier = computeTitleAchievementTier(unlockCount, stackable);
        const hasHistory = unlockCount > 0;
        const remainingToNextMajor =
          stackable && tier.nextMajorTierCount !== null
            ? Math.max(0, tier.nextMajorTierCount - unlockCount)
            : null;
        const renderTitleEligibility = () => {
          if (!isTitleEligible) {
            return <Tag tone="neutral">{item.forced ? '状态类' : '荣誉图鉴'}</Tag>;
          }
          if (item.hidden && item.unlocked) {
            return <Tag tone="neutral">已关闭</Tag>;
          }
          if (item.forced) {
            return <Tag tone={item.unlocked ? 'warning' : 'neutral'}>
              {item.unlocked ? '自动亮牌中' : '状态预警'}
            </Tag>;
          }
          if (item.equipped) {
            return <Tag tone="success" icon={<Check size={12} />}>
              佩戴中
            </Tag>;
          }
          if (item.unlocked) {
            return <Button
              variant="primary"
              size="sm"
              aria-busy={isBusy}
              disabled={equippingId !== null}
              onClick={async () => {
                if (equippingId !== null) return;
                setEquippingId(item.id);
                try {
                  await equipTitle(item.id);
                } finally {
                  setEquippingId(null);
                }
              }}
            >
              佩戴
            </Button>;
          }
          return <Tag tone="neutral">未解锁</Tag>;
        };
        const renderTitleStack = () => {
          if (!stackable) {
            return <span className={styles.titleTierSummary}>
              一次性里程碑{hasHistory ? ' · 已永久点亮' : ''}
            </span>;
          }
          if (hasHistory) {
            return <div className={styles.titleTierLine}>
              {tier.points > 0 && (
                <TitleTierIcons count={unlockCount} stackable mode="full" size={12} />
              )}
              <span className={styles.titleTierSummary}>
                {tier.points > 0 ? `${formatTitleTierText(tier)} · ` : '基础解锁 · '}
                累计 {unlockCount} 次
                {remainingToNextMajor && tier.nextMajorTierLabel
                  ? `（再达成 ${remainingToNextMajor} 次升 ${tier.nextMajorTierLabel}）`
                  : ''}
              </span>
            </div>;
          }
          return <span className={styles.titleTierRule}>
            可升阶 · 尚未达成
          </span>;
        };
        const resolveCardClassName = () => {
          if (item.unlocked) {
            return styles.titleCardUnlocked;
          }
          if (hasHistory) {
            return styles.titleCardHistory;
          }
          return '';
        };
        return (
          <Card
            key={item.id}
            className={`${styles.titleCard} ${
                          resolveCardClassName()
              } ${item.equipped ? styles.titleCardEquipped : ''}`}
          >
            <div className={styles.titleCardTop}>
              <TitleBadge
                title={item}
                size="sm"
                dimmed={isTitleEligible && !item.unlocked}
              />
              <span className={styles.proposerTag}>提出：{item.proposer}</span>
            </div>
            <p className={styles.titleDesc}>{item.description}</p>
            <div className={styles.titleTierBox}>
              {renderTitleStack()}
              {item.stackRuleText && (
                <span className={styles.titleTierRule}>{item.stackRuleText}</span>
              )}
            </div>
            <div className={styles.titleCardFooter}>
              <span className={styles.titleProgress}>
                {item.progressText || (item.unlocked ? '已解锁' : '未解锁')}
              </span>
              <div className={styles.titleCardActions}>
                {isTitleEligible && item.unlocked && item.hideable && (
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-busy={equippingId === `vis:${item.id}`}
                    disabled={equippingId !== null}
                    onClick={async () => {
                      if (equippingId !== null) return;
                      setEquippingId(`vis:${item.id}`);
                      try {
                        await setTitleVisibility(item.id, !item.hidden);
                      } finally {
                        setEquippingId(null);
                      }
                    }}
                  >
                    {item.hidden ? '开启展示' : '关闭展示'}
                  </Button>
                )}
                {renderTitleEligibility()}
              </div>
            </div>
          </Card>
        );
      })}
    </div>;
}
