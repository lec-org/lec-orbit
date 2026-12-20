/** 工坊作品全员可见游玩统计、近 14 天趋势折线图、近 35 天热力图、防刷评分与「谁玩过」明细弹窗。 */
import { useEffect, useMemo, useState, type JSX } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { OrbitModalDialog } from '@/components/ui/OrbitModalDialog';
import { Empty } from '@lec-space/ui/empty';
import { Callout } from '@lec-space/ui/callout';
import { Textarea } from '@lec-space/ui/input';
import { Clock, MessageSquare, Users } from 'lucide-react';
import { formatReadableDuration } from '@shared/punch';
import {
  orbitServerApi,
  type MiniAppEngagementStats,
} from '@/services/orbitServerApi';
import { notifyToast } from '@/services/orbitToast';
import { LineChart } from '@lec-space/ui/charts/line';
import { HeatMap } from '@lec-space/ui/charts/heatmap';
import { Rating } from '@lec-space/ui/rating';
import { Statistic } from '@lec-space/ui/statistic';
import { SkeletonGroup, Skeleton } from '@lec-space/ui/skeleton';
import { engagementDays, heatLabels, weekdays } from './engagementData';
import styles from './MiniAppEngagementDialog.module.css';

/** 打开指定作品，并按入口选择游玩明细或评价。 */
export interface MiniAppEngagementTarget {
  appId: string;
  name: string;
  initialTab?: 'reviews' | 'players';
}

/** 由工坊页面持有打开状态，评分成功后刷新外部作品卡片。 */
interface MiniAppEngagementDialogProps {
  target: MiniAppEngagementTarget | null;
  onClose: () => void;
  onRated?: () => void;
}

function MiniAvatar({ src, name }: { src?: string; name: string }): JSX.Element {
  const [failed, setFailed] = useState(false);
  const initial = Array.from(name.trim())[0]?.toLocaleUpperCase() || '?';
  return (
    <span className={styles.avatar} aria-hidden="true">
      {src && !failed ? (
        <img src={src} alt="" className={styles.avatarImg} onError={() => setFailed(true)} />
      ) : (
        initial
      )}
    </span>
  );
}

const series = [
  { key: 'plays', label: '游玩局数', unit: '局', symbol: 'circle' },
  { key: 'uniquePlayers', label: '独立人数', unit: '人', symbol: 'square', dash: '6 4' },
] as const;
const columns = [
  { key: 'day', label: '日期' },
  ...series.map(({ key, label, unit }) => ({
    key, label: label + '（' + unit + '）', numeric: true,
    format: (value: unknown) => value == null ? '缺测' : String(value),
  })),
];

/** 两个时间窗独立判断是否有观测值，缺测日期可在等价数据表中逐项核对。 */
function EngagementCharts({ name, points }: { name: string; points: MiniAppEngagementStats['dailyTrend'] }) {
  const { heat, trend, weeks } = useMemo(() => engagementDays(points ?? []), [points]);
  const trendTitle = name + ' · 近 14 天游玩趋势';
  const heatTitle = name + ' · 近 35 天活跃热度';
  const renderPlayHeatmap = () => {
    if (heat.some((d) => d.plays !== null)) {
      return <HeatMap title={heatTitle} data={heat} xKey="weekday" yKey="week"
        xCategories={weekdays} yCategories={weeks} valueKey="plays" valueDomain={[0, heatLabels.length - 1]} renderer="svg"
        valueLabel="游玩局数" valueFormatter={(value) => value + ' 局'} showCellValues showLegend={false}
        xAxisLabel="星期" yAxisLabel="周起始日" dataTableColumns={[...columns, {
          key: 'level', label: '热度区间（局）', format: (value) => typeof value === 'number' ? heatLabels[value]! : '缺测',
        }]} showDataTableToggle
        summary={`${heat.every((d) => !d.plays) ? '已上报日期均为零局。' : ''}由浅至深：${heatLabels.join('、')} 局。空白表示缺测或在统计窗口之外。`} />;
    }
    return <Empty title={heatTitle} description="这段时间暂无每日活跃数据。" />;
  };
  const resolveEngagementCharts = () => {
    if (trend.some((d) => d.plays !== null)) {
      return <LineChart title={trendTitle} data={trend} xKey="day" series={series}
        unit="局 / 人" yAxisSide="right" zeroBaseline curve="linear" showSymbols enableDashChannel renderer="svg"
        summary={trend.some((d) => d.plays || d.uniquePlayers) ? undefined : '已上报日期的局数和人数均为零'}
        xAxisLabel="日期" yAxisLabel="局数 / 人数" dataTableColumns={columns} showDataTableToggle />;
    }
    return <Empty title={trendTitle} description="这段时间暂无每日游玩数据。" />;
  };
  return <div className={styles.chartsGrid}>
    {resolveEngagementCharts()}
    {renderPlayHeatmap()}
  </div>;
}

/** 按作品隔离异步状态，避免迟到的统计或评分结果覆盖另一部作品。 */
export function MiniAppEngagementDialog({ target, onClose, onRated }: MiniAppEngagementDialogProps): JSX.Element {
  return (
    <OrbitModalDialog
      open={Boolean(target)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="lg"
      title={target ? `《${target.name}》游玩数据与评分` : '游玩数据与评分'}
      description="所有成员都能查看游玩趋势和玩家名单。每玩完一局可获得 1 次评分机会，不叠加。"
      footer={
        <Button variant="secondary" size="sm" onClick={onClose}>
          关闭
        </Button>
      }
    >
      {target && <EngagementDetail key={target.appId} target={target} onRated={onRated} />}
    </OrbitModalDialog>
  );
}

/** 每个打开的作品独立持有统计请求、评分草稿和所选标签。 */
function EngagementDetail({ target, onRated }: {
  target: MiniAppEngagementTarget;
  onRated?: () => void;
}): JSX.Element {
  const [stats, setStats] = useState<MiniAppEngagementStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'players' | 'reviews'>('players');

  const [score, setScore] = useState<number>(5);
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadStats = async (appId: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await orbitServerApi.getMiniAppStats(appId);
      setStats(data);
      if (data.myRating) {
        setScore(data.myRating.score);
        setComment(data.myRating.comment);
      } else {
        setScore(5);
        setComment('');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取作品数据失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setTab(target.initialTab ?? 'players');
    void loadStats(target.appId);
  }, [target.appId, target.initialTab]);

  const handleSubmitRating = async () => {
    if (!stats || submitting) return;
    setSubmitting(true);
    try {
      await orbitServerApi.rateMiniApp(target.appId, {
        score,
        comment: comment.trim(),
      });
      notifyToast({
        tone: 'success',
        title: stats.myRating ? '评分已更新' : '评分已提交',
        description: `已为《${target.name}》给出 ${score} 星评价`,
      });
      await loadStats(target.appId);
      onRated?.();
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '提交评分失败',
        description: err instanceof Error ? err.message : '请稍后重试',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const canRateNow = Boolean(
    stats &&
      !stats.isOwner &&
      stats.myRatingChances > 0 &&
      stats.dailyRatingsRemaining > 0 &&
      stats.dailyAppRatingsRemaining > 0,
  );

  const resolveEngagementDetail = () => {
    if (loading && !stats) {
      return <SkeletonGroup label="正在加载游玩统计与评价"><Skeleton variant="text" lines={4} /><Skeleton height={180} /></SkeletonGroup>;
    }
    if (stats) {
      const renderEngagementTab = () => {
        if (tab === 'players') {
          if (stats.players.length === 0) {
            return <Empty title="暂无游玩记录" description="玩完一局后才会显示记录。" />;
          }
          return <ul className={styles.list}>
            {stats.players.map((p) => (
              <li key={p.userId} className={styles.row}>
                <MiniAvatar src={p.avatar} name={p.displayName} />
                <div className={styles.rowMain}>
                  <div className={styles.rowTop}>
                    <strong className={styles.rowName}>{p.displayName}</strong>
                    {p.enrollYear && <span className={styles.gradeTag}>{p.enrollYear}级</span>}
                    {p.score !== null && (
                      <span className={styles.starPill}>★ {p.score}</span>
                    )}
                  </div>
                  <div className={styles.rowSub}>
                    <span>玩了 {p.playCount} 局</span>
                    {p.totalDurationSeconds > 0 && (
                      <span>
                        <Clock size={10} /> {formatReadableDuration(p.totalDurationSeconds)}
                      </span>
                    )}
                    <span>最近：{new Date(p.lastPlayedAt).toLocaleString('zh-CN')}</span>
                  </div>
                  {p.comment && <p className={styles.rowComment}>“{p.comment}”</p>}
                </div>
              </li>
            ))}
          </ul>;
        }
        if (stats.reviews.length === 0) {
          return <Empty
            icon={<MessageSquare size={22} />}
            title="暂无评分与评价"
          />;
        }
        return <ul className={styles.list}>
          {stats.reviews.map((r) => (
            <li key={r.userId} className={styles.row}>
              <MiniAvatar src={r.avatar} name={r.displayName} />
              <div className={styles.rowMain}>
                <div className={styles.rowTop}>
                  <strong className={styles.rowName}>{r.displayName}</strong>
                  {r.enrollYear && <span className={styles.gradeTag}>{r.enrollYear}级</span>}
                  <span className={styles.starPill}>{'★'.repeat(r.score)}</span>
                  <span className={styles.timeText}>
                    {new Date(r.ratedAt).toLocaleDateString('zh-CN')}
                  </span>
                </div>
                {r.comment ? (
                  <p className={styles.rowComment}>{r.comment}</p>
                ) : (
                  <p className={styles.rowCommentMuted}>评分：{r.score} 星</p>
                )}
              </div>
            </li>
          ))}
        </ul>;
      };
      const renderRatingControls = () => {
        if (canRateNow) {
          return <>
            <Rating value={score} deselectable={false} onValueChange={(value) => { if (value !== null) setScore(value); }}
              aria-label="选择星级" getValueLabel={(value) => value + ' 星'} showValue />
            <Textarea aria-label="评价内容" maxLength={200}
              rows={2}
              placeholder="写下游玩感受或给作者的建议（选填，最多 200 字）"
              value={comment}
              onValueChange={setComment}
            />
            <div className={styles.rateFoot}>
              <span className={styles.rateTip}>
                提交后会用掉本次评分机会。每局最多评 1 次，同一作品每天最多评 {stats.dailyMaxRatingsPerApp} 次。
              </span>
              <Button
                variant="primary"
                size="sm"
                disabled={submitting}
                onClick={() => void handleSubmitRating()}
              >
                {stats.myRating ? '更新评分' : '提交评分'}
              </Button>
            </div>
          </>;
        }
        const getRatingHint = () => {
          if (stats.myRatingChances < 1) {
            return '玩完一局可获得 1 次评分机会。关闭应用时结算本局。';
          }
          if (stats.dailyRatingsRemaining <= 0) {
            return `你今天的评分次数已达上限（每天最多 ${stats.dailyMaxRatingsGlobal} 次），明天再来评价吧。`;
          }
          return `这部作品每天最多评 ${stats.dailyMaxRatingsPerApp} 次，你今天的次数已用完。`;
        };
        return <p className={styles.rateHint}>
          {getRatingHint()}
        </p>;
      };
      const resolveDescription = () => {
        if (stats.isOwner) {
          return '作品作者';
        }
        if (stats.myRatingChances > 0) {
          return '可评分 1 次';
        }
        return '暂无评分机会';
      };
      return <div className={styles.body}>
        <div className={styles.statGrid}>
          <Statistic label="综合评分" value={stats.avgRating?.toFixed(1) ?? '暂无'} />
          <Statistic label="评分人数" value={stats.ratingCount} suffix="人" />
          <Statistic label="游玩人数" value={stats.uniquePlayers} suffix="人" />
          <Statistic label="累计局数" value={stats.totalPlays} suffix="局" />
          <Statistic label="当前在玩" value={stats.activePlayers.length} suffix="人" />
          <Statistic label="我的记录" value={stats.myPlayCount} suffix="局"
            description={resolveDescription()} />
        </div>
        <EngagementCharts name={target.name} points={stats.dailyTrend} />

        {/* 评分面板（非作者展示） */}
        {!stats.isOwner && (
          <div className={styles.rateBox}>
            <div className={styles.rateHead}>
              <span className={styles.rateTitle}>
                {stats.myRating ? `我的评分（当前 ${stats.myRating.score} ★）` : '给这部作品打个分'}
              </span>
              <span className={styles.rateQuota}>
                评分机会：{stats.myRatingChances}/1 · 今日剩余 {stats.dailyRatingsRemaining}/
                {stats.dailyMaxRatingsGlobal}
              </span>
            </div>

            {renderRatingControls()}
          </div>
        )}

        {/* 全员可见：谁玩过明细 & 评价切换（紧凑左对齐胶囊，不拉满整行） */}
        <div className={styles.sectionTabBar} role="tablist" aria-label="游玩明细与评价切换">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'players'}
            className={`${styles.sectionTabBtn} ${tab === 'players' ? styles.sectionTabBtnActive : ''}`}
            onClick={() => setTab('players')}
          >
            <Users size={13} />
            <span>谁玩过</span>
            <span className={styles.sectionTabCount}>{stats.players.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'reviews'}
            className={`${styles.sectionTabBtn} ${tab === 'reviews' ? styles.sectionTabBtnActive : ''}`}
            onClick={() => setTab('reviews')}
          >
            <MessageSquare size={13} />
            <span>全部评价</span>
            <span className={styles.sectionTabCount}>{stats.reviews.length}</span>
          </button>
        </div>

        {renderEngagementTab()}
      </div>;
    }
    return null;
  };
  return (
    <>
      {error && <Callout tone="danger" action={<Button onClick={() => loadStats(target.appId)}>重试</Button>}>{error}</Callout>}

      {resolveEngagementDetail()}
    </>
  );
}
