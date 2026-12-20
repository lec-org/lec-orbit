import { GlassButton } from '@lec-space/ui/button';
import { Statistic } from '@lec-space/ui/statistic';
import { Progress, ProgressTrack, ProgressIndicator, Skeleton } from '@lec-space/ui/progress';
import { OrbitAlertDialog } from '@/components/ui';
/** 卡牌工坊：抽卡、卡池图鉴、背包操作与互动收件箱。 */
import { OrbitModalDialog } from '@/components/ui';
import { EconomyWalletDialog } from '@/components/EconomyWalletDialog';
import { useCallback, useEffect, useMemo, useRef, useState, type JSX, type KeyboardEvent } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { Card } from '@lec-space/ui/plain-card';
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerHeader, DrawerTitle } from '@lec-space/ui/drawer';
import { Select } from '@lec-space/ui/plain-select';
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
import { CardActivityList } from './CardActivityList';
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

function handleMemberKeys(event: KeyboardEvent<HTMLDivElement>) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || input.ariaExpanded !== 'true' || event.nativeEvent.isComposing) return;
  if (event.key === 'Escape') {
    // 先由 MemberCombobox 收起候选，下次 Esc 再返回背包。
    event.preventDefault();
    event.stopPropagation();
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    requestAnimationFrame(() => {
      const id = input.getAttribute('aria-activedescendant');
      if (id) document.getElementById(id)?.scrollIntoView({ block: 'nearest' });
    });
  }
}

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


export function usePunchCardsPagePart1() {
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
  const [giftTargetId, setGiftTargetId] = useState('');
  const [useTargetId, setUseTargetId] = useState('');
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
      setConfirmGift(false);
      setBusyAction((busy) => busy === 'use' || busy === 'gift' ? null : busy);
      setBatchFuseOpen(false);
      setActionResult(null);
      lastViewer.current = { subject, scope: conversionScope };
    } else {
      // 同一账号刷新时 scope 可能短暂缺失，不中断当前操作。
      previous.scope ??= conversionScope;
    }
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
  const openCardDetails = (card: CardCollectionItem) => {
    conversion.clearError();
    setSelectedCardId(card.id);
    setConfirmGift(false);
    setActionMode(card.usable !== false ? 'use' : 'gift');
    setGiftTargetId('');
    setUseTargetId('');
    setSecondTargetId('');
    setCopyCardId('');
    conversion.check();
  };
  const closeCardDetails = () => {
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
  const needsTarget = actionMode === 'gift' ||
    (actionMode === 'use' && effectiveTargetMode !== undefined && effectiveTargetMode !== 'none');
  const needsSecondTarget = actionMode === 'use' && effectiveTargetMode === 'two';
  const viewerPlayer = memberOptions.find((member) => member.id === game?.viewerPlayerId);
  const eligibleMembers = !needsTarget || !viewerPlayer ? memberOptions : memberOptions.filter((member) => {
    if (actionMode === 'gift') return member.id !== viewerPlayer.id;
    return member.enrollYear === viewerPlayer.enrollYear &&
      (member.id !== viewerPlayer.id || needsSecondTarget || effectiveTargetMode === 'self-or-other');
  });
  const needsDonor = Boolean(viewerPlayer) && actionMode === 'use' && effectiveTargetMode === 'recipient';
  const insufficientTargets = needsTarget && eligibleMembers.length < (needsSecondTarget || needsDonor ? 2 : 1);
  const targetId = actionMode === 'gift' ? giftTargetId : useTargetId;
  const target = needsTarget ? eligibleMembers.find((member) => member.id === targetId) : undefined;
  const secondTarget = needsSecondTarget
    ? eligibleMembers.find((member) => member.id === secondTargetId && member.id !== targetId)
    : undefined;
  const canExecute = !insufficientTargets && (!isCopyCardUse || selectedCopyCard !== null) &&
    (!needsTarget || Boolean(target)) && (!needsSecondTarget || Boolean(secondTarget));
  const handleExecuteCardAction = async () => {
    if (!selectedCard || busyAction || conversionMode || !canExecute) return;
    const viewer = lastViewer.current;

    setBusyAction(actionMode);
    try {
      const res = await punchApi.performCardAction({
        requestKey: crypto.randomUUID(),
        action: actionMode,
        cardId: selectedCard.id,
        targetId: target?.id,
        secondTargetId: secondTarget?.id,
        copyCardId: isCopyCardUse ? copyCardId : undefined,
      });
      if (lastViewer.current !== viewer) return;
      setGame(res.state);
      setSelectedCardId(null);
      setActionResult(res.result);
      notifyToast({
        tone: 'success',
        title: actionMode === 'gift' ? '已送出卡牌' : '卡牌发动成功',
        description: res.result.message,
      });
    } catch (err) {
      if (lastViewer.current !== viewer) return;
      notifyToast({
        tone: 'error',
        title: actionMode === 'gift' ? '赠送失败' : '使用卡牌失败',
        description: err instanceof Error ? err.message : '请稍后重试。',
      });
    } finally {
      if (lastViewer.current === viewer) {
        setConfirmGift(false);
        setBusyAction(null);
      }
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
  const inboxCount =
    (game?.incomingGifts?.length ?? 0) +
    (game?.incomingDefenses?.length ?? 0) +
    (game?.incomingInteractions?.length ?? 0);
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
    return <div className={styles.selectField}>
      <span>复刻本周已结算的主动卡（效果减半，最多 +1h）</span>
      <Select
        fullWidth
        aria-label="选择复刻卡牌"
        placeholder="选择要复刻的主动卡"
        value={selectedCopyCard?.id ?? null}
        options={(game?.copyableCards ?? []).map((c) => ({ value: c.id, label: `[${c.rarity}] ${c.name}` }))}
        disabled={Boolean(busyAction)}
        onValueChange={(value) => {
          if (value === null || value === copyCardId) return;
          setCopyCardId(value);
          setUseTargetId('');
          setSecondTargetId('');
        }}
      />
      {selectedCopyCard && <span>{selectedCopyCard.effect}</span>}
    </div>;
  };
  const resolvePunchCardsPage = () => {
    if (!game) return null;
    if (tab === 'events') {
      return <CardActivityList events={game.events} collection={game.collection} />;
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
          onClick={() => openCardDetails(card)}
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
  return { auth, game, conversionScope, error, studioMembers, setGame, refreshCardGame, setLoginModalOpen, otherBusyAction, setBusyAction, tab, setTab, rarityFilter, setRarityFilter, selectedCardId, setSelectedCardId, batchFuseOpen, setBatchFuseOpen, actionMode, setActionMode, confirmGift, setConfirmGift, giftTargetId, setGiftTargetId, useTargetId, setUseTargetId, secondTargetId, setSecondTargetId, copyCardId, setCopyCardId, actionResult, setActionResult, subject, lastViewer, showConversionResult, conversion, busyAction, cardById, selectedCard, conversionMode, conversionRules, conversionRule, batchFuseMaxGroups, batchFuseRules, showBatchFuse, memberOptions, sortedCollection, visibleCards, totalOwned, discoveredCount, handleDraw, openCardDetails, closeCardDetails, closeBatchFuse, isCopyCardUse, selectedCopyCard, effectiveTargetMode, needsTarget, needsSecondTarget, viewerPlayer, eligibleMembers, needsDonor, insufficientTargets, targetId, target, secondTarget, canExecute, handleExecuteCardAction, handleAckAllInbox, gainedCards, batchResult, batchConsumed, inboxCount, costPerDraw, currency, freePool, singlePaidDraws, tenPaidDraws, singleCost, tenCost, weeklyPaidUsed, weeklyPaidLimit, paidQuotaFull, starvedUntil, starved, resolveCardConversionPendingLabel, pendingRecovery, resolveDivClassName, resolveOrbitModalDialogTitle, resolveSize, renderCopyableCards, resolvePunchCardsPage };
}
