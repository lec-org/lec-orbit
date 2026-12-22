import { CardActionKind } from '../../../common/business-enums.js';
import { addShanghaiDays, shanghaiDayStartMs } from '../punch-title-engine.js';
import { comprehensiveDurationSeconds, weeklyGoalSeconds } from '../punch-shared.util.js';
import type {
  CardDefinition,
  GameContext,
  GameDefense,
  GameEffect,
  GameLink,
  GameState,
  PlayerState,
  PlayerWeek,
  TeamAuraEntry,
} from './types.js';
import { rarityValue } from './constants.js';
import { getCard } from './catalog.js';

export const createGameState = (): GameState => ({ version: 1, members: {}, links: [], teamAuras: [] });

export function normalizeGameState(raw: Record<string, unknown> | null | undefined): GameState {
  if (!raw || typeof raw !== 'object') return createGameState();
  const members =
    raw.members && typeof raw.members === 'object'
      ? (raw.members as Record<string, PlayerState>)
      : {};
  const links = Array.isArray(raw.links) ? (raw.links as GameLink[]) : [];
  const teamAuras = Array.isArray(raw.teamAuras) ? (raw.teamAuras as TeamAuraEntry[]) : [];
  return { version: 1, members, links, teamAuras };
}

export function getPlayerWeek(state: GameState, id: string, week: string): PlayerWeek {
  const member = (state.members[id] ??= {
    inventory: {},
    discovered: [],
    pitySR: 0,
    pitySSR: 0,
    weeks: {},
  });
  member.inventory ??= {};
  member.discovered ??= [];
  member.pitySR ??= 0;
  member.pitySSR ??= 0;
  member.weeks ??= {};
  const entry = (member.weeks[week] ??= {
    entertainmentSeconds: 0,
    mintedSeconds: 0,
    spentPoints: 0,
    freeUsed: 0,
    bonusDraws: 0,
  });
  entry.entertainmentSeconds ??= 0;
  entry.mintedSeconds ??= 0;
  entry.spentPoints ??= 0;
  entry.freeUsed ??= 0;
  entry.bonusDraws ??= 0;
  return entry;
}

export function take(state: GameState, id: string, cardId: string): void {
  const bag = state.members[id].inventory;
  if (!(bag[cardId] > 0)) throw new Error('没有这张卡片');
  bag[cardId] -= 1;
}

export function receive(state: GameState, id: string, cardId: string): void {
  const member = state.members[id];
  member.inventory[cardId] = (member.inventory[cardId] ?? 0) + 1;
  if (!member.discovered.includes(cardId)) member.discovered.push(cardId);
}

/** 结算目标防御（无懈可击 > 仁王盾/名刀司命 > 反弹；bypassBelowSsrDefense 为 true 时仅无懈可击可阻挡）。 */
export function resolveTarget(
  state: GameState,
  context: GameContext,
  actor: string,
  target: string,
  card: CardDefinition,
  harmful: boolean,
  single: boolean,
  reflected = false,
  bypassBelowSsrDefense = false,
): string | null {
  const week = getPlayerWeek(state, target, context.week);
  const inventory = state.members[target].inventory;
  if (harmful && actor !== target && (week.immuneUntil ?? 0) > context.now) return null;
  if (bypassBelowSsrDefense) return target;
  if (harmful) {
    if (card.rarity === 'N' && (inventory['n-shield'] ?? 0) > 0) {
      take(state, target, 'n-shield');
      context.defenses?.push({
        userId: target,
        attackerId: actor,
        attackCardId: card.id,
        defenseCardId: 'n-shield',
        outcome: 'blocked',
      });
      return null;
    }
    if (rarityValue[card.rarity] <= rarityValue.R && (inventory['r-blade'] ?? 0) > 0) {
      take(state, target, 'r-blade');
      context.defenses?.push({
        userId: target,
        attackerId: actor,
        attackCardId: card.id,
        defenseCardId: 'r-blade',
        outcome: 'blocked',
      });
      return null;
    }
  }
  if (harmful && single && actor !== target && !reflected && (inventory['sr-reflect'] ?? 0) > 0) {
    take(state, target, 'sr-reflect');
    context.defenses?.push({
      userId: target,
      attackerId: actor,
      attackCardId: card.id,
      defenseCardId: 'sr-reflect',
      outcome: 'reflected',
    });
    return resolveTarget(state, context, target, actor, card, true, true, true);
  }
  return target;
}

/** 修改目标娱乐时长，并触发铁索连环一次性传导。 */
export function change(
  state: GameState,
  context: GameContext,
  target: string,
  delta: number,
  source: string,
  card: CardDefinition,
  single: boolean,
  sync = true,
  directTransferDebit = false,
  randomTarget = false,
  bypassBelowSsrDefense = false,
): { target: string | null; delta: number } {
  const selection = {
    ...(randomTarget ? { randomTarget: true } : {}),
    ...(card.id === 'sr-chain' ? { sourceId: source, sourceCardId: card.id } : {}),
  };
  delta = Math.trunc(delta);
  if (!delta) {
    context.effects?.push({
      ...selection,
      targetId: target,
      kind: CardActionKind.Time,
      outcome: 'no-effect',
      deltaSeconds: 0,
    });
    return { target, delta: 0 };
  }
  const resolved = directTransferDebit
    ? target
    : resolveTarget(state, context, source, target, card, delta < 0, single, false, bypassBelowSsrDefense);
  if (!resolved) {
    context.effects?.push({
      ...selection,
      targetId: target,
      kind: CardActionKind.Time,
      outcome: 'blocked',
      deltaSeconds: 0,
    });
    return { target: null, delta: 0 };
  }
  const week = getPlayerWeek(state, resolved, context.week);
  const nextSeconds = week.entertainmentSeconds + delta;
  if (!Number.isSafeInteger(nextSeconds)) throw new Error('卡牌时长超出安全范围');
  // 校验综合时长安全整数边界
  comprehensiveDurationSeconds(0, context.baseSeconds[resolved] ?? 0, nextSeconds);
  week.entertainmentSeconds = nextSeconds;
  context.effects?.push({
    ...selection,
    targetId: target,
    actualTargetId: resolved,
    kind: CardActionKind.Time,
    outcome: resolved === target ? 'applied' : 'reflected',
    deltaSeconds: delta,
  });
  if (sync) {
    const links = state.links.filter(
      (link) => link.week === context.week && (link.a === resolved || link.b === resolved),
    );
    state.links = state.links.filter((link) => !links.includes(link));
    for (const link of links) {
      const other = link.a === resolved ? link.b : link.a;
      if (!context.players.some((player) => player.id === other)) continue;
      change(state, context, other, delta, link.createdBy, getCard('sr-chain'), true, false);
    }
  }
  return { target: resolved, delta };
}

/** 检查并尝试结算本年级已激活的「团队光环」（支持跨周后按光环所属周补结算）。 */
export function trySettleTeamAura(
  state: GameState,
  context: GameContext,
  aura: TeamAuraEntry,
  touched?: Set<string>,
): { settledNow: boolean; realTotal: number; targetTotal: number } {
  const peers = context.players.filter((p) => p.enrollYear === aura.enrollYear);
  const targetTotal = Math.floor(peers.length * weeklyGoalSeconds(aura.enrollYear) * 0.8);
  const recMap =
    context.recordedSecondsByWeek?.[aura.week] ??
    (aura.week === context.week ? context.recordedSeconds : undefined);
  const realTotal = peers.reduce((sum, p) => sum + Math.max(0, recMap?.[p.id] ?? 0), 0);
  if (aura.settled || peers.length === 0 || targetTotal <= 0 || realTotal < targetTotal) {
    return { settledNow: false, realTotal, targetTotal };
  }
  aura.settled = true;
  const auraCard = getCard('r-aura');
  const settleCtx = aura.week === context.week ? context : { ...context, week: aura.week };
  for (const peer of peers) {
    touched?.add(peer.id);
    change(state, settleCtx, peer.id, 1800, aura.createdBy, auraCard, false);
  }
  return { settledNow: true, realTotal, targetTotal };
}

/** 推进卡牌状态：延续跨周无懈可击结界、返还到期时间胶囊、结算加速卡签退加成、结算达标团队光环并清理过期连环。 */
export function advanceGameState(state: GameState, context: GameContext): void {
  for (const player of context.players) getPlayerWeek(state, player.id, context.week);
  for (const [userId, member] of Object.entries(state.members)) {
    const until = Object.entries(member.weeks ?? {})
      .filter(([key]) => key <= context.week)
      .reduce((latest, [, value]) => Math.max(latest, value.immuneUntil ?? 0), member.wardUntil ?? 0);
    if (until > context.now) {
      member.wardUntil = until;
      if (member.weeks?.[context.week]) member.weeks[context.week].immuneUntil = until;
    } else {
      delete member.wardUntil;
    }

    // 结算已到期的时间胶囊跨周返还（+1.5h 娱乐时长）
    if (member.pendingCapsules && typeof member.pendingCapsules === 'object') {
      for (const [targetWeek, returnSec] of Object.entries(member.pendingCapsules)) {
        if (targetWeek <= context.week && typeof returnSec === 'number' && returnSec > 0) {
          const w = getPlayerWeek(state, userId, targetWeek);
          w.entertainmentSeconds += Math.trunc(returnSec);
          delete member.pendingCapsules[targetWeek];
        }
      }
      if (Object.keys(member.pendingCapsules).length === 0) {
        delete member.pendingCapsules;
      }
    }
  }

  for (const [userId, player] of Object.entries(state.members)) {
    for (const [weekKey, week] of Object.entries(player.weeks ?? {}).sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      if (week.accelerationAt === undefined) continue;
      if (weekKey > context.week) continue;
      const historical = weekKey < context.week;
      const settleUntil = shanghaiDayStartMs(addShanghaiDays(weekKey, 7), 0) + 5 * 3_600_000;
      const session = context.sessions
        ?.filter(
          (item) =>
            item.userId === userId &&
            item.weekKey === weekKey &&
            item.durationSeconds > 0 &&
            item.durationSeconds < 18_000 &&
            item.checkOutAt > week.accelerationAt! &&
            item.checkOutAt <= context.now &&
            (!historical || item.checkOutAt < settleUntil) &&
            !(week.boostedSessionIds ?? []).includes(item.id),
        )
        .sort((a, b) => a.checkOutAt - b.checkOutAt || a.id.localeCompare(b.id))[0];
      if (!session) {
        if (historical && context.now >= settleUntil) {
          delete week.accelerationAt;
          delete week.accelerationHalf;
        }
        continue;
      }
      const isHalf = Boolean(week.accelerationHalf);
      week.boostedSessionIds = [...(week.boostedSessionIds ?? []), session.id];
      delete week.accelerationAt;
      delete week.accelerationHalf;
      change(
        state,
        { ...context, week: weekKey, now: session.checkOutAt },
        userId,
        Math.min(isHalf ? 900 : 1800, Math.floor(session.durationSeconds * (isHalf ? 0.075 : 0.15))),
        userId,
        getCard('n-acceleration'),
        true,
      );
    }
  }

  // 先对所有未结算且所属周 <= 当前周的团队光环尝试按各自所属周补结算，再清理往周记录
  for (const aura of state.teamAuras ?? []) {
    if (!aura.settled && aura.week <= context.week) {
      trySettleTeamAura(state, context, aura);
    }
  }
  state.teamAuras = (state.teamAuras ?? []).filter((aura) => {
    if (aura.week >= context.week) return true;
    const weekEnd = shanghaiDayStartMs(addShanghaiDays(aura.week, 7), 0);
    return !aura.settled && context.now < weekEnd + 5 * 3_600_000;
  });

  state.links = (state.links ?? []).filter((link) => link.week === context.week);
}
