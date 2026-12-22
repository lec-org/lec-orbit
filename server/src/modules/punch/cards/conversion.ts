import type {
  BatchFuseAction,
  CardConversionAction,
  CardDefinition,
  GameActionResult,
  GameContext,
  GameState,
  SingleGameAction,
} from './types.js';
import {
  BATCH_FUSE_MAX_GROUPS,
  CARD_CONVERSION_RULES,
} from './constants.js';
import { CARD_CATALOG, getCard } from './catalog.js';
import { resolveConversionBoostTier } from './helpers.js';
import { bernoulliInt, pick } from './random.js';
import { receive, take } from './state.js';

function settleConversion(
  state: GameState,
  actorId: string,
  materials: CardDefinition[],
  pool: CardDefinition[],
  successRate: number,
  context: GameContext,
) {
  const fuse = materials.length === 2;
  const success = bernoulliInt(context, successRate, 100);
  const resolveRewards = () => {
    if (success) {
      return Array.from({ length: fuse ? 1 : 2 }, () => pick(pool, context));
    }
    return [];
  };
  const rewards = resolveRewards();
  const resolveRetained = () => {
    if (success) {
      return undefined;
    }
    if (fuse) {
      return pick(materials, context);
    }
    return materials[0];
  };
  const retained = resolveRetained();
  const consumedCardIds = materials.map((material) => material.id);
  if (retained) {
    state.members[actorId].inventory[retained.id] += 1;
    consumedCardIds.splice(consumedCardIds.indexOf(retained.id), 1);
  }
  for (const reward of rewards) receive(state, actorId, reward.id);

  return {
    rewards,
    retained,
    outcome: {
      success,
      successRate,
      consumedCardIds,
      ...(retained ? { retainedCardId: retained.id } : {}),
    },
  };
}

export function convertCards(
  state: GameState,
  actorId: string,
  mode: CardConversionAction,
  action: SingleGameAction,
  context: GameContext,
): GameActionResult {
  const card = getCard(action.cardId ?? '');
  const rule = CARD_CONVERSION_RULES[mode][card.rarity];
  const fuse = mode === 'fuse';
  const label = fuse ? '融卡' : '拆卡';
  if (!rule) throw new Error(`此品质的卡牌不能${label}`);

  const materials = [card];
  if (fuse) {
    const second = getCard(action.secondCardId ?? '');
    if (second.rarity !== card.rarity) throw new Error('融卡需要两张同品质卡牌');
    materials.push(second);
  }
  // 先拿齐材料。同名材料也必须实际持有两张，失败时再返还应保留的卡。
  for (const material of materials) take(state, actorId, material.id);

  const boostTier = resolveConversionBoostTier(action);
  const selectedTier = boostTier > 0 ? rule.boostTiers.find((item) => item.tier === boostTier) : undefined;
  const spentCoins = selectedTier?.cost ?? 0;
  const successRate = selectedTier?.rate ?? rule.baseRate;
  const pool = CARD_CATALOG.filter((item) => item.rarity === rule.outputRarity);
  const { rewards, retained, outcome } = settleConversion(state, actorId, materials, pool, successRate, context);

  return {
    message: retained
      ? `${label}失败，保留「${retained.name}」`
      : `${label}成功，获得 ${rewards.map((reward) => `「${reward.name}」`).join('、')}`,
    gainedCardIds: rewards.map((reward) => reward.id),
    spentCoins,
    affectedUserIds: [actorId],
    conversion: outcome,
  };
}

export function fuseBatch(
  state: GameState,
  actorId: string,
  action: BatchFuseAction,
  context: GameContext,
): GameActionResult {
  const { rarity, pairs } = action;
  if (pairs.length < 1 || pairs.length > BATCH_FUSE_MAX_GROUPS) {
    throw new Error(`批量融卡需要 1 至 ${BATCH_FUSE_MAX_GROUPS} 组材料`);
  }
  const rule = CARD_CONVERSION_RULES.fuse[rarity];
  if (!rule) throw new Error('此品质的卡牌不能融卡');

  const materials = pairs.map(({ cardId, secondCardId }) => [getCard(cardId), getCard(secondCardId)]);
  // 判定前拿齐整批材料，失败返还的卡不能用来补足后续组。
  for (const card of materials.flat()) {
    if (card.rarity !== rarity) throw new Error('批量融卡需要同品质卡牌');
    take(state, actorId, card.id);
  }

  const boostTier = resolveConversionBoostTier(action);
  const selectedTier = rule.boostTiers.find((item) => item.tier === boostTier);
  const successRate = selectedTier?.rate ?? rule.baseRate;
  const pool = CARD_CATALOG.filter((item) => item.rarity === rule.outputRarity);
  const groups = materials.map((pair) => {
    const { rewards, outcome } = settleConversion(state, actorId, pair, pool, successRate, context);
    return { ...outcome, ...(rewards[0] ? { gainedCardId: rewards[0].id } : {}) };
  });
  const gainedCardIds = groups.flatMap((group) => group.gainedCardId ? [group.gainedCardId] : []);
  const successCount = gainedCardIds.length;
  const failCount = groups.length - successCount;
  return {
    message: `批量融卡成功 ${successCount} 组，失败 ${failCount} 组`,
    gainedCardIds,
    spentCoins: (selectedTier?.cost ?? 0) * groups.length,
    affectedUserIds: [actorId],
    batchConversion: { rarity, outputRarity: rule.outputRarity, groups, successCount, failCount },
  };
}
