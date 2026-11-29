import { describe, expect, it } from 'bun:test';
import {
  advanceGameState,
  applyGameAction,
  CARD_CATALOG,
  createGameState,
  getPlayerWeek,
  type GameContext,
} from '../src/modules/punch/punch-card-engine.js';
import { extractCardInteractionsFromReceipt } from '../src/modules/punch/punch-title-engine.js';

function makeContext(overrides: Partial<GameContext> = {}): GameContext {
  return {
    week: '2026-11-23',
    now: Date.parse('2026-11-25T10:00:00+08:00'),
    players: [
      { id: 'u1', username: 'alice', name: '爱丽丝', enrollYear: 2025 },
      { id: 'u2', username: 'bob', name: '鲍勃', enrollYear: 2025 },
      { id: 'u3', username: 'charlie', name: '查理', enrollYear: 2024 },
      { id: 'u4', username: 'dave', name: '大卫', enrollYear: 2024 },
    ],
    baseSeconds: { u1: 10 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 36 * 3600 },
    recordedSeconds: { u1: 10 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 36 * 3600 },
    random: () => 0.5,
    ...overrides,
  };
}

describe('新增 6 张平衡卡牌（时间胶囊、团队光环、再来亿次、复制卡、跟你爆了、雪中送炭）', () => {
  it('卡池总数更新为 27 张且无重复 ID', () => {
    expect(CARD_CATALOG).toHaveLength(27);
    expect(new Set(CARD_CATALOG.map((c) => c.id)).size).toBe(27);
  });

  it('跟你爆了：遵守 3% 保底30m/封顶60m 与 10% 封顶90m，无视仁王盾/名刀/反弹，仅无懈可击可免疫', () => {
    const state = createGameState();
    // u1 拥有 2 张跟你爆了，u2 拥有仁王盾 + 名刀司命 + 反弹
    getPlayerWeek(state, 'u1', '2026-11-23');
    getPlayerWeek(state, 'u2', '2026-11-23');
    state.members.u1.inventory['ssr-explode'] = 2;
    state.members.u2.inventory['n-shield'] = 1;
    state.members.u2.inventory['r-blade'] = 1;
    state.members.u2.inventory['sr-reflect'] = 1;

    // u1 综合时长 10h（3% = 18m < 30m -> 保底扣 30m = 1800s）
    // u2 综合时长 30h（10% = 180m > 90m -> 封顶扣 90m = 5400s）
    const ctx = makeContext();
    applyGameAction(state, 'u1', { action: 'use', cardId: 'ssr-explode', targetId: 'u2' }, ctx);
    expect(state.members.u1.weeks['2026-11-23'].entertainmentSeconds).toBe(-1800);
    expect(state.members.u2.weeks['2026-11-23'].entertainmentSeconds).toBe(-5400);
    // 仁王盾/名刀/反弹均未被消耗且未生效
    expect(state.members.u2.inventory['n-shield']).toBe(1);
    expect(state.members.u2.inventory['r-blade']).toBe(1);
    expect(state.members.u2.inventory['sr-reflect']).toBe(1);

    // 若 u2 开启了 SSR「无懈可击」，则可免疫本次爆破
    state.members.u2.weeks['2026-11-23'].immuneUntil = ctx.now + 3_600_000;
    const resImmune = applyGameAction(
      state,
      'u1',
      { action: 'use', cardId: 'ssr-explode', targetId: 'u2' },
      ctx,
    );
    expect(resImmune.effects?.some((e) => e.targetId === 'u2' && e.outcome === 'blocked')).toBe(true);
    expect(state.members.u2.weeks['2026-11-23'].entertainmentSeconds).toBe(-5400);
  });

  it('雪中送炭：按年级目标自适应补齐至周目标，不可对自己用，且每人每周限受助 1 次', () => {
    const state = createGameState();
    getPlayerWeek(state, 'u1', '2026-11-23');
    getPlayerWeek(state, 'u2', '2026-11-23');
    getPlayerWeek(state, 'u3', '2026-11-23');
    getPlayerWeek(state, 'u4', '2026-11-23');
    state.members.u1.inventory['ssr-snowcoal'] = 2;
    state.members.u3.inventory['ssr-snowcoal'] = 1;

    // 25 级目标 28h：正好 25.0h（下界闭区间 [goal - 3h, goal)）允许使用，补 +3h (10800s)
    const ctxExactMin = makeContext({
      baseSeconds: { u1: 26 * 3600, u2: 25 * 3600, u3: 36 * 3600, u4: 35 * 3600 },
    });
    // 不能对自己用
    expect(() =>
      applyGameAction(state, 'u1', { action: 'use', cardId: 'ssr-snowcoal', targetId: 'u1' }, ctxExactMin),
    ).toThrow();

    applyGameAction(state, 'u1', { action: 'use', cardId: 'ssr-snowcoal', targetId: 'u2' }, ctxExactMin);
    expect(state.members.u2.weeks['2026-11-23'].entertainmentSeconds).toBe(3 * 3600);

    // 同一周不能再次对 u2 使用
    state.members.u2.weeks['2026-11-23'].entertainmentSeconds = 0;
    expect(() =>
      applyGameAction(state, 'u1', { action: 'use', cardId: 'ssr-snowcoal', targetId: 'u2' }, ctxExactMin),
    ).toThrow('已受助过一次');

    // 24 级目标 38h：正好 35.0h -> 补 +3h (10800s)
    applyGameAction(state, 'u3', { action: 'use', cardId: 'ssr-snowcoal', targetId: 'u4' }, ctxExactMin);
    expect(state.members.u4.weeks['2026-11-23'].entertainmentSeconds).toBe(3 * 3600);
  });

  it('再来亿次：严格按 40%/30%/20%/9%/1% 分布发放 1/2/3/5/10 抽，受兵粮寸断限制', () => {
    const rolls = [0.1, 0.5, 0.8, 0.95, 0.995];
    const expected = [1, 2, 3, 5, 10];
    rolls.forEach((r, idx) => {
      const state = createGameState();
      getPlayerWeek(state, 'u1', '2026-11-23');
      state.members.u1.inventory['sr-again'] = 1;
      applyGameAction(state, 'u1', { action: 'use', cardId: 'sr-again' }, makeContext({ random: () => r }));
      expect(state.members.u1.weeks['2026-11-23'].bonusDraws).toBe(expected[idx]);
    });
  });

  it('时间胶囊：本周扣 1h 且限存 1 次，跨周推进时自动返还 1.5h', () => {
    const state = createGameState();
    getPlayerWeek(state, 'u1', '2026-11-23');
    state.members.u1.inventory['r-capsule'] = 2;

    const ctxW1 = makeContext({ week: '2026-11-23' });
    applyGameAction(state, 'u1', { action: 'use', cardId: 'r-capsule' }, ctxW1);
    expect(state.members.u1.weeks['2026-11-23'].entertainmentSeconds).toBe(-3600);
    expect(state.members.u1.pendingCapsules?.['2026-11-30']).toBe(5400);

    // 同周不能再存第二个
    expect(() =>
      applyGameAction(state, 'u1', { action: 'use', cardId: 'r-capsule' }, ctxW1),
    ).toThrow('每人每周限存 1 次');

    // 进入下周 2026-11-30，advanceGameState 自动返还 1.5h (5400s)
    advanceGameState(state, makeContext({ week: '2026-11-30', now: Date.parse('2026-12-01T10:00:00+08:00') }));
    expect(state.members.u1.weeks['2026-11-30'].entertainmentSeconds).toBe(5400);
    expect(state.members.u1.pendingCapsules).toBeUndefined();
  });

  it('团队光环：未达 80% 真实总时长时挂起，后续达标自动全年级 +30m 且每周限 1 次', () => {
    const state = createGameState();
    getPlayerWeek(state, 'u1', '2026-11-23');
    getPlayerWeek(state, 'u2', '2026-11-23');
    state.members.u1.inventory['r-aura'] = 1;
    state.members.u2.inventory['r-aura'] = 1;

    // 25 级 2 人目标总时长 80% = 2 * 28h * 0.8 = 44.8h，当前 u1+u2 = 40h -> 挂起不发放
    const ctxLow = makeContext({ recordedSeconds: { u1: 10 * 3600, u2: 30 * 3600, u3: 0, u4: 0 } });
    applyGameAction(state, 'u1', { action: 'use', cardId: 'r-aura' }, ctxLow);
    expect(state.members.u1.weeks['2026-11-23'].entertainmentSeconds).toBe(0);
    expect(state.members.u2.weeks['2026-11-23'].entertainmentSeconds).toBe(0);

    // 同年级本周不能重复激活
    expect(() =>
      applyGameAction(state, 'u2', { action: 'use', cardId: 'r-aura' }, ctxLow),
    ).toThrow('每周限触发 1 次');

    // 后续真实打卡达到 46h >= 44.8h -> advanceGameState 自动全年级每人 +30m
    advanceGameState(state, makeContext({ recordedSeconds: { u1: 16 * 3600, u2: 30 * 3600, u3: 0, u4: 0 } }));
    expect(state.members.u1.weeks['2026-11-23'].entertainmentSeconds).toBe(1800);
    expect(state.members.u2.weeks['2026-11-23'].entertainmentSeconds).toBe(1800);
    expect(state.members.u3.weeks['2026-11-23'].entertainmentSeconds).toBe(0);
  });

  it('复制卡：复刻本周已结算主动卡且效果减半（正向封顶 +1h），拒绝复制非白名单或未结算卡', () => {
    const state = createGameState();
    getPlayerWeek(state, 'u1', '2026-11-23');
    getPlayerWeek(state, 'u2', '2026-11-23');
    state.members.u1.inventory['sr-copy'] = 3;

    // 1. 复制加时卡（+30m -> 减半 +15m = 900s）
    const ctx = makeContext({
      baseSeconds: { u1: 10 * 3600, u2: 25.2 * 3600, u3: 36 * 3600, u4: 36 * 3600 },
      copyableCardIds: ['r-add', 'ssr-snowcoal'],
    });
    applyGameAction(
      state,
      'u1',
      { action: 'use', cardId: 'sr-copy', copyCardId: 'r-add', targetId: 'u1' },
      ctx,
    );
    expect(state.members.u1.weeks['2026-11-23'].entertainmentSeconds).toBe(900);

    // 2. 复制雪中送炭（u2 距 28h 差 2.8h -> 减半 1.4h 但硬封顶 +1h = 3600s）
    applyGameAction(
      state,
      'u1',
      { action: 'use', cardId: 'sr-copy', copyCardId: 'ssr-snowcoal', targetId: 'u2' },
      ctx,
    );
    expect(state.members.u2.weeks['2026-11-23'].entertainmentSeconds).toBe(3600);

    // 3. 拒绝复制非白名单卡（如复制卡自身、时间胶囊）或本周未结算卡
    expect(() =>
      applyGameAction(state, 'u1', { action: 'use', cardId: 'sr-copy', copyCardId: 'r-capsule' }, ctx),
    ).toThrow('不支持');
    expect(() =>
      applyGameAction(state, 'u1', { action: 'use', cardId: 'sr-copy', copyCardId: 'sr-redking', targetId: 'u2' }, ctx),
    ).toThrow('只能复制本周已经结算过的主动卡');
  });

  it('回归 PR #23 Bot 评审：跨周团队光环补结算、复制控制卡不缩短已有时长、复制卡保留原卡称号交互', () => {
    // 1. 跨周补结算团队光环：周日达标但周一才首次 advanceGameState，仍应补发到上周
    const auraState = createGameState();
    getPlayerWeek(auraState, 'u1', '2026-11-23');
    getPlayerWeek(auraState, 'u2', '2026-11-23');
    auraState.members.u1.inventory['r-aura'] = 1;
    applyGameAction(
      auraState,
      'u1',
      { action: 'use', cardId: 'r-aura' },
      makeContext({ week: '2026-11-23', recordedSeconds: { u1: 10 * 3600, u2: 20 * 3600 } }),
    );
    advanceGameState(
      auraState,
      makeContext({
        week: '2026-11-30',
        now: Date.parse('2026-12-01T09:00:00+08:00'),
        recordedSeconds: { u1: 0, u2: 0 },
        recordedSecondsByWeek: {
          '2026-11-23': { u1: 20 * 3600, u2: 26 * 3600 },
          '2026-11-30': { u1: 0, u2: 0 },
        },
      }),
    );
    expect(auraState.members.u1.weeks['2026-11-23'].entertainmentSeconds).toBe(1800);
    expect(auraState.members.u2.weeks['2026-11-23'].entertainmentSeconds).toBe(1800);
    expect(auraState.teamAuras).toHaveLength(0);

    // 2. 复制兵粮寸断（1.5h）不应覆盖并缩短原版兵粮寸断（3h）的截止时间
    const ctrlState = createGameState();
    getPlayerWeek(ctrlState, 'u1', '2026-11-23');
    getPlayerWeek(ctrlState, 'u2', '2026-11-23');
    ctrlState.members.u1.inventory['sr-famine'] = 1;
    ctrlState.members.u1.inventory['sr-copy'] = 1;
    const baseNow = Date.parse('2026-11-25T10:00:00+08:00');
    applyGameAction(
      ctrlState,
      'u1',
      { action: 'use', cardId: 'sr-famine', targetId: 'u2' },
      makeContext({ now: baseNow }),
    );
    const fullEnd = ctrlState.members.u2.weeks['2026-11-23'].starvedUntil!;
    applyGameAction(
      ctrlState,
      'u1',
      { action: 'use', cardId: 'sr-copy', copyCardId: 'sr-famine', targetId: 'u2' },
      makeContext({ now: baseNow + 60_000, copyableCardIds: ['sr-famine'] }),
    );
    expect(ctrlState.members.u2.weeks['2026-11-23'].starvedUntil).toBe(fullEnd);

    // 3. 复制卡回执携带 copiedCard 时，称号引擎正确识别其正/负面交互
    const negEvents = extractCardInteractionsFromReceipt({
      actorId: 'u1',
      at: '2026-11-25T10:05:00+08:00',
      result: {
        action: 'use',
        actionCard: { name: '复制卡' },
        copiedCard: { name: '兵粮寸断' },
        effects: [{ target: { id: 'u2' }, kind: 'status', outcome: 'applied' }],
      },
    });
    expect(negEvents).toHaveLength(1);
    expect(negEvents[0].polarity).toBe('negative');

    const posEvents = extractCardInteractionsFromReceipt({
      actorId: 'u1',
      at: '2026-11-25T10:06:00+08:00',
      result: {
        action: 'use',
        actionCard: { name: '复制卡' },
        copiedCard: { name: '五谷丰登' },
        effects: [{ target: { id: 'u2' }, kind: 'status', outcome: 'applied' }],
      },
    });
    expect(posEvents).toHaveLength(1);
    expect(posEvents[0].polarity).toBe('positive');
  });
});
