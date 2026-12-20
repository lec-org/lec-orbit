import type { JSX } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { Card } from '@lec-space/ui/plain-card';
import { Empty } from '@lec-space/ui/empty';
import { Tag } from '@lec-space/ui/tag';
import { Callout } from '@lec-space/ui/callout';
import { Skeleton } from '@lec-space/ui/skeleton';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@lec-space/ui/table';
import { Award, Clock, TrendingUp, X } from 'lucide-react';
import type { AttendanceRecordItem, MyTitlesView } from '@shared/punch';
import { formatReadableDuration } from '@shared/punch';
import type { GrowthResult } from './growthData';
import { punchDay } from './growthData';
import { GrowthTitleCollection } from './GrowthTitleCollection';
import styles from './PunchGrowth.module.css';

export type GrowthDrawerKind = 'records' | 'titles' | 'history' | null;

type GrowthRowsState<T> = { result: GrowthResult<T>; retry: () => void };

/** 只在请求成功后显示空态；失败保留请求原因和重试入口。 */
export function Status({ result, retry }: { result: GrowthResult<unknown>; retry: () => void }) {
  if (result.state === 'error') return <Callout tone="danger" title="加载失败" action={<Button size="sm" onClick={retry}>重试</Button>}>{result.message}</Callout>;
  if (result.state === 'loading') return <Skeleton height={96} aria-label="正在加载" />;
  if (result.state === 'signed-out') return <Empty title="登录后查看" />;
  return <Empty title="暂无记录" />;
}

export function GrowthHistoryTable({ history, onOpenWeek }: {
  history: GrowthRowsState<any>;
  onOpenWeek: (week: string) => void;
}): JSX.Element {
    if (history.result.state !== 'ready' || !history.result.rows.length) {
      return <Status {...history} />;
    }
    return <Table compact aria-label="各周考核原始汇总"><TableHeader><TableRow><TableHead>考核周</TableHead><TableHead>实际 / 目标</TableHead><TableHead>结果</TableHead></TableRow></TableHeader>
      <TableBody>{history.result.rows.map(row => <TableRow key={row.weekKey}>
        <TableCell><Button size="sm" variant="ghost" onClick={() => onOpenWeek(row.weekKey)}>{row.weekKey}</Button></TableCell>
        <TableCell>{formatReadableDuration(row.totalDurationSeconds)} / {formatReadableDuration(row.weeklyGoalSeconds)}</TableCell>
        <TableCell><Tag tone={row.assessmentComplete ? 'success' : 'neutral'}>{row.assessmentComplete ? '达标' : '未达标'}</Tag></TableCell>
      </TableRow>)}</TableBody></Table>;
}

export function GrowthRecordsList({ detail, records: drawerRecords, recordFilterDate }: {
  detail: GrowthRowsState<AttendanceRecordItem>;
  records: AttendanceRecordItem[];
  recordFilterDate: string | null;
}): JSX.Element {
    if (detail.result.state !== 'ready') {
      return <Status {...detail} />;
    }
    if (drawerRecords.length === 0) {
      return <Empty
        title="暂无打卡记录"
        description={recordFilterDate ? '该日期下暂无签退记录' : '完成一次签退后将在此展示'}
      />;
    }
    return <ul className={styles.recordList}>
      {drawerRecords.map((item) => (
        <li key={item.id}><Card variant="muted" padding="none" className={styles.recordRow}>
          <div>
            <div className={styles.recordDate}>
              {punchDay(item.checkInTime)}
            </div>
            <div className={styles.recordTime}>
              {new Date(item.checkInTime).toLocaleTimeString('zh-CN', {
                timeZone: 'Asia/Shanghai',
                hour: '2-digit',
                minute: '2-digit',
              })}
              {' — '}
              {item.checkOutTime
                ? new Date(item.checkOutTime).toLocaleTimeString('zh-CN', {
                  timeZone: 'Asia/Shanghai',
                  hour: '2-digit',
                  minute: '2-digit',
                })
                : '进行中'}
            </div>
          </div>
          <span className={styles.durationPill}>
            {formatReadableDuration(item.durationSeconds)}
          </span>
        </Card></li>
      ))}
    </ul>;
}

export function GrowthDrawerPanel({
  drawer,
  recordFilterDate,
  recordWeek,
  myTitles,
  account,
  isTitleEligible,
  unlockedTitleCount,
  everAchievedTitleCount,
  totalTitleCount,
  equippingId,
  tierRulesOpen,
  setTierRulesOpen,
  setEquippingId,
  onEquipTitle,
  onSetTitleVisibility,
  onClearFilter,
  onClose,
  history,
  detail,
  drawerRecords,
  onOpenWeek,
}: {
  drawer: GrowthDrawerKind;
  recordFilterDate: string | null;
  recordWeek: string | null;
  myTitles: MyTitlesView | null;
  account: string | null;
  isTitleEligible: boolean;
  unlockedTitleCount: number;
  everAchievedTitleCount: number;
  totalTitleCount: number;
  equippingId: string | null;
  tierRulesOpen: boolean;
  setTierRulesOpen: (updater: (value: boolean) => boolean) => void;
  setEquippingId: (value: string | null) => void;
  onEquipTitle: (titleId: string | null) => Promise<void>;
  onSetTitleVisibility: (titleId: string, hidden: boolean) => Promise<void>;
  onClearFilter: () => void;
  onClose: () => void;
  history: GrowthRowsState<any>;
  detail: GrowthRowsState<AttendanceRecordItem>;
  drawerRecords: AttendanceRecordItem[];
  onOpenWeek: (week: string) => void;
}): JSX.Element {
  const resolveDetails = () => {
    if (recordWeek) {
      return `${recordWeek} 当周打卡`;
    }
    if (recordFilterDate) {
      return `${recordFilterDate} 打卡明细`;
    }
    return '全部打卡明细';
  };
  return (
    <>
          <div className={styles.drawerHead}>
            <div className={styles.drawerTitle}>
              {drawer === 'records' && (
                <>
                  <Clock size={15} />
                  <span>{resolveDetails()}</span>
                </>
              )}
              {drawer === 'titles' && (
                <>
                  <Award size={15} />
                  <span>工作室称号图鉴</span>
                </>
              )}
              {drawer === 'history' && (
                <>
                  <TrendingUp size={15} />
                  <span>历史周考核记录</span>
                </>
              )}
            </div>
            <div className={styles.drawerHeadRight}>
              {drawer === 'records' && (recordFilterDate || recordWeek) && (
                <Button variant="ghost" size="sm"
                  type="button"
                  className={styles.panelLink}
                  onClick={() => onClearFilter()}
                >
                  看全部
                </Button>
              )}
              {drawer === 'titles' && myTitles?.equippedTitleId && (
                <Button
                  variant="secondary"
                  size="sm"
                  aria-busy={equippingId === '__auto__'}
                  disabled={equippingId !== null}
                  onClick={async () => {
                    if (equippingId !== null) return;
                    setEquippingId('__auto__');
                    try {
                      await onEquipTitle(null);
                    } finally {
                      setEquippingId(null);
                    }
                  }}
                >
                  恢复自动
                </Button>
              )}
              <Button variant="ghost" size="sm"
                type="button"
                className={styles.drawerCloseBtn}
                aria-label="收起侧栏"
                onClick={() => onClose()}
              >
                <X size={15} />
              </Button>
            </div>
          </div>

          <div className={styles.drawerBody}>
            {drawer === 'records' && <GrowthRecordsList detail={detail} records={drawerRecords} recordFilterDate={recordFilterDate} />}

            {drawer === 'titles' && (
              <GrowthTitleCollection
                account={account}
                myTitles={myTitles}
                isTitleEligible={isTitleEligible}
                unlockedTitleCount={unlockedTitleCount}
                everAchievedTitleCount={everAchievedTitleCount}
                totalTitleCount={totalTitleCount}
                equippingId={equippingId}
                setEquippingId={setEquippingId}
                equipTitle={onEquipTitle}
                setTitleVisibility={onSetTitleVisibility}
                tierRulesOpen={tierRulesOpen}
                setTierRulesOpen={setTierRulesOpen}
              />
            )}

            {drawer === 'history' && <GrowthHistoryTable history={history} onOpenWeek={onOpenWeek} />}
          </div>
    </>
  );
}
