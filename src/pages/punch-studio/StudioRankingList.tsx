import type { JSX } from 'react';
import { Avatar } from '@lec-space/ui/avatar';
import { Button } from '@lec-space/ui/plain-button';
import { Empty } from '@lec-space/ui/empty';
import { Tag } from '@lec-space/ui/tag';
import { ChevronRight } from 'lucide-react';
import { formatReadableDuration, type TeamWeeklyRankingItem } from '@shared/punch';
import { TitleBadgeList } from '@/components/TitleBadge';
import styles from './PunchStudio.module.css';

export function StudioRankingList({
  visibleRanking,
  rankFilter,
  rankGradeFilter,
  isMemberActive,
  onSelect,
}: {
  visibleRanking: TeamWeeklyRankingItem[];
  rankFilter: 'all' | 'qualified';
  rankGradeFilter: string;
  isMemberActive: (member: { username?: string | null; name?: string | null; realName?: string; displayName?: string }) => boolean;
  onSelect: (item: TeamWeeklyRankingItem, rankNo: number) => void;
}): JSX.Element {
    if (visibleRanking.length === 0) {
      const resolveEmptyTitle = () => {
        if (rankFilter === 'qualified') {
          if (rankGradeFilter === 'all') {
            return '本周暂无达标成员';
          }
          return '该年级本周暂无达标成员';
        }
        return '暂无本周排行数据';
      };
      return <Empty
        title={
          resolveEmptyTitle()
        }
        description={
          rankFilter === 'qualified'
            ? '切换到「全部」或「全部年级」查看其他成员的累计时长'
            : '登录后将自动同步团队本周专注排行'
        }
      />;
    }
    return <ol className={styles.rankList}>
      {visibleRanking.map((item, idx) => {
        const rankNo = rankGradeFilter === 'all' ? (item.rank ?? idx + 1) : idx + 1;
        const online = isMemberActive(item);
        const resolveRankMedalClass = () => {
          if (rankNo === 1) {
            return styles.rankGold;
          }
          if (rankNo === 2) {
            return styles.rankSilver;
          }
          if (rankNo === 3) {
            return styles.rankBronze;
          }
          return '';
        };
        const rankMedalClass = resolveRankMedalClass();
        return (
          <li key={item.userId} className={styles.rankItem}>
            <Button variant="ghost" size="sm"
              type="button"
              className={styles.rankRowBtn}
              onClick={() => onSelect(item, rankNo)}
            >
              <span className={`${styles.rankIndex} ${rankMedalClass}`}>{rankNo}</span>
              <span className={styles.avatarAnchor}>
                <Avatar src={item.avatar} alt={item.realName || item.displayName}
                  fallback={Array.from(item.realName || item.displayName)[0]} size="sm" />
                {online && <span className={styles.onlineDotSm} title="正在工作室专注中" />}
              </span>
              <strong className={styles.rankName}>{item.displayName}</strong>
              <span className={styles.rankDuration}>{formatReadableDuration(item.totalDurationSeconds)}</span>
              <ChevronRight size={13} className={styles.rowChevron} />
              {(item.teamName || item.titles?.length || item.qualified) ? (
                <span className={styles.rankDetails}>
                  {item.teamName && <span className={styles.rankTeamInline}>{item.teamName}</span>}
                  <TitleBadgeList titles={item.titles} size="xs" maxVisible={1} overflowPopover />
                  {item.qualified && <Tag size="sm" tone="success">达标</Tag>}
                </span>
              ) : null}
            </Button>
          </li>
        );
      })}
    </ol>;
}
