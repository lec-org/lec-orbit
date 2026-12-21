import { GlassButton } from '@lec-space/ui/button';
import { OrbitAlertDialog } from '@/components/ui/OrbitAlertDialog';
import { useState } from 'react';
import { Button } from '@lec-space/ui/plain-button';
import { Callout } from '@lec-space/ui/callout';
import { Select } from '@lec-space/ui/plain-select';
import { Coins } from 'lucide-react';
import type {
  CardBatchFuseRarity,
  CardCollectionItem,
  CardConversionAction,
  CardConversionBoostTier,
  CardConversionPair,
  CardConversionRule,
} from '@shared/punch';
import type { CardConversionDraft } from './useCardConversion';
import styles from './PunchCards.module.css';

interface CardConversionFormProps {
  mode: CardConversionAction;
  card: CardCollectionItem;
  rule: CardConversionRule;
  collection: CardCollectionItem[];
  balance: number;
  starved: boolean;
  busy: boolean;
  error: string;
  onSubmit: (input: CardConversionDraft) => void;
}

const TIER_LABELS: Record<CardConversionBoostTier, string> = {
  0: '免费',
  1: '一档',
  2: '二档',
  3: '三档',
};

interface ConversionTierOption {
  tier: CardConversionBoostTier;
  cost: number;
  rate: number;
}

function conversionTierOptions(rule: CardConversionRule): ConversionTierOption[] {
  const paidTiers = rule.boostTiers?.length
    ? rule.boostTiers
    : [{ tier: 1 as const, cost: rule.boostCost, rate: rule.boostedRate }];
  return [{ tier: 0, cost: 0, rate: rule.baseRate }, ...paidTiers];
}

function ConversionBoostTiers({ options, activeTier, balance, busy, groups, onChange }: {
  options: ConversionTierOption[];
  activeTier: CardConversionBoostTier;
  balance: number;
  busy: boolean;
  groups?: number;
  onChange: (tier: CardConversionBoostTier) => void;
}) {
  return (
    <div className={styles.conversionTierSection}>
      <div className={styles.conversionTierHeader}>
        <Coins size={16} aria-hidden="true" />
        <strong>乐币加成档位</strong>
        <small>可用 {balance} 乐币</small>
      </div>
      <div
        className={`${styles.conversionTierGrid} ${groups !== undefined ? styles.conversionTierGridBatch : ''}`}
        role="radiogroup"
        aria-label="乐币加成档位"
      >
        {options.map((option) => {
          const selected = option.tier === activeTier;
          const total = option.cost * (groups ?? 1);
          const resolveConversionBoostTiers = () => {
            if (groups === undefined) {
              if (option.cost === 0) {
                return '免费';
              }
              return `${option.cost} 乐币`;
            }
            return `${option.cost} 乐币/组 · 共 ${total} 乐币`;
          };
          return (
            <Button
              key={option.tier}
              type="button"
              role="radio"
              aria-checked={selected}
              className={`${styles.conversionTierBtn} ${selected ? styles.conversionTierBtnActive : ''}`}
              disabled={busy || (total > 0 && total > balance && (groups !== undefined || !selected))}
              onClick={() => onChange(option.tier)}
            >
              <span className={styles.conversionTierName}>{TIER_LABELS[option.tier]}</span>
              <strong className={styles.conversionTierRate}>{option.rate}%</strong>
              <small className={styles.conversionTierCost}>
                {resolveConversionBoostTiers()}
              </small>
            </Button>
          );
        })}
      </div>
    </div>
  );
}

export function CardConversionForm({
  mode,
  card,
  rule,
  collection,
  balance,
  starved,
  busy,
  error,
  onSubmit,
}: CardConversionFormProps) {
  const [secondCardId, setSecondCardId] = useState('');
  const [boostTier, setBoostTier] = useState<CardConversionBoostTier>(0);
  const fuse = mode === 'fuse';
  const label = fuse ? '融卡' : '拆卡';
  const materials = fuse
    ? collection
        .filter((item) => item.rarity === card.rarity && item.quantity > Number(item.id === card.id))
        .map((item) => ({
          value: item.id,
          label: `${item.name} ×${item.quantity - Number(item.id === card.id)}`,
        }))
    : [];

  const tierOptions = conversionTierOptions(rule);
  const activeOption = tierOptions.find((item) => item.tier === boostTier) ?? tierOptions[0];
  const selectedCost = activeOption.cost;
  const selectedRate = activeOption.rate;
  const insufficientBalance = selectedCost > 0 && balance < selectedCost;
  const canSubmit = !starved && (!fuse || materials.some((item) => item.value === secondCardId)) &&
    !insufficientBalance;

  return (
    <div className={styles.conversionForm}>
      {fuse && (
        <div className={styles.selectField}>
          <span>第二张材料</span>
          <Select
            fullWidth
            aria-label="第二张材料"
            value={secondCardId}
            placeholder={materials.length ? '选择同品质卡牌' : '还缺一张同品质卡牌'}
            options={materials}
            disabled={busy || materials.length === 0}
            onValueChange={(value) => { if (value !== null) setSecondCardId(value); }}
          />
        </div>
      )}

      <dl className={styles.conversionSummary}>
        <div>
          <dt>成功后获得</dt>
          <dd><span className={`${styles.rarityChip} ${styles[`rarityChip${rule.outputRarity}`]}`}>{rule.outputRarity}</span> 随机 {fuse ? 1 : 2} 张</dd>
        </div>
        <div>
          <dt>本次成功率</dt>
          <dd>{selectedRate}%</dd>
        </div>
      </dl>

      <ConversionBoostTiers
        options={tierOptions}
        activeTier={activeOption.tier}
        balance={balance}
        busy={busy}
        onChange={setBoostTier}
      />

      <p className={styles.conversionNote}>
        {fuse ? '失败时随机保留一张材料，消耗另一张。' : '失败时保留原卡。'}
        {selectedCost > 0 ? '判定结束后，无论成败，都会扣除所选档位的加成费用。' : '本次免费。'}
      </p>
      {insufficientBalance && (
        <Callout tone="info">{TIER_LABELS[activeOption.tier]}加成需要 {selectedCost} 乐币，当前可用 {balance} 乐币。</Callout>
      )}
      {starved && <Callout tone="info">兵粮寸断期间无法融卡或拆卡。</Callout>}
      {error && <Callout tone="danger">{error}</Callout>}

      <div className={styles.detailFooter}>
        <GlassButton
          material="tinted"
          size="sm"
          aria-busy={busy}
          disabled={!canSubmit || busy}
          onClick={() => onSubmit({
            action: mode,
            cardId: card.id,
            ...(fuse ? { secondCardId } : {}),
            boost: activeOption.tier > 0,
            boostTier: activeOption.tier,
          })}
        >
          {`确认${label}${selectedCost > 0 ? ` · ${selectedCost} 乐币` : ''}`}
        </GlassButton>
      </div>
    </div>
  );
}

interface BatchFuseFormProps extends Omit<CardConversionFormProps, 'mode' | 'card' | 'rule'> {
  rules: Partial<Record<CardBatchFuseRarity, CardConversionRule>>;
  maxGroups: number;
}

const BATCH_FUSE_RARITIES: CardBatchFuseRarity[] = ['N', 'R', 'SR'];

export function BatchFuseForm({
  rules, maxGroups, collection, balance, starved, busy, error, onSubmit,
}: BatchFuseFormProps) {
  const choices = BATCH_FUSE_RARITIES.flatMap((rarity) => {
    const rule = rules[rarity];
    if (!rule) return [];
    const cards = collection.filter((card) => card.rarity === rarity && card.quantity > 0)
      .sort((a, b) => b.quantity - a.quantity || a.id.localeCompare(b.id));
    const total = cards.reduce((sum, card) => sum + card.quantity, 0);
    return [{ rarity, rule, cards, limit: Math.min(maxGroups, Math.floor(total / 2)) }];
  });
  const [rarity, setRarity] = useState<string>(choices.find((choice) => choice.limit > 0)?.rarity ?? choices[0]?.rarity ?? '');
  const [groupCount, setGroupCount] = useState(1);
  const [boostTier, setBoostTier] = useState<CardConversionBoostTier>(0);
  const selected = choices.find((choice) => choice.rarity === rarity);
  const limit = selected?.limit ?? 0;
  const count = Math.min(groupCount, limit);
  const tierOptions = selected ? conversionTierOptions(selected.rule) : [];
  const activeOption = tierOptions.find((option) => option.tier === boostTier) ?? tierOptions[0];
  const totalCost = (activeOption?.cost ?? 0) * count;
  const insufficientBalance = totalCost > 0 && totalCost > balance;
  const materialIds: string[] = [];
  const materials: { id: string; name: string; quantity: number }[] = [];
  for (const card of selected?.cards ?? []) {
    const quantity = Math.min(card.quantity, count * 2 - materialIds.length);
    if (quantity === 0) break;
    materials.push({ id: card.id, name: card.name ?? card.id, quantity });
    materialIds.push(...Array<string>(quantity).fill(card.id));
  }
  const pairs: CardConversionPair[] = [];
  for (let i = 0; i < materialIds.length; i += 2) {
    pairs.push({ cardId: materialIds[i], secondCardId: materialIds[i + 1] });
  }

  const resolveBatchFuseForm = () => {
    if (selected && activeOption && count > 0) {
      return <>
        <div>
          <strong>投入材料</strong>
          <ul className={styles.batchFuseMaterials}>
            {materials.map((card) => <li key={card.id}>{card.name} ×{card.quantity}</li>)}
          </ul>
        </div>
        <p className={styles.conversionNote}>优先使用背包里数量最多的卡牌。每组融卡失败时，随机返还一张材料，消耗另一张。</p>
        <dl className={styles.conversionSummary}>
          <div><dt>单组成功率</dt><dd>{activeOption.rate}%</dd></div>
          <div>
            <dt>预计产出</dt>
            <dd>至少一组成功时，随机获得 {count === 1 ? '1' : `1～${count}`} 张 {selected.rule.outputRarity} 卡牌</dd>
          </div>
          <div><dt>总费用</dt><dd>{totalCost} 乐币</dd></div>
        </dl>
        <ConversionBoostTiers
          options={tierOptions}
          activeTier={activeOption.tier}
          balance={balance}
          busy={busy}
          groups={count}
          onChange={setBoostTier}
        />
        {totalCost > 0 && <p className={styles.conversionNote}>总费用按投入组数计算，失败组也扣费。</p>}
      </>;
    }
    return <Callout tone="info">至少需要两张同品质卡牌才能融卡。</Callout>;
  };
  return (
    <div className={styles.conversionForm}>
      <div className={styles.batchFuseFields}>
        <div className={styles.selectField}>
          <span>材料品质</span>
          <Select
            aria-label="材料品质"
            value={rarity}
            options={choices.map(({ rarity }) => ({ value: rarity, label: rarity }))}
            disabled={busy}
            onValueChange={(value) => {
              if (value === null) return;
              setRarity(value);
              setGroupCount(1);
              setBoostTier(0);
            }}
          />
        </div>
        <div className={styles.selectField}>
          <div id="batch-fuse-count-label">组数</div>
          <div className={styles.batchFuseStepper} role="group" aria-labelledby="batch-fuse-count-label">
            <Button variant="default" size="sm" aria-label="减少一组" disabled={busy || count <= 1} onClick={() => setGroupCount(count - 1)}>−</Button>
            <output>{count} / {limit} 组</output>
            <Button variant="default" size="sm" aria-label="增加一组" disabled={busy || count >= limit} onClick={() => setGroupCount(count + 1)}>+</Button>
            <Button variant="default" size="sm" disabled={busy || count >= limit} onClick={() => setGroupCount(limit)}>最大</Button>
          </div>
        </div>
      </div>
      {resolveBatchFuseForm()}
      {insufficientBalance && <Callout tone="info">乐币不足，可以选择免费档位。</Callout>}
      {starved && <Callout tone="info">兵粮寸断期间无法融卡。</Callout>}
      {error && <Callout tone="danger">{error}</Callout>}
      <div className={styles.detailFooter}>
        <GlassButton
          material="tinted"
          size="sm"
          aria-busy={busy}
          disabled={busy || starved || count === 0 || insufficientBalance}
          onClick={() => {
            if (selected && activeOption) onSubmit({ action: 'fuse-batch', rarity: selected.rarity, pairs, boostTier: activeOption.tier });
          }}
        >
          确认批量融卡
        </GlassButton>
      </div>
    </div>
  );
}

interface CardConversionPendingProps {
  label: string;
  busy: boolean;
  missing: boolean;
  expired: boolean;
  error: string;
  onCheck: () => void;
  onRetry: () => void;
  onAbandon: () => void;
}

export function CardConversionPending({
  label, busy, missing, expired, error, onCheck, onRetry, onAbandon,
}: CardConversionPendingProps) {
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  return (
    <div className={styles.conversionForm}>
      <Callout tone="info">
        本次{label}的结果尚未确认。关闭面板、刷新页面或重启应用后，记录仍会保留。请先确认结果，再融卡、拆卡或批量融卡。
        {missing && (expired
          ? ' 已超过 24 小时，不能再重试。你仍可查询原回执或放弃待确认记录。'
          : ' 暂无回执，可以使用原编号重试结算。')}
      </Callout>
      {error && <Callout tone="danger">{error}</Callout>}
      <OrbitAlertDialog open={missing && confirmAbandon} onOpenChange={setConfirmAbandon}
        title="放弃待确认记录" description="如果这笔操作已开始结算，仍可能扣卡或扣费。放弃后，本机将无法再用原编号找回回执。"
        confirmLabel="确认放弃记录" onConfirm={onAbandon} />
        <div className={styles.conversionRecoveryActions}>
          <Button variant="default" size="sm" aria-busy={busy} disabled={busy} onClick={onCheck}>查询结果</Button>
          {missing && (
            <>
              {!expired && <Button variant="primary" size="sm" disabled={busy} onClick={onRetry}>重试结算</Button>}
              <Button variant="default" size="sm" disabled={busy} onClick={() => setConfirmAbandon(true)}>放弃待确认记录</Button>
            </>
          )}
        </div>
    </div>
  );
}
