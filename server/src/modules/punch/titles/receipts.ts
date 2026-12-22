import { CardAlignment } from '../../../common/business-enums.js';
import type {
  TitleEngineAngelDevilEvent,
  TitleEngineCardInteraction,
  TitleEngineGambleEvent,
} from './types.js';

const NEGATIVE_CARD_NAMES = new Set([
  '减时长',
  '顺手牵羊',
  '乐不思蜀',
  '铁索连环',
  '雷电',
  '兵粮寸断',
  '南蛮入侵',
  '红桃 K',
  '万箭穿心',
  '跟你爆了',
]);

/** 将一条卡牌回执解析为跨人正/负面交互事件列表（用于「吕洞宾」「龙王」称号判定）。 */
export function extractCardInteractionsFromReceipt(receipt: {
  actorId?: string;
  at?: string;
  result?: Record<string, unknown> | null;
  gift?: Record<string, unknown> | null;
}): TitleEngineCardInteraction[] {
  const actorId = receipt.actorId;
  if (!actorId || !receipt.at) return [];
  const atMs = Date.parse(receipt.at);
  if (Number.isNaN(atMs)) return [];

  const events: TitleEngineCardInteraction[] = [];
  const giftRecipientId =
    receipt.gift && typeof receipt.gift.recipientId === 'string'
      ? receipt.gift.recipientId
      : undefined;
  if (giftRecipientId && giftRecipientId !== actorId) {
    events.push({
      actorId,
      targetId: giftRecipientId,
      polarity: 'positive',
      atMs,
      applied: true,
    });
  }

  const result = receipt.result as
    | {
        action?: string;
        actionCard?: { name?: string };
        copiedCard?: { name?: string };
        effects?: Array<{
          target?: { id?: string };
          kind?: string;
          deltaSeconds?: number;
          outcome?: string;
        }>;
      }
    | undefined
    | null;

  if (!result || result.action !== 'use' || !Array.isArray(result.effects)) {
    return events;
  }

  const originalCardName = result.actionCard?.name ?? '';
  const cardName = originalCardName === '复制卡'
    ? result.copiedCard?.name ?? originalCardName
    : originalCardName;
  for (const effect of result.effects) {
    // 跳过判定过程日志（如「雷电」命中前生成的 judgement 项），避免被无懈可击阻挡/反弹时误判为负面效果已生效
    if (effect.kind === 'judgement') continue;
    const targetId = effect.target?.id;
    if (!targetId || targetId === actorId) continue;

    if (effect.kind === 'time') {
      const delta = effect.deltaSeconds ?? 0;
      if (delta > 0) {
        events.push({
          actorId,
          targetId,
          polarity: 'positive',
          atMs,
          applied: effect.outcome === 'applied',
        });
        continue;
      }
      if (delta < 0) {
        events.push({
          actorId,
          targetId,
          polarity: 'negative',
          atMs,
          applied: effect.outcome === 'applied',
        });
        continue;
      }
    }

    if (cardName === '五谷丰登' && effect.outcome === 'applied') {
      events.push({ actorId, targetId, polarity: 'positive', atMs, applied: true });
      continue;
    }

    if (NEGATIVE_CARD_NAMES.has(cardName)) {
      events.push({
        actorId,
        targetId,
        polarity: 'negative',
        atMs,
        applied: effect.outcome === 'applied',
      });
    }
  }

  return events;
}

/** 从一条卡牌回执中提取「我赌你的枪里没有子弹」使用胜负事件（用于「赌王」「求求你戒赌吧」）。 */
export function extractGambleEventFromReceipt(receipt: {
  actorId?: string;
  at?: string;
  result?: Record<string, unknown> | null;
}): { actorId: string; event: TitleEngineGambleEvent } | null {
  const actorId = receipt.actorId;
  if (!actorId || !receipt.at) return null;
  const atMs = Date.parse(receipt.at);
  if (Number.isNaN(atMs)) return null;

  const result = receipt.result as
    | {
        action?: string;
        actionCard?: { id?: string; name?: string };
        effects?: Array<{
          kind?: string;
          deltaSeconds?: number;
          detail?: string;
        }>;
      }
    | undefined
    | null;

  if (!result || result.action !== 'use') return null;
  const cardId = result.actionCard?.id ?? '';
  const cardName = result.actionCard?.name ?? '';
  const isGambleCard =
    cardName === '我赌你的枪里没有子弹' || cardId === 'n-gamble' || cardId === 'card-03';
  if (!isGambleCard) return null;

  const effects = Array.isArray(result.effects) ? result.effects : [];
  const judgement = effects.find((e) => e.kind === 'judgement');
  let won: boolean | null = null;
  if (judgement?.detail) {
    if (judgement.detail.includes('幸运')) won = true;
    else if (judgement.detail.includes('不利')) won = false;
  }
  if (won === null) {
    const timeEff = effects.find((e) => e.kind === 'time');
    if (timeEff && typeof timeEff.deltaSeconds === 'number') {
      won = timeEff.deltaSeconds > 0;
    }
  }
  if (won === null) return null;
  return { actorId, event: { atMs, won } };
}

/** 从真实生效的时长变化中提取「天使卡」或「万箭穿心」的有效发动事件。 */
export function extractAngelDevilEventFromReceipt(receipt: {
  receiptKey: string;
  actorId?: string;
  at?: string;
  result?: Record<string, unknown> | null;
}): TitleEngineAngelDevilEvent | null {
  const { receiptKey, actorId, at } = receipt;
  if (!receiptKey || !actorId || !at) return null;
  const atMs = Date.parse(at);
  if (Number.isNaN(atMs)) return null;

  const result = receipt.result as
    | {
        action?: string;
        actionCard?: { id?: string; name?: string };
        copiedCard?: unknown;
        effects?: Array<{
          target?: { id?: string };
          actualTarget?: { id?: string };
          kind?: string;
          outcome?: string;
          deltaSeconds?: number;
        }>;
      }
    | undefined
    | null;
  if (result?.action !== 'use' || result.copiedCard !== undefined) return null;

  const { id, name } = result.actionCard ?? {};
  if (id === 'sr-copy' || id === 'card-25' || name === '复制卡') return null;
  const isAngel = id === 'sr-angel' || id === 'card-12' || name === '天使卡';
  const isDevil = id === 'ssr-arrows' || id === 'card-21' || name === '万箭穿心';
  if ((!isAngel && !isDevil) || !Array.isArray(result.effects)) return null;

  const affected = new Set<string>();
  for (const effect of result.effects) {
    if (effect.kind !== 'time' || effect.outcome !== 'applied') continue;
    const delta = effect.deltaSeconds ?? 0;
    if (isAngel) {
      if (delta > 0 && effect.target?.id) affected.add(effect.target.id);
    } else {
      const targetId = effect.actualTarget?.id ?? effect.target?.id;
      if (delta < 0 && targetId && targetId !== actorId) affected.add(targetId);
    }
  }

  if (affected.size === 0) return null;
  return { receiptKey, kind: isAngel ? CardAlignment.Angel : CardAlignment.Devil, atMs, affectedCount: affected.size };
}

/** 判断一条抽卡回执是否触发了 SSR 大保底（用于「自古枪兵幸运e」）。 */
export function hasSsrPityInReceipt(receipt: {
  actorId?: string;
  result?: Record<string, unknown> | null;
}): boolean {
  if (!receipt.actorId || !receipt.result) return false;
  const result = receipt.result as { action?: string; ssrPity?: boolean };
  return result.action === 'draw' && result.ssrPity === true;
}
