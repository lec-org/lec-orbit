import type {
  CardDefinition,
  CardRarity,
  GameActionResult,
  GameContext,
  GameState,
  PlayerState,
  PlayerWeek,
  SingleGameAction,
} from './types.js';
import {
  CARD_DRAW_WEIGHT_TOTAL,
  CARD_PITY_LIMITS,
  COIN_COST_PER_DRAW,
  WEEKLY_FREE_DRAWS,
  rarityValue,
} from './constants.js';
import { CARD_CATALOG } from './catalog.js';
import { getEffectiveCardDrawWeights, getWeeklyPaidDrawLimitBreakdown } from './helpers.js';
import { bernoulliInt, nextInt, pick } from './random.js';
import { receive } from './state.js';

const DRAW_RARITY_ORDER: readonly CardRarity[] = ['N', 'R', 'SR', 'SSR'];

export function drawCard(
  context: GameContext,
  minimum: CardRarity = 'N',
  excludeMystery = false,
  pitySSR = 0,
): CardDefinition {
  const weights = getEffectiveCardDrawWeights(pitySSR);
  const roll = nextInt(context, CARD_DRAW_WEIGHT_TOTAL);
  let rarity: CardRarity = 'SSR';
  let cumulative = 0;
  for (const level of DRAW_RARITY_ORDER) {
    cumulative += weights[level];
    if (roll < cumulative) {
      rarity = level;
      break;
    }
  }
  if (rarityValue[rarity] < rarityValue[minimum]) rarity = minimum;
  return pick(
    CARD_CATALOG.filter((card) => card.rarity === rarity && (!excludeMystery || card.id !== 'r-mystery')),
    context,
  );
}



type DrawResultData = Pick<
  GameActionResult,
  'gainedCardIds' | 'drawAnimation' | 'ssrPity' | 'drawCount' | 'radianceCount' | 'paidDraws' | 'spentCoins'
>;

export function performDrawAction(params: {
  next: GameState;
  actorId: string;
  action: SingleGameAction;
  context: GameContext;
  week: PlayerWeek;
  member: PlayerState;
}): { gainedCardId: string | undefined; drawResult: DrawResultData } {
  const { next, actorId, action, context, week, member } = params;
  if ((week.starvedUntil ?? 0) > context.now) throw new Error('兵粮寸断期间不能获得新卡');
  const count = action.count ?? 1;
  const free = Math.min(count, Math.max(0, WEEKLY_FREE_DRAWS - week.freeUsed));
  const gifts = Math.min(count - free, week.bonusDraws);
  const paidDraws = count - free - gifts;
  const coinCost = paidDraws * COIN_COST_PER_DRAW;

  if (paidDraws > 0) {
    const weeklyPaidLimit = getWeeklyPaidDrawLimitBreakdown(next, context, actorId).totalLimit;
    const alreadyPaid = week.paidDrawsUsed ?? 0;
    const remainingPaidQuota = Math.max(0, weeklyPaidLimit - alreadyPaid);
    if (alreadyPaid + paidDraws > weeklyPaidLimit) {
      if (remainingPaidQuota === 0) {
        throw new Error(
          `本周付费抽卡已达上限（已用 ${alreadyPaid}/${weeklyPaidLimit} 抽），下周一零点重置`,
        );
      }
      throw new Error(
        `本周付费抽卡已达上限：本周还剩 ${remainingPaidQuota} 次付费额度（已用 ${alreadyPaid}/${weeklyPaidLimit} 抽），本次需付费 ${paidDraws} 抽，请改为单抽`,
      );
    }
    const balance = context.actorCoinBalance ?? 0;
    if (balance < coinCost) {
      throw new Error(
          `可用乐币不足：本次需付费 ${paidDraws} 抽（${COIN_COST_PER_DRAW} 乐币/抽，共需 ${coinCost} 乐币），当前仅剩 ${balance} 乐币`,
      );
    }
  }

  const rewards: CardDefinition[] = [];
  const initialPity = { sr: member.pitySR, ssr: member.pitySSR };
  let animation: NonNullable<GameActionResult['drawAnimation']> = 'blue';
  let hitPity = false;
  let radianceCount = 0;
  const animationRank = { blue: 0, purple: 1, gold: 2, radiance: 3 };

  for (let index = 0; index < count; index++) {
    if (week.freeUsed < WEEKLY_FREE_DRAWS) {
      week.freeUsed += 1;
    } else if (week.bonusDraws > 0) {
      week.bonusDraws -= 1;
    } else {
      week.paidDrawsUsed = (week.paidDrawsUsed ?? 0) + 1;
      week.spentCoins = (week.spentCoins ?? 0) + COIN_COST_PER_DRAW;
    }
    const ssrPity = member.pitySSR >= CARD_PITY_LIMITS.ssr - 1;
    const radiance = count === 10 && ssrPity && bernoulliInt(context, 30, 100);
    const ssrPool = CARD_CATALOG.filter((card) => card.rarity === 'SSR');
    const resolveCard = () => {
      if (ssrPity) {
        return pick(ssrPool, context);
      }
      return drawCard(
        context,
        member.pitySR >= CARD_PITY_LIMITS.sr - 1 ? 'SR' : 'N',
        false,
        member.pitySSR,
      );
    };
    const card = resolveCard();
    member.pitySSR = card.rarity === 'SSR' ? 0 : member.pitySSR + 1;
    member.pitySR = rarityValue[card.rarity] >= rarityValue.SR ? 0 : member.pitySR + 1;
    rewards.push(card);
    hitPity ||= ssrPity;
    if (radiance) radianceCount += 1;
    const resolveSelectedAnimation = () => {
      if (radiance) {
        return 'radiance';
      }
      if (card.rarity === 'SSR') {
        return 'gold';
      }
      if (card.rarity === 'SR') {
        return 'purple';
      }
      return 'blue';
    };
    const selectedAnimation = resolveSelectedAnimation();
    if (animationRank[selectedAnimation] > animationRank[animation]) animation = selectedAnimation;
  }

  if (radianceCount > 0) {
    const replacement = rewards.findIndex((card) => card.rarity !== 'SSR');
    if (replacement >= 0) {
      rewards[replacement] = pick(
        CARD_CATALOG.filter((card) => card.rarity === 'SSR'),
        context,
      );
    }
    member.pitySR = initialPity.sr;
    member.pitySSR = initialPity.ssr;
    for (const card of rewards) {
      member.pitySSR = card.rarity === 'SSR' ? 0 : member.pitySSR + 1;
      member.pitySR = rarityValue[card.rarity] >= rarityValue.SR ? 0 : member.pitySR + 1;
    }
  }

  for (const reward of rewards) receive(next, actorId, reward.id);
  return {
    gainedCardId: rewards[0].id,
    drawResult: {
      gainedCardIds: rewards.map((reward) => reward.id),
      ssrPity: hitPity,
      drawAnimation: animation,
      paidDraws,
      spentCoins: coinCost,
      ...(count === 10 ? { drawCount: 10, radianceCount } : {}),
    },
  };
}
