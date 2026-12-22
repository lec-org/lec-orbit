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



export type CardsTab = 'inventory' | 'catalog' | 'events';

export type RarityFilter = 'ALL' | CardRarity;

export const RARITY_LABEL: Record<CardRarity, string> = {
  SSR: 'SSR · 传说',
  SR: 'SR · 史诗',
  R: 'R · 稀有',
  N: 'N · 常规',
};

export const RARITY_ORDER: Record<CardRarity, number> = {
  SSR: 0,
  SR: 1,
  R: 2,
  N: 3,
};

export function handleMemberKeys(event: KeyboardEvent<HTMLDivElement>) {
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

export function CardArtwork({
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
