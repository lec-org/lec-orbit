import { describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
import * as current from '../../src/modules/punch/punch-card-engine.js';
import { assertSameValue, captureStep, makeSeededRng, type StepOutcome } from './harness.js';
import * as legacySnapshot from './legacy/punch-card-engine.legacy.js';

/**
 * 差分测试（Differential Testing）：punch-card-engine 旧实现 vs 当前实现。
 *
 * 基准 commit：24707b1（scripts/materialize-legacy.mjs 生成 legacy 快照）。
 * 拆分完成后删除 legacy 快照，并把这里沉淀的属性测试保留为长期回归。
 */
const legacy = legacySnapshot as unknown as typeof current;

type CardPlayer = current.GameContext['players'][number];
type CardAction = current.GameAction;
type CardScenario = {
  seed: number;
  week: string;
  now: number;
  players: CardPlayer[];
  baseSeconds: Record<string, number>;
  recordedSeconds?: Record<string, number>;
  actorCoinBalance?: number;
  inventories?: Record<string, Record<string, number>>;
  memberPity?: Record<string, { sr?: number; ssr?: number }>;
  actions: Array<{ actorId: string; action: CardAction }>;
};

const WEEK = '2026-11-23';
const NOW = Date.parse('2026-11-25T10:00:00+08:00');
const PLAYER_IDS = ['u1', 'u2', 'u3', 'u4'] as const;
const PLAYERS: CardPlayer[] = [
  { id: 'u1', username: 'alice', name: '爱丽丝', enrollYear: 2025 },
  { id: 'u2', username: 'bob', name: '鲍勃', enrollYear: 2025 },
  { id: 'u3', username: 'charlie', name: '查理', enrollYear: 2024 },
  { id: 'u4', username: 'dave', name: '大卫', enrollYear: 2024 },
];
const BASE_SECONDS = { u1: 10 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 36 * 3600 };
const CARD_IDS = current.CARD_CATALOG.map((card) => card.id);

function runScenario(
  engine: typeof current,
  scenario: CardScenario,
): { outcomes: StepOutcome[]; snapshots: unknown[] } {
  const rng = makeSeededRng(scenario.seed);
  const state = engine.createGameState();

  for (const [id, inventory] of Object.entries(scenario.inventories ?? {})) {
    engine.getPlayerWeek(state, id, scenario.week);
    state.members[id].inventory = { ...inventory };
  }
  for (const [id, pity] of Object.entries(scenario.memberPity ?? {})) {
    engine.getPlayerWeek(state, id, scenario.week);
    if (pity.sr !== undefined) state.members[id].pitySR = pity.sr;
    if (pity.ssr !== undefined) state.members[id].pitySSR = pity.ssr;
  }

  const outcomes: StepOutcome[] = [];
  const snapshots: unknown[] = [];
  for (const { actorId, action } of scenario.actions) {
    const context: current.GameContext = {
      week: scenario.week,
      now: scenario.now,
      players: scenario.players,
      baseSeconds: scenario.baseSeconds,
      recordedSeconds: scenario.recordedSeconds ?? scenario.baseSeconds,
      actorCoinBalance: scenario.actorCoinBalance ?? 0,
      random: rng.random,
      randomInt: rng.randomInt,
    };
    outcomes.push(captureStep(() => engine.applyGameAction(state, actorId, action, context)));
    snapshots.push(structuredClone(state));
  }
  return { outcomes, snapshots };
}

function assertScenarioSame(scenario: CardScenario): void {
  const legacyRun = runScenario(legacy, scenario);
  const currentRun = runScenario(current, scenario);
  assertSameValue(legacyRun.outcomes, currentRun.outcomes, 'applyGameAction 返回结果');
  assertSameValue(legacyRun.snapshots, currentRun.snapshots, 'applyGameAction 后的状态');
}

describe('差分：punch-card-engine 导出契约', () => {
  it('导出名称、纯数据常量与卡池完全一致', () => {
    expect(Object.keys(current).sort()).toEqual(Object.keys(legacy).sort());
    assertSameValue(legacy.CARD_PITY_LIMITS, current.CARD_PITY_LIMITS, 'CARD_PITY_LIMITS');
    assertSameValue(legacy.CARD_SSR_SOFT_PITY_START, current.CARD_SSR_SOFT_PITY_START, 'CARD_SSR_SOFT_PITY_START');
    assertSameValue(legacy.CARD_SSR_SOFT_PITY_STEP_WEIGHT, current.CARD_SSR_SOFT_PITY_STEP_WEIGHT, 'CARD_SSR_SOFT_PITY_STEP_WEIGHT');
    assertSameValue(legacy.CARD_DRAW_WEIGHTS, current.CARD_DRAW_WEIGHTS, 'CARD_DRAW_WEIGHTS');
    assertSameValue(legacy.CARD_DRAW_WEIGHT_TOTAL, current.CARD_DRAW_WEIGHT_TOTAL, 'CARD_DRAW_WEIGHT_TOTAL');
    assertSameValue(legacy.CARD_CONVERSION_RULES, current.CARD_CONVERSION_RULES, 'CARD_CONVERSION_RULES');
    assertSameValue(legacy.CARD_CATALOG, current.CARD_CATALOG, 'CARD_CATALOG');
    assertSameValue(legacy.ASSESSMENT_TARGET_CARDS, current.ASSESSMENT_TARGET_CARDS, 'ASSESSMENT_TARGET_CARDS');
    assertSameValue(legacy.NON_COPYABLE_CARDS, current.NON_COPYABLE_CARDS, 'NON_COPYABLE_CARDS');
    assertSameValue(legacy.BATCH_FUSE_MAX_GROUPS, current.BATCH_FUSE_MAX_GROUPS, 'BATCH_FUSE_MAX_GROUPS');
  });
});

describe('差分：punch-card-engine 固定特征场景', () => {
  it('连续抽卡（单抽/十连混合）全步骤状态与结果一致', () => {
    const actions: CardScenario['actions'] = [];
    for (let i = 0; i < 40; i += 1) {
      actions.push({ actorId: PLAYER_IDS[i % PLAYER_IDS.length], action: { action: 'draw', count: i % 3 === 0 ? 1 : 10 } });
    }
    assertScenarioSame({
      seed: 20261220,
      week: WEEK,
      now: NOW,
      players: PLAYERS,
      baseSeconds: BASE_SECONDS,
      actorCoinBalance: 1_000_000,
      actions,
    });
  });

  it('乐币不足与免费抽卡交错时的错误与状态一致', () => {
    assertScenarioSame({
      seed: 77,
      week: WEEK,
      now: NOW,
      players: PLAYERS,
      baseSeconds: BASE_SECONDS,
      actorCoinBalance: 120,
      actions: [
        { actorId: 'u1', action: { action: 'draw', count: 1 } },
        { actorId: 'u1', action: { action: 'draw', count: 10 } },
        { actorId: 'u2', action: { action: 'draw', count: 10 } },
        { actorId: 'u1', action: { action: 'draw', count: 1 } },
        { actorId: 'u1', action: { action: 'draw', count: 10 } },
      ],
    });
  });

  it('保底边界遍历（SR 30 / SSR 70 及软保底爬坡）一致', () => {
    for (const sr of [0, 1, 28, 29, 30, 68, 69, 70]) {
      for (const ssr of [0, 1, 38, 39, 40, 68, 69, 70]) {
        assertScenarioSame({
          seed: 1000 + sr * 31 + ssr,
          week: WEEK,
          now: NOW,
          players: PLAYERS,
          baseSeconds: BASE_SECONDS,
          actorCoinBalance: 100_000,
          memberPity: { u1: { sr, ssr } },
          actions: [
            { actorId: 'u1', action: { action: 'draw', count: 1 } },
            { actorId: 'u1', action: { action: 'draw', count: 10 } },
          ],
        });
      }
    }
  });

  it('全部 27 张卡牌 × 所有目标组合的 use 行为一致', () => {
    const inventory = Object.fromEntries(CARD_IDS.map((id) => [id, 20]));
    const actions: CardScenario['actions'] = [];
    for (const card of current.CARD_CATALOG) {
      for (const targetId of [undefined, 'u1', 'u2', 'u3', 'u4']) {
        actions.push({
          actorId: 'u1',
          action: {
            action: 'use',
            cardId: card.id,
            ...(targetId ? { targetId } : {}),
            ...(card.id === 'sr-copy' ? { copyCardId: 'r-charity' } : {}),
          },
        });
      }
    }
    assertScenarioSame({
      seed: 4242,
      week: WEEK,
      now: NOW,
      players: PLAYERS,
      baseSeconds: BASE_SECONDS,
      actorCoinBalance: 100_000,
      inventories: { u1: inventory, u2: inventory, u3: inventory, u4: inventory },
      actions,
    });
  });

  it('全部卡牌 fuse/split 与各 boostTier 组合一致', () => {
    const inventory = Object.fromEntries(CARD_IDS.map((id) => [id, 100]));
    const actions: CardScenario['actions'] = [];
    for (const card of current.CARD_CATALOG) {
      for (const boostTier of [0, 1, 2, 3] as const) {
        actions.push({
          actorId: 'u1',
          action: { action: 'fuse', cardId: card.id, secondCardId: card.id, boostTier },
        });
        actions.push({
          actorId: 'u1',
          action: { action: 'split', cardId: card.id, boostTier },
        });
      }
    }
    assertScenarioSame({
      seed: 9999,
      week: WEEK,
      now: NOW,
      players: PLAYERS,
      baseSeconds: BASE_SECONDS,
      actorCoinBalance: 1_000_000,
      inventories: { u1: inventory },
      actions,
    });
  });

  it('批量融卡 fuse-batch 各类品质与组合一致', () => {
    const inventory = Object.fromEntries(CARD_IDS.map((id) => [id, 100]));
    const cardsByRarity = {
      N: CARD_IDS.filter((id) => current.CARD_CATALOG.find((card) => card.id === id)?.rarity === 'N'),
      R: CARD_IDS.filter((id) => current.CARD_CATALOG.find((card) => card.id === id)?.rarity === 'R'),
      SR: CARD_IDS.filter((id) => current.CARD_CATALOG.find((card) => card.id === id)?.rarity === 'SR'),
      SSR: CARD_IDS.filter((id) => current.CARD_CATALOG.find((card) => card.id === id)?.rarity === 'SSR'),
    };
    const actions: CardScenario['actions'] = [];
    for (const rarity of ['N', 'R', 'SR', 'SSR'] as const) {
      const ids = cardsByRarity[rarity];
      if (ids.length === 0) continue;
      actions.push({
        actorId: 'u1',
        action: {
          action: 'fuse-batch',
          rarity,
          pairs: [
            { cardId: ids[0]!, secondCardId: ids[0]! },
            { cardId: ids[0]!, secondCardId: ids[ids.length - 1]! },
          ],
          boostTier: 0,
        },
      });
      actions.push({
        actorId: 'u1',
        action: {
          action: 'fuse-batch',
          rarity,
          pairs: [{ cardId: ids[0]!, secondCardId: ids[0]! }],
          boostTier: 3,
        },
      });
    }
    assertScenarioSame({
      seed: 555,
      week: WEEK,
      now: NOW,
      players: PLAYERS,
      baseSeconds: BASE_SECONDS,
      actorCoinBalance: 1_000_000,
      inventories: { u1: inventory },
      actions,
    });
  });
});

describe('差分：punch-card-engine 随机属性场景', () => {
  const secondsArb = fc.integer({ min: 0, max: 60 * 3600 });
  const baseSecondsArb = fc.record({ u1: secondsArb, u2: secondsArb, u3: secondsArb, u4: secondsArb });
  const inventoryArb = fc
    .array(fc.tuple(fc.constantFrom(...CARD_IDS), fc.integer({ min: 0, max: 3 })), { maxLength: 12 })
    .map((entries) => Object.fromEntries(entries) as Record<string, number>);
  const playerIdArb = fc.constantFrom(...PLAYER_IDS);

  const drawActionArb = fc.record({
    action: fc.constant('draw' as const),
    count: fc.constantFrom(1 as const, 10 as const),
  });
  const useActionArb = fc.record({
    action: fc.constant('use' as const),
    cardId: fc.constantFrom(...CARD_IDS),
    targetId: fc.option(playerIdArb, { nil: undefined }),
    secondTargetId: fc.option(playerIdArb, { nil: undefined }),
    copyCardId: fc.option(fc.constantFrom(...CARD_IDS), { nil: undefined }),
  });
  const giftActionArb = fc.record({
    action: fc.constant('gift' as const),
    cardId: fc.constantFrom(...CARD_IDS),
    targetId: playerIdArb,
  });
  const conversionActionArb = fc.record({
    action: fc.constantFrom('fuse' as const, 'split' as const),
    cardId: fc.constantFrom(...CARD_IDS),
    secondCardId: fc.constantFrom(...CARD_IDS),
    boost: fc.boolean(),
    boostTier: fc.constantFrom(0 as const, 1 as const, 2 as const, 3 as const),
  });
  const batchFuseActionArb = fc.record({
    action: fc.constant('fuse-batch' as const),
    rarity: fc.constantFrom('N' as const, 'R' as const, 'SR' as const, 'SSR' as const),
    pairs: fc.array(
      fc.record({ cardId: fc.constantFrom(...CARD_IDS), secondCardId: fc.constantFrom(...CARD_IDS) }),
      { minLength: 1, maxLength: 3 },
    ),
    boostTier: fc.constantFrom(0 as const, 1 as const, 2 as const, 3 as const),
  });
  const actionArb = fc.oneof(
    drawActionArb,
    useActionArb,
    giftActionArb,
    conversionActionArb,
    batchFuseActionArb,
  ) as unknown as fc.Arbitrary<CardAction>;

  const scenarioArb: fc.Arbitrary<CardScenario> = fc
    .record({
      seed: fc.integer({ min: 1, max: 0x7fffffff }),
      now: fc.integer({
        min: Date.parse('2026-11-18T00:00:00+08:00'),
        max: Date.parse('2026-11-30T23:59:59+08:00'),
      }),
      baseSeconds: baseSecondsArb,
      actorCoinBalance: fc.integer({ min: 0, max: 20_000 }),
      inventories: fc
        .array(fc.tuple(playerIdArb, inventoryArb), { maxLength: 4 })
        .map((entries) => Object.fromEntries(entries) as Record<string, Record<string, number>>),
      actions: fc.array(
        fc.record({ actorId: playerIdArb, action: actionArb }),
        { minLength: 1, maxLength: 8 },
      ),
    })
    .map((scenario) => ({
      ...scenario,
      week: WEEK,
      players: PLAYERS,
    }));

  it('随机生成 150 组场景（抽卡/用卡/赠礼/融拆/批量融卡/余额不足）结果完全一致', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        assertScenarioSame(scenario);
        return true;
      }),
      { numRuns: 150, seed: 20261220 },
    );
  });
});
