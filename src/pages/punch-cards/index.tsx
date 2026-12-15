import { GlassButton } from '@lec-space/ui/button';
import { Statistic } from '@lec-space/ui/statistic';
import { Progress, ProgressTrack, ProgressIndicator, Skeleton } from '@lec-space/ui/progress';
import { OrbitAlertDialog } from '@/components/ui';
/** 卡牌工坊：抽卡、卡池图鉴、背包操作与互动收件箱。 */
import { OrbitModalDialog } from '@/components/ui';
import { EconomyWalletDialog } from '@/components/EconomyWalletDialog';
import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { Card } from '@lec-space/ui/plain-card';
import { Empty } from '@lec-space/ui/empty';
import { Callout } from '@lec-space/ui/callout';
import { SegmentedControl } from '@lec-space/ui/segmented-control';
import { GlassTabs } from '@lec-space/ui/tabs';
import { Tag } from '@lec-space/ui/tag';
import { Gift, Shield, Sparkles, Wand2 } from 'lucide-react';
import type {
  CardCollectionItem,
  CardGameActionResponse,
  CardGameActionResult,
  CardRarity,
} from '@shared/punch';
import { formatReadableDuration, remainingExtraDraws } from '@shared/punch';
import { MemberCombobox, type MemberComboboxOption } from '@/components/MemberCombobox';
import { notifyToast } from '@/services/orbitToast';
import { punchApi } from '@/services/punchApi';
import { useOrbitStore } from '@/stores/useOrbitStore';
import { BatchFuseForm, CardConversionForm, CardConversionPending } from './CardConversionForm';
import { getCardConversionScope, useCardConversion } from './useCardConversion';
import styles from './PunchCards.module.css';

type CardsTab = 'inventory' | 'catalog' | 'events';
type RarityFilter = 'ALL' | CardRarity;

const RARITY_LABEL: Record<CardRarity, string> = {
  SSR: 'SSR · 传说',
  SR: 'SR · 史诗',
  R: 'R · 稀有',
  N: 'N · 常规',
};

const RARITY_ORDER: Record<CardRarity, number> = {
  SSR: 0,
  SR: 1,
  R: 2,
  N: 3,
};

function CardArtwork({
  cardId,
  unlocked,
  rarity,
  alt,
}: {
  cardId: string;
  unlocked: boolean;
  rarity: CardRarity;
  alt: string;
}): JSX.Element {
  const [src, setSrc] = useState<string | null>(() =>
    unlocked ? punchApi.getCachedCardArtUrl(cardId) : null,
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (!unlocked) return;
    const cached = punchApi.getCachedCardArtUrl(cardId);
    if (cached) {
      setSrc(cached);
      return;
    }
    const controller = new AbortController();
    void punchApi
      .fetchCardArtUrl(cardId, controller.signal)
      .then((url) => {
        if (url) setSrc(url);
        else setFailed(true);
      })
      .catch(() => setFailed(true));
    return () => controller.abort();
  }, [cardId, unlocked]);

  if (!unlocked) {
    return (
      <div className={`${styles.artPlaceholder} ${styles[`rarityBg${rarity}`]}`}>
        <Sparkles size={26} className={styles.lockedIcon} />
        <span className={styles.lockedText}>尚未发现</span>
      </div>
    );
  }

  const resolveCardArtwork = () => {
    if (src) {
      return <img
        src={src}
        alt={alt}
        className={styles.artImg}
        loading="lazy"
        onError={() => {
          setSrc(null);
          setFailed(true);
        }}
      />;
    }
    if (failed) {
      return <div className={styles.artPlaceholder}>
        <Sparkles size={24} className={styles.lockedIcon} />
        <span className={styles.lockedText}>{alt}</span>
      </div>;
    }
    return <div className={styles.artShimmer} />;
  };
  return (
    <div className={`${styles.artFrame} ${styles[`rarityBg${rarity}`]}`}>
      {resolveCardArtwork()}
    </div>
  );
}

export function PunchCardsPage(): JSX.Element {
  const auth = useOrbitStore((s) => s.auth);
  const game = useOrbitStore((s) => s.cardGame);
  const conversionScope = getCardConversionScope(auth, game);
  const error = useOrbitStore((s) => s.cardGameError);
  const studioMembers = useOrbitStore((s) => s.studioMembers);
  const setGame = useOrbitStore((s) => s.setCardGame);
  const refreshCardGame = useOrbitStore((s) => s.refreshCardGame);
  const setLoginModalOpen = useOrbitStore((s) => s.setLoginModalOpen);

  const [otherBusyAction, setBusyAction] = useState<string | null>(null);

  const [tab, setTab] = useState<CardsTab>('inventory');
  const [rarityFilter, setRarityFilter] = useState<RarityFilter>('ALL');

  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [batchFuseOpen, setBatchFuseOpen] = useState(false);
  const [actionMode, setActionMode] = useState<'use' | 'gift' | 'fuse' | 'split'>('use');
  const [confirmGift, setConfirmGift] = useState(false);
  const [targetId, setTargetId] = useState('');
  const [secondTargetId, setSecondTargetId] = useState('');
  const [copyCardId, setCopyCardId] = useState('');

  const [actionResult, setActionResult] = useState<CardGameActionResult | null>(null);
  const subject = auth.profile?.subject;
  const lastViewer = useRef({ subject, scope: conversionScope });
  useEffect(() => {
    const previous = lastViewer.current;
    const switchedAccount = previous.subject !== subject;
    if (switchedAccount || (previous.scope && conversionScope && previous.scope !== conversionScope)) {
      setSelectedCardId(null);
      setBatchFuseOpen(false);
      setActionResult(null);
    }
    lastViewer.current = { subject, scope: conversionScope ?? (switchedAccount ? undefined : previous.scope) };
  }, [subject, conversionScope]);

  const showConversionResult = useCallback((response: CardGameActionResponse) => {
    setGame(response.state);
    setSelectedCardId(null);
    setBatchFuseOpen(false);
    setActionResult(response.result);
  }, [setGame]);
  const conversion = useCardConversion(conversionScope, showConversionResult);
  const busyAction = otherBusyAction || (conversion.busy ? 'conversion' : null);

  useEffect(() => {
    if (!auth.authenticated) return;
    if (!game) {
      void refreshCardGame({ silent: false });
    }
  }, [auth.authenticated, game, refreshCardGame]);

  const cardById = useMemo(() => {
    const map = new Map<string, CardCollectionItem>();
    for (const item of game?.collection ?? []) {
      map.set(item.id, item);
    }
    return map;
  }, [game]);
  const selectedCard = selectedCardId ? cardById.get(selectedCardId) : undefined;
  const conversionMode = actionMode === 'fuse' || actionMode === 'split' ? actionMode : undefined;
  const conversionRules = tab === 'inventory' && conversion.ready ? game?.conversionRules : undefined;
  const conversionRule = selectedCard && conversionMode
    ? conversionRules?.[conversionMode][selectedCard.rarity]
    : undefined;
  const batchFuseMaxGroups = game?.batchFuseMaxGroups ?? 0;
  const batchFuseRules = conversionRules?.fuse;
  const showBatchFuse = Boolean(batchFuseRules && batchFuseMaxGroups > 0);

  /** 将卡牌玩家列表与 LecSSO 成员目录聚合，补充头像并确保优先展示真实姓名。 */
  const memberOptions = useMemo<MemberComboboxOption[]>(() => {
    const byHandle = new Map<string, { name?: string | null; avatar?: string | null }>();
    for (const m of studioMembers) {
      if (m.username) {
        byHandle.set(m.username.trim().toLowerCase(), { name: m.name, avatar: m.avatar });
      }
    }
    return (game?.players ?? []).map((p) => {
      const sso = p.username ? byHandle.get(p.username.trim().toLowerCase()) : undefined;
      return {
        id: p.id,
        name: sso?.name?.trim() || p.displayName,
        username: p.username,
        enrollYear: p.enrollYear,
        avatar: sso?.avatar ?? null,
      };
    });
  }, [game?.players, studioMembers]);

  const sortedCollection = useMemo(() => {
    const list = [...(game?.collection ?? [])];
    list.sort((a, b) => {
      const r = RARITY_ORDER[a.rarity] - RARITY_ORDER[b.rarity];
      if (r !== 0) return r;
      if (a.quantity !== b.quantity) return b.quantity - a.quantity;
      return a.id.localeCompare(b.id);
    });
    return list;
  }, [game]);

  const visibleCards = useMemo(() => {
    return sortedCollection.filter((item) => {
      if (tab === 'inventory' && item.quantity <= 0) return false;
      if (rarityFilter !== 'ALL' && item.rarity !== rarityFilter) return false;
      return true;
    });
  }, [sortedCollection, tab, rarityFilter]);

  const totalOwned = useMemo(
    () => (game?.collection ?? []).reduce((sum, item) => sum + item.quantity, 0),
    [game],
  );
  const discoveredCount = useMemo(
    () => (game?.collection ?? []).filter((item) => item.unlocked).length,
    [game],
  );

  const handleDraw = async (count: 1 | 10) => {
    if (busyAction) return;
    setBusyAction(`draw-${count}`);
    try {
      const res = await punchApi.performCardAction({
        requestKey: crypto.randomUUID(),
        action: 'draw',
        count,
      });
      setGame(res.state);
      setActionResult(res.result);
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: count === 10 ? '十连抽卡失败' : '单抽失败',
        description: err instanceof Error ? err.message : '请检查余额或网络后重试。',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const openCardModal = (card: CardCollectionItem) => {
    conversion.clearError();
    setSelectedCardId(card.id);
    setConfirmGift(false);
    setActionMode(card.usable !== false ? 'use' : 'gift');
    setTargetId('');
    setSecondTargetId('');
    setCopyCardId('');
    conversion.check();
  };

  const closeCardModal = () => {
    if (busyAction) return;
    conversion.clearError();
    setSelectedCardId(null);
  };

  const closeBatchFuse = () => {
    if (busyAction) return;
    conversion.clearError();
    setBatchFuseOpen(false);
  };

  const isCopyCardUse = actionMode === 'use' && Boolean(selectedCard?.requiresCopyCard);
  const selectedCopyCard = useMemo(
    () => (game?.copyableCards ?? []).find((c) => c.id === copyCardId) ?? null,
    [game?.copyableCards, copyCardId],
  );
  const effectiveTargetMode = isCopyCardUse
    ? (selectedCopyCard?.targetMode ?? 'none')
    : selectedCard?.targetMode;

  const handleExecuteCardAction = async () => {
    if (!selectedCard || busyAction || conversionMode) return;
    if (actionMode === 'gift' && !targetId) {
      notifyToast({ tone: 'error', title: '请选择受赠队友' });
      return;
    }
    if (isCopyCardUse && !copyCardId) {
      notifyToast({ tone: 'error', title: '请选择一张本周已结算的主动卡进行复制' });
      return;
    }
    if (
      actionMode === 'use' &&
      (effectiveTargetMode === 'other' ||
        effectiveTargetMode === 'self-or-other' ||
        effectiveTargetMode === 'recipient') &&
      !targetId
    ) {
      notifyToast({ tone: 'error', title: '请选择目标成员' });
      return;
    }
    if (actionMode === 'use' && effectiveTargetMode === 'two' && (!targetId || !secondTargetId)) {
      notifyToast({ tone: 'error', title: '请选择两名目标成员' });
      return;
    }

    setBusyAction(actionMode);
    try {
      const res = await punchApi.performCardAction({
        requestKey: crypto.randomUUID(),
        action: actionMode,
        cardId: selectedCard.id,
        targetId: targetId || undefined,
        secondTargetId: secondTargetId || undefined,
        copyCardId: isCopyCardUse ? copyCardId : undefined,
      });
      setGame(res.state);
      setSelectedCardId(null);
      setActionResult(res.result);
      notifyToast({
        tone: 'success',
        title: actionMode === 'gift' ? '已送出卡牌' : '卡牌发动成功',
        description: res.result.message,
      });
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: actionMode === 'gift' ? '赠送失败' : '使用卡牌失败',
        description: err instanceof Error ? err.message : '请稍后重试。',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleAckAllInbox = async () => {
    if (!game) return;
    const giftIds = (game.incomingGifts ?? []).map((g) => g.id);
    const defenseIds = (game.incomingDefenses ?? []).map((d) => d.id);
    const interactionIds = (game.incomingInteractions ?? []).map((i) => i.id);
    try {
      await Promise.all([
        punchApi.acknowledgeCardGifts(giftIds),
        punchApi.acknowledgeCardDefenses(defenseIds),
        punchApi.acknowledgeCardInteractions(interactionIds),
      ]);
      setGame({
        ...game,
        incomingGifts: [],
        incomingDefenses: [],
        incomingInteractions: [],
      });
      notifyToast({ tone: 'success', title: '已确认全部卡牌互动消息' });
    } catch (err) {
      notifyToast({
        tone: 'error',
        title: '确认失败',
        description: err instanceof Error ? err.message : '请稍后重试。',
      });
    }
  };

  const gainedCards = useMemo(() => {
    if (!actionResult) return [];
    if (actionResult.batchConversion) {
      return actionResult.batchConversion.groups.flatMap(({ gainedCard }) => gainedCard ? [gainedCard] : []);
    }
    const resolveIds = () => {
      if (actionResult.gainedCardIds?.length) {
        return actionResult.gainedCardIds;
      }
      if (actionResult.gainedCardId) {
        return [actionResult.gainedCardId];
      }
      return [];
    };
    const ids = resolveIds();
    return ids.map((id) => cardById.get(id)).filter((c): c is CardCollectionItem => Boolean(c));
  }, [actionResult, cardById]);
  const batchResult = actionResult?.batchConversion;
  const batchConsumed = new Map<string, number>();
  for (const group of batchResult?.groups ?? []) {
    for (const card of group.consumedCards) {
      batchConsumed.set(card.name, (batchConsumed.get(card.name) ?? 0) + 1);
    }
  }

  if (!auth.authenticated) {
    return (
      <div className={styles.page}>
        <Empty
          title="登录后开启卡牌工坊"
          description="登录后即可抽取、收集并向队友发动本周考勤卡牌。"
        >
          <Button variant="primary" onClick={() => setLoginModalOpen(true)}>
            立即登录
          </Button>
        </Empty>
      </div>
    );
  }

  const inboxCount =
    (game?.incomingGifts?.length ?? 0) +
    (game?.incomingDefenses?.length ?? 0) +
    (game?.incomingInteractions?.length ?? 0);

  const needsTarget =
    actionMode === 'gift' ||
    (actionMode === 'use' && effectiveTargetMode !== undefined && effectiveTargetMode !== 'none');

  const costPerDraw = game?.coinCostPerDraw ?? 60;
  const currency = '乐币';
  const freePool = (game?.freeRemaining ?? 0) + (game?.giftDraws ?? 0);
  const singlePaidDraws = Math.max(0, 1 - freePool);
  const tenPaidDraws = Math.max(0, 10 - freePool);
  const singleCost = singlePaidDraws * costPerDraw;
  const tenCost = tenPaidDraws * costPerDraw;
  const weeklyPaidUsed = game?.weeklyPaidDrawsUsed ?? 0;
  const weeklyPaidLimit = game?.weeklyPaidDrawsLimit ?? 20;
  const paidQuotaFull = weeklyPaidUsed >= weeklyPaidLimit;
  const starvedUntil = game?.statuses.starvedUntil;
  const starved = Boolean(starvedUntil && Date.parse(starvedUntil) > Date.now());
  const resolveCardConversionPendingLabel = () => {
    if (conversion.pending?.action === 'fuse-batch') {
      return '批量融卡';
    }
    if (conversion.pending?.action === 'fuse') {
      return '融卡';
    }
    return '拆卡';
  };
  const pendingRecovery = conversion.pending && (
    <CardConversionPending
      label={resolveCardConversionPendingLabel()}
      busy={Boolean(busyAction)}
      missing={conversion.missing}
      expired={conversion.expired}
      error={conversion.error}
      onCheck={conversion.check}
      onRetry={conversion.retry}
      onAbandon={conversion.abandon}
    />
  );

  const resolveDivClassName = () => {
    if (batchResult) {
      return styles.resultGridBatch;
    }
    if (actionResult?.conversion && gainedCards.length === 2) {
      return styles.resultGridPair;
    }
    if (gainedCards.length > 1) {
      return styles.resultGridTen;
    }
    return styles.resultSingleWrap;
  };
  const resolveOrbitModalDialogTitle = () => {
    if (batchResult) {
      return '批量融卡结果';
    }
    if (actionResult?.drawCount === 10) {
      return '十连抽卡结果';
    }
    if (actionResult?.action === 'fuse') {
      return '融卡结果';
    }
    if (actionResult?.action === 'split') {
      return '拆卡结果';
    }
    return '操作结果';
  };
  const resolveSize = () => {
    if (actionResult?.drawCount === 10) {
      return 'lg';
    }
    if (batchResult || gainedCards.length > 1) {
      return 'md';
    }
    return 'sm';
  };
  const renderCopyableCards = () => {
    if ((game?.copyableCards ?? []).length === 0) {
      return <Callout tone="info">本周暂未有已结算的可复制主动卡，待团队发动其他主动卡后即可复刻。</Callout>;
    }
    return <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
      <span style={{ fontSize: 12, fontWeight: 600, opacity: 0.8 }}>
        选择要复刻的本周已结算主动卡（效果减半，最多 +1h）
      </span>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {(game?.copyableCards ?? []).map((c) => (
          <Button
            key={c.id}
            variant={copyCardId === c.id ? 'primary' : 'default'}
            size="sm"
            onClick={() => {
              setCopyCardId(c.id);
              setTargetId('');
              setSecondTargetId('');
            }}
          >
            [{c.rarity}] {c.name}
          </Button>
        ))}
      </div>
      {selectedCopyCard && (
        <span style={{ fontSize: 12, opacity: 0.72 }}>{selectedCopyCard.effect}</span>
      )}
    </div>;
  };
  const resolvePunchCardsPage = () => {
    if (!game) return null;
    if (tab === 'events') {
      return <Card className={styles.eventsCard}>
        {game.events.length === 0 ? (
          <Empty title="本周暂无卡牌动态" description="抽到第一张卡牌或发动效果后会记录在这里。" />
        ) : (
          <div className={styles.eventList}>
            {game.events.map((ev) => (
              <div key={ev.id} className={styles.eventRow}>
                <span className={styles.eventMsg}>{ev.message}</span>
                <span className={styles.eventTime}>
                  {new Date(ev.at).toLocaleString('zh-CN', {
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
            ))}
          </div>
        )}
      </Card>;
    }
    if (visibleCards.length === 0) {
      return <Card>
        <Empty
          title={tab === 'inventory' ? '背包里还没有这类卡牌' : '暂无匹配图鉴'}
          description="点击上方「单抽一次」或「十连抽卡」试试手气吧。"
        />
      </Card>;
    }
    return <div className={styles.cardGrid}>
      {visibleCards.map((card) => (
        <Button
          key={card.id}
          type="button"
          className={`${styles.cardTile} ${styles[`rarityBorder${card.rarity}`]} ${
                    !card.unlocked ? styles.cardTileLocked : ''
            }`}
          disabled={!card.unlocked}
          onClick={() => openCardModal(card)}
        >
          <CardArtwork
            cardId={card.id}
            unlocked={card.unlocked}
            rarity={card.rarity}
            alt={card.name ?? card.id}
          />
          <div className={styles.cardMeta}>
            <div className={styles.cardMetaTop}>
              <span className={`${styles.rarityChip} ${styles[`rarityChip${card.rarity}`]}`}>
                {card.rarity}
              </span>
              {card.quantity > 0 && <span className={styles.qtyBadge}>×{card.quantity}</span>}
            </div>
            <div className={styles.cardName}>{card.unlocked ? card.name : '未解锁卡牌'}</div>
            <div className={styles.cardSummary}>
              {card.unlocked ? card.summary || card.effect || '点击查看详情' : '抽中后点亮图鉴'}
            </div>
          </div>
        </Button>
      ))}
    </div>;
  };
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>卡牌工坊</h1>
          <p className={styles.subtitle}>
            {game
              ? `当前周次 ${game.week} · 已收集 ${discoveredCount}/${game.collection.length} 种 · 背包持有 ${totalOwned} 张`
              : '同步 LecPunch 卡牌池、保底进度与队友互动'}
          </p>
        </div>
      </header>

      {error && <Callout tone="danger">{error}</Callout>}
      {!selectedCard && !(batchFuseOpen && showBatchFuse) && pendingRecovery && <Card>{pendingRecovery}</Card>}
      {!selectedCard && !conversion.ready && conversion.error && (
        <Callout tone="danger">{conversion.error}</Callout>
      )}

      {!game && !error && (
        <div className={styles.skeletonWrap} aria-busy="true">
          <Skeleton height={112} radius={16} />
          <div className={styles.cardGrid}>
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} height={260} radius={16} />
            ))}
          </div>
        </div>
      )}

      {game && (
        <>
          <Card className={styles.heroCard}>
            <div className={styles.heroStats}>
              <div className={styles.statBlock}>
                <Statistic label={'可用' + currency} value={game.points.balance} />
                {auth.authenticated && <EconomyWalletDialog />}
                <span className={styles.statHint}>
                  本周累计 {game.points.earned} · 已消费 {game.points.spent}
                </span>
              </div>
              <div className={styles.statBlock}>
                <Statistic label="额外抽卡次数" value={remainingExtraDraws(game)} suffix="次" />
                <span className={styles.freeAllowance}>本周免费剩余 {game.freeRemaining} 次</span>
                <span className={styles.statHint}>额外次数包含赠礼与付费额度</span>
              </div>
              <div className={styles.statBlock}>
                <span className={styles.statLabel}>保底进度</span>
                <div className={styles.pityRow}>
                  <Tag tone="brand">距 SR 还差 {game.pity.srRemaining} 抽</Tag>
                  <Tag tone="warning">距 SSR 还差 {game.pity.ssrRemaining} 抽</Tag>
                </div>
                <span className={styles.statHint}>
                  娱乐时长：{formatReadableDuration(game.entertainmentSeconds)}
                </span>
              </div>
            </div>

            <div className={styles.drawBar}>
              <div className={styles.drawActions}>
                <GlassButton
                  material="tinted"
                  iconPosition="start" icon={<Sparkles size={15} />}
                  aria-busy={busyAction === 'draw-1'}
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleDraw(1)}
                >
                  {singleCost === 0 ? '单抽一次（免费）' : `单抽一次（${singleCost} ${currency}）`}
                </GlassButton>
                <GlassButton
                  material="tinted"
                  iconPosition="start" icon={<Sparkles size={15} />}
                  aria-busy={busyAction === 'draw-10'}
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleDraw(10)}
                >
                  {tenCost === 0 ? '十连抽卡（免费）' : `十连抽卡（${tenCost} ${currency}）`}
                </GlassButton>
              </div>
              <div className={styles.drawRuleHint}>
                <span>
                  抽卡定价：<strong>{costPerDraw} {currency} / 抽</strong>（十连 {costPerDraw * 10} {currency}，优先消耗免费与赠礼次数；卡牌娱乐时长不产出{currency}）
                </span>
                <div className={styles.paidAllowance}>
                  <span className={paidQuotaFull ? styles.drawQuotaFull : undefined}>
                    本周付费额度：{weeklyPaidUsed}/{weeklyPaidLimit} 抽{paidQuotaFull ? '（已满额，下周一重置）' : ''}
                  </span>
                  {weeklyPaidLimit > 0 && (
                    <Progress tone="brand" value={weeklyPaidUsed} max={weeklyPaidLimit} aria-label="本周付费抽卡已用额度">
                      <ProgressTrack><ProgressIndicator /></ProgressTrack>
                    </Progress>
                  )}
                </div>
              </div>
            </div>
          </Card>

          {(game.statuses.acceleration ||
            game.statuses.immuneUntil ||
            game.statuses.lockedUntil ||
            game.statuses.starvedUntil ||
            game.statuses.capsuleStored ||
            game.statuses.teamAuraActive) && (
            <div className={styles.statusStrip}>
              {game.statuses.acceleration && <Tag tone="success">加速 Buff 生效中</Tag>}
              {game.statuses.immuneUntil && <Tag tone="brand">免疫护盾至 {game.statuses.immuneUntil}</Tag>}
              {game.statuses.lockedUntil && <Tag tone="warning">锁定状态至 {game.statuses.lockedUntil}</Tag>}
              {game.statuses.starvedUntil && <Tag tone="danger">饥饿状态至 {game.statuses.starvedUntil}</Tag>}
              {game.statuses.capsuleStored && <Tag tone="brand">时间胶囊已封存（下周返还 +1.5h）</Tag>}
              {game.statuses.teamAuraActive && (
                <Tag tone={game.statuses.teamAuraSettled ? 'success' : 'brand'}>
                  {game.statuses.teamAuraSettled ? '本年级团队光环已结算（全员 +30m）' : '本年级团队光环生效中（达 80% 自动发放）'}
                </Tag>
              )}
            </div>
          )}

          {inboxCount > 0 && (
            <Card className={styles.inboxCard}>
              <div className={styles.inboxHeader}>
                <div className={styles.inboxTitle}>
                  <Shield size={16} />
                  <span>收到 {inboxCount} 条新的卡牌互动</span>
                </div>
                <Button variant="primary" size="sm" onClick={() => void handleAckAllInbox()}>
                  全部确认
                </Button>
              </div>
              <div className={styles.inboxList}>
                {(game.incomingGifts ?? []).map((g) => (
                  <div key={g.id} className={styles.inboxItem}>
                    <Tag tone="success">赠卡</Tag>
                    <span>
                      <strong>{g.sender.displayName}</strong> 赠送了【{g.card.rarity} · {g.card.name}】
                    </span>
                  </div>
                ))}
                {(game.incomingDefenses ?? []).map((d) => (
                  <div key={d.id} className={styles.inboxItem}>
                    <Tag tone="brand">防御</Tag>
                    <span>
                      {d.events
                        .map(
                          (e) =>
                            `${e.attacker.displayName} 的「${e.attackCard.name}」被你的「${e.defenseCard.name}」${
                              e.outcome === 'reflected' ? '反弹' : '抵挡'
                            }`,
                        )
                        .join('；')}
                    </span>
                  </div>
                ))}
                {(game.incomingInteractions ?? []).map((i) => (
                  <div key={i.id} className={styles.inboxItem}>
                    <Tag tone="warning">互动</Tag>
                    <span>
                      <strong>{i.sender.displayName}</strong> 对你发动了【{i.card.rarity} · {i.card.name}】
                    </span>
                  </div>
                ))}
              </div>
            </Card>
          )}

          <div className={styles.toolbar}>
            <GlassTabs
              aria-label="卡牌工坊栏目"
              value={tab}
              onValueChange={(v) => setTab(v as CardsTab)}
              options={[
                { value: 'inventory', label: `我的背包 (${totalOwned})` },
                { value: 'catalog', label: `全部图鉴 (${discoveredCount}/${game.collection.length})` },
                { value: 'events', label: `近期动态 (${game.events.length})` },
              ]}
            />
            {tab !== 'events' && (
              <div className={styles.batchFuseToolbar}>
                <SegmentedControl
                  value={rarityFilter}
                  onValueChange={(v) => setRarityFilter(v as RarityFilter)}
                  options={[
                    { value: 'ALL', label: '全部' },
                    { value: 'SSR', label: 'SSR' },
                    { value: 'SR', label: 'SR' },
                    { value: 'R', label: 'R' },
                    { value: 'N', label: 'N' },
                  ]}
                />
                {showBatchFuse && (
                  <GlassButton
                    material="tinted"
                    size="sm"
                    disabled={Boolean(busyAction || conversion.pending)}
                    onClick={() => {
                      conversion.clearError();
                      setBatchFuseOpen(true);
                    }}
                  >
                    批量融卡
                  </GlassButton>
                )}
              </div>
            )}
          </div>

          {tab === 'catalog' && game.collection.length > 0 && (
            <Card>
              <Statistic
                label="图鉴发现进度"
                size="sm"
                value={discoveredCount}
                suffix={' / ' + game.collection.length}
              />
              <Progress value={discoveredCount} max={game.collection.length} aria-label="已发现的卡牌种类">
                <ProgressTrack>
                  <ProgressIndicator />
                </ProgressTrack>
              </Progress>
            </Card>
          )}

          {resolvePunchCardsPage()}
        </>
      )}

      {/* 卡牌详情与背包操作 */}
      <OrbitModalDialog
        open={Boolean(selectedCard)}
        transitionKey={actionMode}
        onOpenChange={(open) => { if (!open) closeCardModal(); }}
        dismissible={!busyAction}
        size="md"
        title={selectedCard ? `${selectedCard.name ?? selectedCard.id} · ${RARITY_LABEL[selectedCard.rarity]}` : '卡牌详情'}
        description={selectedCard?.type ? `类型：${selectedCard.type} · 当前持有 ×${selectedCard.quantity}` : undefined}
      >
        {selectedCard && (
          <div className={styles.detailModal}>
            <div className={styles.detailHero}>
              <div className={styles.detailArtWrap}>
                <CardArtwork
                  cardId={selectedCard.id}
                  unlocked={selectedCard.unlocked}
                  rarity={selectedCard.rarity}
                  alt={selectedCard.name ?? selectedCard.id}
                />
              </div>
              <div className={styles.detailBody}>
                {selectedCard.stat && <Tag tone="brand">{selectedCard.stat}</Tag>}
                <p className={styles.detailEffect}>{selectedCard.effect || selectedCard.summary}</p>
                {selectedCard.detail && <p className={styles.detailDesc}>{selectedCard.detail}</p>}
              </div>
            </div>

            {pendingRecovery}

            {selectedCard.quantity > 0 && (
              <div className={styles.detailActionsBox}>
                <SegmentedControl
                  value={actionMode}
                  onValueChange={(v) => {
                    if (busyAction || v === actionMode) return;
                    conversion.clearError();
                    setActionMode(v as typeof actionMode);
                    setTargetId('');
                    setSecondTargetId('');
                    setCopyCardId('');
                  }}
                  options={[
                    ...(selectedCard.usable !== false
                      ? [{ value: 'use', label: '使用卡牌' }]
                      : []),
                    { value: 'gift', label: '赠送给队友' },
                    ...(conversionRules?.fuse[selectedCard.rarity] ? [{ value: 'fuse', label: '融卡' }] : []),
                    ...(conversionRules?.split[selectedCard.rarity] ? [{ value: 'split', label: '拆卡' }] : []),
                  ]}
                />

                {conversionMode && conversionRule && game && !conversion.pending && (
                  <CardConversionForm
                    key={`${selectedCard.id}:${conversionMode}`}
                    mode={conversionMode}
                    card={selectedCard}
                    rule={conversionRule}
                    collection={sortedCollection}
                    balance={game.points.balance}
                    starved={starved}
                    busy={Boolean(busyAction)}
                    error={conversion.error}
                    onSubmit={conversion.submit}
                  />
                )}

                {isCopyCardUse && (
                  <div className={styles.selectRow}>
                    {renderCopyableCards()}
                  </div>
                )}

                {needsTarget && (
                  <div className={styles.selectRow}>
                    <MemberCombobox
                      label={actionMode === 'gift' ? '选择受赠队友' : '选择目标成员'}
                      placeholder="输入姓名、Handle 或届别搜索…"
                      value={targetId}
                      options={memberOptions}
                      onChange={setTargetId}
                    />
                    {actionMode === 'use' && effectiveTargetMode === 'two' && (
                      <MemberCombobox
                        label="第二目标成员"
                        placeholder="搜索第二目标成员…"
                        value={secondTargetId}
                        options={memberOptions.filter((p) => p.id !== targetId)}
                        onChange={setSecondTargetId}
                      />
                    )}
                  </div>
                )}

                <OrbitAlertDialog open={confirmGift} onOpenChange={setConfirmGift} title="赠送卡牌"
                  description={`将「${selectedCard.name}」赠送给 ${memberOptions.find(member => member.id === targetId)?.name ?? targetId}，送出后无法收回。`}
                  confirmLabel="确认赠送" confirmVariant="primary" onConfirm={async () => { await handleExecuteCardAction(); setConfirmGift(false); }} />
                {!conversionMode && (
                  <div className={styles.detailFooter}>
                    <Button
                      variant="primary"
                      size="sm"
                      icon={actionMode === 'gift' ? <Gift size={14} /> : <Wand2 size={14} />}
                      aria-busy={Boolean(busyAction)} disabled={Boolean(busyAction)}
                      onClick={() => actionMode === 'gift' && targetId ? setConfirmGift(true) : void handleExecuteCardAction()}
                    >
                      {actionMode === 'gift' ? '确认赠送' : '发动卡牌'}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </OrbitModalDialog>

      <OrbitModalDialog
        open={batchFuseOpen && showBatchFuse}
        onOpenChange={(open) => { if (!open) closeBatchFuse(); }}
        dismissible={!busyAction}
        size="md"
        title="批量融卡"
      >
        {batchFuseOpen && game && batchFuseRules && batchFuseMaxGroups > 0 && (
          <>
            {pendingRecovery}
            <div hidden={Boolean(pendingRecovery)}>
              <BatchFuseForm
                rules={batchFuseRules}
                maxGroups={batchFuseMaxGroups}
                collection={game.collection}
                balance={game.points.balance}
                starved={starved}
                busy={Boolean(busyAction || conversion.pending)}
                error={conversion.error}
                onSubmit={conversion.submit}
              />
            </div>
          </>
        )}
      </OrbitModalDialog>

      {/* 抽卡 / 发动结果弹窗 */}
      <OrbitModalDialog
        open={Boolean(actionResult)}
        onOpenChange={(open) => !open && setActionResult(null)}
        size={resolveSize()}
        title={resolveOrbitModalDialogTitle()}
        description={batchResult
          ? `成功 ${batchResult.successCount} 组，失败 ${batchResult.failCount} 组`
          : actionResult?.message}
      >
        {actionResult && (
          <div className={styles.resultBody}>
            {gainedCards.length > 0 && (
              <div
                role="list"
                aria-label="获得的卡牌"
                className={
                  resolveDivClassName()
                }
              >
                {gainedCards.map((card, idx) => (
                  <div
                    key={`${card.id}-${idx}`}
                    role="listitem"
                    aria-label={card.name ?? card.id}
                    className={`${styles.resultCard} ${styles[`rarityBorder${card.rarity}`]}`}
                  >
                    <CardArtwork
                      cardId={card.id}
                      unlocked
                      rarity={card.rarity}
                      alt={card.name ?? card.id}
                    />
                    <div className={styles.resultCardMeta}>
                      <span className={`${styles.rarityChip} ${styles[`rarityChip${card.rarity}`]}`}>
                        {card.rarity}
                      </span>
                      <span className={styles.resultCardName}>{card.name}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {(batchResult || actionResult.conversion) && (
              <dl className={styles.conversionSummary}>
                <div>
                  <dt>消耗卡牌</dt>
                  <dd>{(batchResult
                    ? [...batchConsumed].map(([name, count]) => `${name} ×${count}`).join('、')
                    : actionResult.conversion?.consumedCards.map((card) => card.name).join('、')) || '无'}</dd>
                </div>
                <div>
                  <dt>消耗乐币</dt>
                  <dd>{actionResult.spentCoins ?? 0}</dd>
                </div>
              </dl>
            )}
            {actionResult.effects && actionResult.effects.length > 0 && (
              <div className={styles.effectList}>
                {actionResult.effects.map((ef, idx) => (
                  <div key={idx} className={styles.effectRow}>
                    <Tag tone={ef.outcome === 'applied' ? 'success' : 'warning'}>{ef.outcome}</Tag>
                    <span>
                      目标 <strong>{ef.actualTarget?.displayName ?? ef.target.displayName}</strong>
                      {ef.detail ? `：${ef.detail}` : ''}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className={styles.detailFooter}>
              <Button variant="primary" size="sm" onClick={() => setActionResult(null)}>
                {batchResult || actionResult.conversion ? '完成' : '太棒了'}
              </Button>
            </div>
          </div>
        )}
      </OrbitModalDialog>
    </div>
  );
}
