import { CardActionKind } from '../../../common/business-enums.js';
import { getShanghaiDayBounds } from '../../../common/utils/week-key.js';
import {
  assessmentEnrollYears,
  comprehensiveDurationSeconds,
  weeklyGoalSeconds,
} from '../punch-shared.util.js';
import { addShanghaiDays } from '../punch-title-engine.js';
import type {
  BatchFuseAction,
  CardConversionBoostTier,
  CardDefinition,
  GameAction,
  GameActionResult,
  GameContext,
  GameDefense,
  GameEffect,
  GameState,
  PlayerWeek,
  SingleGameAction,
  TeamAuraEntry,
} from './types.js';
import {
  ADD_CARD_GOAL_BONUS_PAID_DRAWS,
  ASSESSMENT_TARGET_CARDS,
  BATCH_FUSE_MAX_GROUPS,
  CARD_CONVERSION_RULES,
  CARD_PITY_LIMITS,
  COIN_COST_PER_DRAW,
  GAMBLE_DAILY_NET_GAIN_LIMIT_SECONDS,
  WEEKLY_FREE_DRAWS,
  rarityValue,
} from './constants.js';
import { CARD_CATALOG, getCard, isCardCopyable } from './catalog.js';
import {
  getEffectiveCardDrawWeights,
  getWeeklyPaidDrawLimitBreakdown,
  resolveConversionBoostTier,
  resolveInternalCardId,
} from './helpers.js';
import { bernoulliInt, nextInt, pick, shuffleWithContext } from './random.js';
import { convertCards, fuseBatch } from './conversion.js';
import { drawCard, performDrawAction } from './draw.js';
import {
  advanceGameState,
  change,
  getPlayerWeek,
  receive,
  resolveTarget,
  take,
  trySettleTeamAura,
} from './state.js';

/**
 * 执行一次卡牌操作（draw / gift / use）。
 * 先在深拷贝上演算全部逻辑，完全成功后再覆盖回 state，失败零副作用。
 */
export function applyGameAction(
  state: GameState,
  actorId: string,
  action: GameAction,
  context: GameContext,
): GameActionResult {
  if (action.action !== 'fuse-batch' && action.count !== undefined &&
    (action.action !== 'draw' || ![1, 10].includes(action.count))) {
    throw new Error('仅抽卡支持 1 次或 10 次抽取');
  }
  const next = structuredClone(state);
  advanceGameState(next, context);

  const effects: GameEffect[] = [];
  const defenses: GameDefense[] = [];
  context = { ...context, effects, defenses };

  const actor = context.players.find((player) => player.id === actorId);
  if (!actor) throw new Error('当前成员没有卡牌访问资格');
  const week = getPlayerWeek(next, actorId, context.week);
  if (action.action === 'fuse' || action.action === 'split' || action.action === 'fuse-batch') {
    if ((week.starvedUntil ?? 0) > context.now) throw new Error('兵粮寸断期间不能获得新卡');
    const result = action.action === 'fuse-batch'
      ? fuseBatch(next, actorId, action, context)
      : convertCards(next, actorId, action.action, action, context);
    Object.assign(state, next);
    return result;
  }
  const member = next.members[actorId];
  const peers = context.players.filter((player) => player.enrollYear === actor.enrollYear);
  const others = peers.filter((player) => player.id !== actorId);
  const assessmentYears =
    context.assessmentYears ?? assessmentEnrollYears(context.players.map((player) => player.enrollYear));
  const crossGrade =
    action.action === 'use' &&
    (ASSESSMENT_TARGET_CARDS as readonly string[]).includes(action.cardId ?? '');
  const targetPeers = crossGrade
    ? context.players.filter((player) => assessmentYears.includes(player.enrollYear))
    : peers;
  const targetOthers = targetPeers.filter((player) => player.id !== actorId);

  const chooseTarget = (id: string | undefined, allowSelf = false) => {
    const target = targetPeers.find(
      (player) => player.id === id && (allowSelf || player.id !== actorId),
    );
    if (!target) throw new Error(crossGrade ? '请选择当前应考成员中的有效目标' : '请选择同年级的有效目标');
    return target.id;
  };

  let gainedCardId: string | undefined;
  let drawResult:
    | Pick<
        GameActionResult,
        'gainedCardIds' | 'drawAnimation' | 'ssrPity' | 'drawCount' | 'radianceCount' | 'paidDraws' | 'spentCoins'
      >
    | undefined;
  const touched = new Set<string>([actorId]);

  if (action.action === 'draw') {
    const drawOutcome = performDrawAction({ next, actorId, action, context, week, member });
    gainedCardId = drawOutcome.gainedCardId;
    drawResult = drawOutcome.drawResult;
  } else if (action.action === 'gift') {
    const card = getCard(action.cardId ?? '');
    const targetPlayer = context.players.find(
      (player) => player.id === action.targetId && player.id !== actorId,
    );
    if (!targetPlayer) throw new Error('请选择团队中的其他有效成员');
    const target = targetPlayer.id;
    if ((getPlayerWeek(next, target, context.week).starvedUntil ?? 0) > context.now) {
      throw new Error('目标兵粮寸断期间不能接收新卡');
    }
    take(next, actorId, card.id);
    receive(next, target, card.id);
    touched.add(target);
    effects.push({
      targetId: target,
      kind: CardActionKind.Cards,
      outcome: 'applied',
      detail: '收到一张卡片，已加入库存并解锁图鉴',
    });
  } else if (action.action === 'use') {
    if ((week.lockedUntil ?? 0) > context.now) throw new Error('乐不思蜀期间不能主动使用卡牌');
    const card = getCard(action.cardId ?? '');
    if (['n-shield', 'r-blade', 'sr-reflect'].includes(card.id)) {
      throw new Error('该卡自动防御，无需主动使用');
    }
    if (card.id === 'n-acceleration' && week.accelerationAt !== undefined) {
      throw new Error('已有待生效加速');
    }
    if (card.id === 'ssr-invincible' && (week.immuneUntil ?? 0) > context.now) {
      throw new Error('无懈可击仍在生效，不能叠加');
    }
    if (card.id === 'r-mystery' && (week.starvedUntil ?? 0) > context.now) {
      throw new Error('兵粮寸断期间不能获得新卡');
    }
    take(next, actorId, card.id);

    const update = (
      target: string,
      delta: number,
      single = true,
      randomTarget = false,
      activeCard: CardDefinition = card,
      bypassBelowSsrDefense = false,
    ) => {
      touched.add(target);
      return change(
        next,
        context,
        target,
        delta,
        actorId,
        activeCard,
        single,
        true,
        false,
        randomTarget,
        bypassBelowSsrDefense,
      );
    };
    const totalSeconds = (id: string) =>
      comprehensiveDurationSeconds(
        0,
        context.baseSeconds[id] ?? 0,
        getPlayerWeek(next, id, context.week).entertainmentSeconds,
      );

    const rollAgainDraws = (): number => {
      const roll = nextInt(context, 100);
      if (roll < 40) return 1;
      if (roll < 70) return 2;
      if (roll < 90) return 3;
      if (roll < 99) return 5;
      return 10;
    };

    const executeActiveCard = (activeCard: CardDefinition, scale: 1 | 0.5) => {
      const half = scale === 0.5;
      const capPositive = (sec: number) => (half ? Math.min(3600, Math.floor(sec)) : Math.floor(sec));
      const runTargetPeers = (ASSESSMENT_TARGET_CARDS as readonly string[]).includes(activeCard.id)
        ? context.players.filter((player) => assessmentYears.includes(player.enrollYear))
        : peers;
      const runTargetOthers = runTargetPeers.filter((player) => player.id !== actorId);
      const chooseForActive = (id: string | undefined, allowSelf = false) => {
        const target = runTargetPeers.find(
          (player) => player.id === id && (allowSelf || player.id !== actorId),
        );
        if (!target) {
          throw new Error(
            (ASSESSMENT_TARGET_CARDS as readonly string[]).includes(activeCard.id)
              ? '请选择当前应考成员中的有效目标'
              : '请选择同年级的有效目标',
          );
        }
        return target.id;
      };

      switch (activeCard.id) {
        case 'n-acceleration':
          if (week.accelerationAt !== undefined) throw new Error('已有待生效加速');
          week.accelerationAt = context.now;
          if (half) week.accelerationHalf = true;
          effects.push({
            targetId: actorId,
            kind: CardActionKind.Status,
            outcome: 'applied',
            detail: half
              ? '复制加速已就绪，下次有效签退 +7.5%（上限 15 分钟）'
              : '加速已就绪，等待下一次有效签退',
          });
          break;
        case 'n-reduce':
          update(pick(others, context).id, half ? -900 : -1800, true, true, activeCard);
          break;
        case 'n-gamble': {
          const amt = half ? 1800 : 3600;
          const dayKey = getShanghaiDayBounds(new Date(context.now)).dayKey;
          const dailyMap = (week.gambleDailyNetSeconds ??= {});
          const currentDailyNet = dailyMap[dayKey] ?? 0;
          const capReached = currentDailyNet >= GAMBLE_DAILY_NET_GAIN_LIMIT_SECONDS;
          const isWin = !capReached && bernoulliInt(context, 30, 100);
          if (!isWin) {
            effects.push({
              targetId: actorId,
              randomTarget: true,
              kind: CardActionKind.Judgement,
              outcome: 'applied',
              detail: capReached
                ? `今日该卡净增已满 2 小时上限，本次判定为不利结果（必定扣时，先结算适用防御，再决定是否扣除 ${amt / 60} 分钟）`
                : `自身判定为不利结果（70%），先结算适用防御，再决定是否扣除 ${amt / 60} 分钟`,
            });
            const res = update(actorId, -amt, true, true, activeCard);
            if (res.target === actorId && res.delta !== 0) {
              dailyMap[dayKey] = currentDailyNet + res.delta;
            }
          } else {
            const remainingGain = Math.max(0, GAMBLE_DAILY_NET_GAIN_LIMIT_SECONDS - currentDailyNet);
            const gain = capPositive(Math.min(amt, remainingGain));
            effects.push({
              targetId: actorId,
              randomTarget: true,
              kind: CardActionKind.Judgement,
              outcome: 'applied',
              detail:
                gain < amt
                  ? `自身判定幸运（30%），受每日净增 2 小时上限限制，本次获得 ${gain / 60} 分钟加成`
                  : `自身判定幸运（30%），获得 ${gain / 60} 分钟加成`,
            });
            const res = update(actorId, gain, true, true, activeCard);
            if (res.target === actorId && res.delta !== 0) {
              dailyMap[dayKey] = currentDailyNet + res.delta;
            }
          }
          break;
        }
        case 'r-add': {
          const targetId = chooseForActive(action.targetId ?? actorId, true);
          const targetPlayer = context.players.find((player) => player.id === targetId);
          const targetGoal = targetPlayer ? weeklyGoalSeconds(targetPlayer.enrollYear) : 0;
          const targetRecorded = Math.max(0, Math.trunc(context.recordedSeconds?.[targetId] ?? 0));
          if (targetGoal > 0 && targetRecorded >= targetGoal) {
            const bonusLimit = half ? 1 : ADD_CARD_GOAL_BONUS_PAID_DRAWS;
            const targetWeek = getPlayerWeek(next, targetId, context.week);
            targetWeek.extraPaidDrawLimit = (targetWeek.extraPaidDrawLimit ?? 0) + bonusLimit;
            touched.add(targetId);
            effects.push({
              targetId,
              kind: CardActionKind.Status,
              outcome: 'applied',
              detail: `目标本周真实打卡已达标，本周付费抽卡上限 +${bonusLimit} 次（仅当周有效）`,
            });
          } else {
            update(
              targetId,
              capPositive(half ? 900 : 1800),
              true,
              false,
              activeCard,
            );
          }
          break;
        }
        case 'r-steal': {
          const amt = half ? 900 : 1800;
          const victim = chooseForActive(action.targetId);
          const stolen = update(victim, -amt, true, false, activeCard);
          if (stolen.delta < 0) {
            update(
              stolen.target === actorId ? victim : actorId,
              capPositive(-stolen.delta),
              true,
              false,
              activeCard,
            );
          }
          break;
        }
        case 'r-mystery': {
          const replacement = drawCard(context, 'N', true);
          receive(next, actorId, replacement.id);
          effects.push({
            targetId: actorId,
            kind: CardActionKind.Cards,
            outcome: 'applied',
            detail: '随机换卡已加入库存',
          });
          gainedCardId = replacement.id;
          break;
        }
        case 'r-charity': {
          const recipients = runTargetOthers;
          const available = Math.max(0, totalSeconds(actorId));
          if (!recipients.length || !available) throw new Error('没有可接收成员或正综合时长');
          const ratio = half ? 0.05 : 0.1;
          const rawShare = Math.floor(Math.floor(available * ratio) / recipients.length);
          const share = capPositive(rawShare);
          if (!share) throw new Error('可分配时长不足一秒');
          change(next, context, actorId, -share * recipients.length, actorId, activeCard, false, true, true);
          for (const recipient of runTargetOthers) update(recipient.id, share, false, false, activeCard);
          break;
        }
        case 'r-skip':
        case 'sr-famine': {
          const target = chooseForActive(action.targetId);
          const resolved = resolveTarget(next, context, actorId, target, activeCard, true, true);
          const resolveDurationMs = () => {
            if (activeCard.id === 'r-skip') {
              if (half) {
                return 900_000;
              }
              return 1_800_000;
            }
            if (half) {
              return 5_400_000;
            }
            return 3 * 3_600_000;
          };
          const durationMs = resolveDurationMs();
          const resolveDetail = () => {
            if (activeCard.id === 'r-skip') {
              return `暂停主动用卡 ${half ? '15 分钟' : '30 分钟'}`;
            }
            return `暂停获得新卡 ${half ? '1.5 小时' : '3 小时'}`;
          };
          const resolveOutcome = () => {
            if (!resolved) {
              return 'blocked';
            }
            if (resolved === target) {
              return 'applied';
            }
            return 'reflected';
          };
          effects.push({
            targetId: target,
            ...(resolved ? { actualTargetId: resolved } : {}),
            kind: CardActionKind.Status,
            outcome: resolveOutcome(),
            detail: resolveDetail(),
          });
          if (resolved) {
            const targetWeek = getPlayerWeek(next, resolved, context.week);
            if (activeCard.id === 'r-skip') {
              targetWeek.lockedUntil = Math.max(targetWeek.lockedUntil ?? 0, context.now + durationMs);
            } else {
              targetWeek.starvedUntil = Math.max(targetWeek.starvedUntil ?? 0, context.now + durationMs);
            }
            touched.add(resolved);
          }
          break;
        }
        case 'r-thief': {
          const amt = half ? 900 : 1800;
          const receiver = chooseForActive(action.targetId);
          const candidates = runTargetOthers.filter((player) => player.id !== receiver);
          if (!candidates.length) throw new Error('没有可转移的供给方');
          const donor = pick(candidates, context).id;
          const stolen = update(donor, -amt, true, true, activeCard);
          if (stolen.delta < 0) update(receiver, capPositive(-stolen.delta), true, false, activeCard);
          else {
            effects.push({
              targetId: receiver,
              kind: CardActionKind.Time,
              outcome: 'no-effect',
              deltaSeconds: 0,
              detail: '扣时被防御或免疫，本次没有可转赠的实际时长',
            });
          }
          break;
        }
        case 'sr-angel':
          for (const peer of peers) update(peer.id, capPositive(half ? 900 : 1800), false, false, activeCard);
          break;
        case 'sr-chain': {
          const a = chooseTarget(action.targetId, true);
          const b = chooseTarget(action.secondTargetId, true);
          if (a === b) throw new Error('连环需要两名不同成员');
          if (
            next.links.some(
              (link) => link.week === context.week && [link.a, link.b].some((id) => id === a || id === b),
            )
          ) {
            throw new Error('目标已有未触发连环');
          }
          const resolvedA = resolveTarget(next, context, actorId, a, activeCard, false, true);
          const resolvedB = resolvedA ? resolveTarget(next, context, actorId, b, activeCard, false, true) : null;
          const linked = Boolean(resolvedA && resolvedB);
          const getSecondTargetOutcome = () => {
            if (linked) {
              return 'applied';
            }
            if (!resolvedA) {
              return 'no-effect';
            }
            return 'blocked';
          };
          const getFirstTargetOutcome = () => {
            if (linked) {
              return 'applied';
            }
            if (resolvedA) {
              return 'no-effect';
            }
            return 'blocked';
          };
          effects.push(
            {
              targetId: a,
              kind: CardActionKind.Status,
              outcome: getFirstTargetOutcome(),
              detail: linked ? '连环已建立' : '连环未建立',
            },
            {
              targetId: b,
              kind: CardActionKind.Status,
              outcome: getSecondTargetOutcome(),
              detail: linked ? '连环已建立' : '连环未建立',
            },
          );
          if (linked) {
            next.links.push({ a, b, week: context.week, createdBy: actorId });
            touched.add(a);
            touched.add(b);
          }
          break;
        }
        case 'sr-lightning': {
          const orderedOthers = [...others].sort((a, b) =>
            {
              if (a.username < b.username) {
                return -1;
              }
              if (a.username > b.username) {
                return 1;
              }
              return a.id.localeCompare(b.id);
            },
          );
          for (const other of shuffleWithContext(orderedOthers, context)) {
            if (bernoulliInt(context, 1, 2)) {
              effects.push({
                targetId: other.id,
                randomTarget: true,
                kind: CardActionKind.Judgement,
                outcome: 'applied',
                detail: '雷电判定命中（随机顺序逐人独立 50% 判定）',
              });
              update(other.id, half ? -1800 : -3600, true, true, activeCard);
              break;
            }
            effects.push({
              targetId: other.id,
              randomTarget: true,
              kind: CardActionKind.Judgement,
              outcome: 'no-effect',
              detail: '雷电判定未命中（随机顺序逐人独立 50% 判定），未扣除时长',
            });
          }
          break;
        }
        case 'sr-invasion':
          for (const other of others) {
            const inventory = next.members[other.id].inventory;
            const nCards = CARD_CATALOG.filter((item) => item.rarity === 'N').flatMap((item) =>
              Array.from({ length: inventory[item.id] ?? 0 }, () => item.id),
            );
            const resolved = resolveTarget(next, context, actorId, other.id, activeCard, true, false);
            if (!resolved) {
              effects.push({ targetId: other.id, kind: CardActionKind.Cards, outcome: 'blocked' });
              continue;
            }
            if (nCards.length > 0) {
              take(next, other.id, pick(nCards, context));
              effects.push({
                targetId: other.id,
                kind: CardActionKind.Cards,
                outcome: 'applied',
                detail: '随机弃置 1 张 N 级卡片',
              });
            } else {
              update(other.id, half ? -450 : -900, false, false, activeCard);
            }
            touched.add(other.id);
          }
          break;
        case 'sr-redking':
          update(chooseForActive(action.targetId), half ? -900 : -1800, true, false, activeCard);
          break;
        case 'ssr-harvest': {
          const bonus = half ? 1 : 2;
          for (const peer of peers) {
            const resolved = resolveTarget(next, context, actorId, peer.id, activeCard, false, false);
            effects.push({
              targetId: peer.id,
              kind: CardActionKind.Status,
              outcome: resolved ? 'applied' : 'blocked',
              detail: `获得 ${bonus} 次当周抽卡机会`,
            });
            if (resolved) {
              getPlayerWeek(next, peer.id, context.week).bonusDraws += bonus;
              touched.add(peer.id);
            }
          }
          break;
        }
        case 'ssr-invincible': {
          if ((week.immuneUntil ?? 0) > context.now) {
            throw new Error('无懈可击仍在生效，不能叠加');
          }
          const hours = half ? 12 : 24;
          member.wardUntil = week.immuneUntil = context.now + hours * 3_600_000;
          effects.push({
            targetId: actorId,
            kind: CardActionKind.Status,
            outcome: 'applied',
            detail: `无懈可击已生效，最长持续 ${hours} 小时`,
          });
          break;
        }
        case 'ssr-arrows': {
          const target = chooseForActive(action.targetId);
          let removed = 0;
          const cap = half ? 450 : 900;
          const rate = half ? 0.05 : 0.1;
          for (const peer of others) {
            const amount = Math.min(cap, Math.floor(Math.max(0, totalSeconds(peer.id)) * rate));
            removed -= update(peer.id, -amount, false, false, activeCard).delta;
          }
          update(target, -Math.min(half ? 1800 : 3600, Math.floor(removed / 2)), true, false, activeCard);
          break;
        }
        case 'r-capsule': {
          if (week.capsuleStored) {
            throw new Error('本周已封存过时间胶囊，每人每周限存 1 次');
          }
          if (totalSeconds(actorId) < 3600) {
            throw new Error('本周当前综合时长不足 1 小时，无法封存时间胶囊');
          }
          change(next, context, actorId, -3600, actorId, activeCard, true, false, true);
          week.capsuleStored = true;
          const nextWeekKey = addShanghaiDays(context.week, 7);
          member.pendingCapsules = {
            ...(member.pendingCapsules ?? {}),
            [nextWeekKey]: (member.pendingCapsules?.[nextWeekKey] ?? 0) + 5400,
          };
          effects.push({
            targetId: actorId,
            kind: CardActionKind.Status,
            outcome: 'applied',
            detail: `已封存 1 小时娱乐时长，下周（${nextWeekKey}）将自动返还 1.5 小时`,
          });
          break;
        }
        case 'r-aura': {
          next.teamAuras ??= [];
          const exists = next.teamAuras.some(
            (a) => a.week === context.week && a.enrollYear === actor.enrollYear,
          );
          if (exists) {
            throw new Error('本年级本周已激活过团队光环，每周限触发 1 次');
          }
          const aura: TeamAuraEntry = {
            week: context.week,
            enrollYear: actor.enrollYear,
            createdBy: actorId,
            settled: false,
          };
          next.teamAuras.push(aura);
          const settleRes = trySettleTeamAura(next, context, aura, touched);
          if (!settleRes.settledNow) {
            effects.push({
              targetId: actorId,
              kind: CardActionKind.Status,
              outcome: 'applied',
              detail: `团队光环已激活（当前本年级真实打卡 ${(settleRes.realTotal / 3600).toFixed(1)}h / 目标 ${(settleRes.targetTotal / 3600).toFixed(1)}h），达标后自动全员 +30 分钟`,
            });
          }
          break;
        }
        case 'sr-again': {
          if ((week.starvedUntil ?? 0) > context.now) {
            throw new Error('兵粮寸断期间不能获得新卡');
          }
          const rolled = rollAgainDraws();
          const finalDraws = half ? Math.max(1, Math.floor(rolled / 2)) : rolled;
          week.bonusDraws += finalDraws;
          effects.push({
            targetId: actorId,
            kind: CardActionKind.Cards,
            outcome: 'applied',
            detail: half
              ? `复制「再来亿次」减半结算，获得 ${finalDraws} 次本周免费抽卡机会`
              : `手气爆棚！额外获得 ${finalDraws} 次本周免费抽卡机会`,
          });
          break;
        }
        case 'ssr-explode': {
          const victim = chooseForActive(action.targetId);
          const myTotal = totalSeconds(actorId);
          if (myTotal < 7200) {
            throw new Error('自身当前综合时长不足 2 小时，无法发动「跟你爆了」');
          }
          const victimTotal = totalSeconds(victim);
          if (victimTotal <= 0) {
            throw new Error('目标当前没有正综合时长，无法发动「跟你爆了」');
          }
          const selfLoss = half
            ? Math.min(1800, Math.max(900, Math.floor(myTotal * 0.015)))
            : Math.min(3600, Math.max(1800, Math.floor(myTotal * 0.03)));
          const victimLoss = half
            ? Math.min(2700, Math.floor(victimTotal * 0.05))
            : Math.min(5400, Math.floor(victimTotal * 0.1));
          if (victimLoss === 0) throw new Error('目标当前综合时长过低，无法扣减时长');
          // 自身代价直接扣除（不触发自身护盾）
          change(next, context, actorId, -selfLoss, actorId, activeCard, true, true, true);
          // 对目标造成穿防扣时（仅 SSR 无懈可击可免疫，无视仁王盾/名刀司命/反弹）
          update(victim, -victimLoss, true, false, activeCard, true);
          break;
        }
        case 'ssr-snowcoal': {
          const target = chooseForActive(action.targetId);
          const targetPlayer = context.players.find((p) => p.id === target)!;
          const goal = weeklyGoalSeconds(targetPlayer.enrollYear);
          const current = totalSeconds(target);
          const targetWeek = getPlayerWeek(next, target, context.week);
          if (targetWeek.snowCoalReceived) {
            throw new Error('该同学本周已受助过一次「雪中送炭」');
          }
          const minWindow = goal - 3 * 3600;
          if (current < minWindow || current >= goal) {
            throw new Error(
              `目标当前综合时长需处于 ${Math.round(minWindow / 3600)}–${Math.round(goal / 3600)} 小时区间内才可使用`,
            );
          }
          const rawBoost = goal - current;
          const boost = half ? capPositive(Math.floor(rawBoost / 2)) : rawBoost;
          if (boost === 0) throw new Error('目标距离达标不足两秒，无法减半赠送时长');
          targetWeek.snowCoalReceived = true;
          update(target, boost, true, false, activeCard);
          break;
        }
        case 'sr-copy': {
          const targetCopyId = resolveInternalCardId(action.copyCardId);
          if (!targetCopyId) {
            throw new Error('请选择本周一张已结算的主动卡进行复制');
          }
          if (!isCardCopyable(targetCopyId)) {
            throw new Error('该卡片不支持被「复制卡」复制');
          }
          if (
            Array.isArray(context.copyableCardIds) &&
            !context.copyableCardIds.includes(targetCopyId)
          ) {
            throw new Error('只能复制本周已经结算过的主动卡');
          }
          executeActiveCard(getCard(targetCopyId), 0.5);
          break;
        }
        default:
          throw new Error('卡片暂不支持主动使用');
      }
    };

    executeActiveCard(card, 1);
  } else {
    throw new Error('不支持的卡牌操作');
  }

  Object.assign(state, next);
  const resolveMessage = () => {
    if (action.action === 'draw') {
      if (action.count === 10) {
        return `十连抽成功，共获得 ${drawResult!.gainedCardIds!.length} 张卡片`;
      }
      return '抽卡成功';
    }
    if (action.action === 'gift') {
      return '卡片已赠送';
    }
    return '卡片已结算';
  };
  return {
    message: resolveMessage(),
    ...(gainedCardId ? { gainedCardId } : {}),
    ...drawResult,
    affectedUserIds: [...touched],
    ...(effects.length ? { effects } : {}),
    ...(defenses.length ? { defenses } : {}),
  };
}
