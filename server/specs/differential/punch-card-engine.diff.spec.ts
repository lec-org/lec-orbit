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
  weekOverrides?: Array<{ userId: string; weekKey: string; patch: Partial<current.PlayerWeek> }>;
  memberOverrides?: Array<{ userId: string; patch: Partial<current.PlayerState> }>;
  randomIntOverride?: (maxExclusive: number) => number;
  useRandomFallback?: boolean;
  statePatch?: Partial<Pick<current.GameState, 'links' | 'teamAuras'>>;
  contextExtras?: {
    sessions?: current.GameContext['sessions'];
    recordedSecondsByWeek?: current.GameContext['recordedSecondsByWeek'];
    copyableCardIds?: current.GameContext['copyableCardIds'];
    effects?: current.GameContext['effects'];
    defenses?: current.GameContext['defenses'];
    assessmentYears?: current.GameContext['assessmentYears'];
  };
  actions: Array<{ actorId: string; action: CardAction; week?: string; now?: number }>;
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
  for (const override of scenario.memberOverrides ?? []) {
    engine.getPlayerWeek(state, override.userId, scenario.week);
    const member = state.members[override.userId];
    const { weeks: _weeks, ...patch } = structuredClone(override.patch);
    Object.assign(member, patch);
  }
  for (const override of scenario.weekOverrides ?? []) {
    engine.getPlayerWeek(state, override.userId, override.weekKey);
    Object.assign(state.members[override.userId].weeks[override.weekKey], structuredClone(override.patch));
  }
  if (scenario.statePatch) {
    Object.assign(state, structuredClone(scenario.statePatch));
  }

  const outcomes: StepOutcome[] = [];
  const snapshots: unknown[] = [];
  for (const { actorId, action, week: stepWeek, now: stepNow } of scenario.actions) {
    const context: current.GameContext = {
      week: stepWeek ?? scenario.week,
      now: stepNow ?? scenario.now,
      players: scenario.players,
      baseSeconds: scenario.baseSeconds,
      recordedSeconds: scenario.recordedSeconds ?? scenario.baseSeconds,
      actorCoinBalance: scenario.actorCoinBalance ?? 0,
      ...(scenario.contextExtras ?? {}),
      random: rng.random,
      ...(scenario.randomIntOverride
        ? { randomInt: scenario.randomIntOverride }
        : scenario.useRandomFallback
          ? {}
          : { randomInt: rng.randomInt }),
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

describe('差分：punch-card-engine 导出工具函数', () => {
  it('卡牌编号/目标模式/权重/保底/复制规则与随机函数一致', () => {
    const ids = [
      ...CARD_IDS,
      ...CARD_IDS.map((_, index) => `card-${String(index + 1).padStart(2, '0')}`),
      '',
      '  ',
      'unknown-card',
    ];
    for (const id of ids) {
      assertSameValue(legacy.toPublicCardId(id), current.toPublicCardId(id), `toPublicCardId(${id})`);
      assertSameValue(legacy.getCardTargetMode(id), current.getCardTargetMode(id), `getCardTargetMode(${id})`);
      assertSameValue(legacy.resolveInternalCardId(id), current.resolveInternalCardId(id), `resolveInternalCardId(${id})`);
      assertSameValue(legacy.isCardCopyable(id), current.isCardCopyable(id), `isCardCopyable(${id})`);
    }
    assertSameValue(
      legacy.resolveInternalCardId(undefined),
      current.resolveInternalCardId(undefined),
      'resolveInternalCardId(undefined)',
    );
    for (const pity of [0, 1, 39, 40, 68, 69, 70, 100]) {
      assertSameValue(
        legacy.getEffectiveCardDrawWeights(pity),
        current.getEffectiveCardDrawWeights(pity),
        `getEffectiveCardDrawWeights(${pity})`,
      );
    }
    for (const input of [
      {},
      { boost: true },
      { boost: false },
      { boostTier: 0 as const },
      { boostTier: 1 as const, boost: false },
      { boostTier: 3 as const, boost: true },
    ]) {
      assertSameValue(
        legacy.resolveConversionBoostTier(input),
        current.resolveConversionBoostTier(input),
        'resolveConversionBoostTier',
      );
    }
    const legacyRandom = legacy.seededCardRandom('secret-key', 'round-key');
    const currentRandom = current.seededCardRandom('secret-key', 'round-key');
    for (let i = 0; i < 8; i += 1) {
      assertSameValue(legacyRandom(), currentRandom(), `seededCardRandom[${i}]`);
    }
    for (const raw of [
      null,
      undefined,
      {},
      { members: {}, links: [] },
      {
        members: { u1: { inventory: {} } },
        links: [{ a: 'a', b: 'b', week: WEEK, createdBy: 'u1' }],
        teamAuras: [],
      },
    ]) {
      assertSameValue(
        legacy.normalizeGameState(raw as Record<string, unknown> | null | undefined),
        current.normalizeGameState(raw as Record<string, unknown> | null | undefined),
        'normalizeGameState',
      );
    }
    const makeState = (engine: typeof current) => {
      const state = engine.createGameState();
      const week = engine.getPlayerWeek(state, 'u1', WEEK);
      week.paidDrawsUsed = 3;
      week.extraPaidDrawLimit = 2;
      return state;
    };
    const recordedCases: Array<Record<string, number>> = [{}, { u1: 0 }, { u1: 24 * 3600 }, { u1: 40 * 3600 }];
    for (const recorded of recordedCases) {
      const baseContext = {
        week: WEEK,
        now: NOW,
        players: PLAYERS,
        baseSeconds: BASE_SECONDS,
        recordedSeconds: recorded,
        actorCoinBalance: 0,
        random: () => 0.5,
        randomInt: (max: number) => max - 1,
      };
      assertSameValue(
        legacy.getWeeklyPaidDrawLimitBreakdown(makeState(legacy), baseContext, 'u1'),
        current.getWeeklyPaidDrawLimitBreakdown(makeState(current), baseContext, 'u1'),
        `getWeeklyPaidDrawLimitBreakdown(${JSON.stringify(recorded)})`,
      );
    }
  });
});

describe('差分：punch-card-engine 跨周与上下文分支', () => {
  it('跨周状态、时间胶囊跨周返还与周更结算一致', () => {
    const nextWeek = '2026-11-30';
    const nextNow = NOW + 7 * 86400000;
    const inventory = Object.fromEntries(CARD_IDS.map((id) => [id, 10]));
    assertScenarioSame({
      seed: 20261130,
      week: WEEK,
      now: NOW,
      players: PLAYERS,
      baseSeconds: BASE_SECONDS,
      actorCoinBalance: 100_000,
      inventories: { u1: inventory, u2: inventory },
      weekOverrides: [
        { userId: 'u1', weekKey: '2026-11-16', patch: { accelerationAt: NOW - 10 * 86400000 } },
      ],
      actions: [
        { actorId: 'u1', action: { action: 'use', cardId: 'r-capsule' } },
        { actorId: 'u1', action: { action: 'draw', count: 1 } },
        { actorId: 'u1', action: { action: 'draw', count: 10 }, week: nextWeek, now: nextNow },
        { actorId: 'u1', action: { action: 'fuse', cardId: 'n-shield', secondCardId: 'n-shield' }, week: nextWeek, now: nextNow + 3600000 },
      ],
    });
  });

  it('加速卡结算（普通/减半/已结算/无会话）一致', () => {
    assertScenarioSame({
      seed: 888,
      week: WEEK,
      now: NOW,
      players: PLAYERS,
      baseSeconds: BASE_SECONDS,
      actorCoinBalance: 100_000,
      weekOverrides: [
        { userId: 'u1', weekKey: WEEK, patch: { accelerationAt: NOW - 3600000 } },
        { userId: 'u2', weekKey: WEEK, patch: { accelerationAt: NOW - 3600000, accelerationHalf: true } },
        { userId: 'u3', weekKey: WEEK, patch: { accelerationAt: NOW - 3600000, boostedSessionIds: ['s3'] } },
        { userId: 'u4', weekKey: WEEK, patch: { accelerationAt: NOW - 3600000 } },
      ],
      contextExtras: {
        sessions: [
          { id: 's1', userId: 'u1', checkOutAt: NOW - 1800000, durationSeconds: 3600, weekKey: WEEK },
          { id: 's2', userId: 'u2', checkOutAt: NOW - 1800000, durationSeconds: 3600, weekKey: WEEK },
          { id: 's3', userId: 'u3', checkOutAt: NOW - 1800000, durationSeconds: 3600, weekKey: WEEK },
        ],
      },
      actions: [
        { actorId: 'u1', action: { action: 'draw', count: 1 } },
        { actorId: 'u4', action: { action: 'draw', count: 1 } },
      ],
    });
  });

  it('付费上限/免费次数/赠礼抽/兵粮/锁定/无懈可击等周状态分支一致', () => {
    const inventory = Object.fromEntries(CARD_IDS.map((id) => [id, 10]));
    assertScenarioSame({
      seed: 123456,
      week: WEEK,
      now: NOW,
      players: PLAYERS,
      baseSeconds: BASE_SECONDS,
      recordedSeconds: { u1: 40 * 3600, u2: 0, u3: 0, u4: 0 },
      actorCoinBalance: 5000,
      inventories: { u1: inventory, u2: inventory, u3: inventory, u4: inventory },
      weekOverrides: [
        { userId: 'u1', weekKey: WEEK, patch: { freeUsed: 2, paidDrawsUsed: 20, extraPaidDrawLimit: 2 } },
        { userId: 'u2', weekKey: WEEK, patch: { freeUsed: 1, bonusDraws: 2, starvedUntil: NOW + 3600000 } },
        { userId: 'u3', weekKey: WEEK, patch: { lockedUntil: NOW + 3600000, immuneUntil: NOW + 3600000 } },
        { userId: 'u4', weekKey: WEEK, patch: { capsuleStored: true, snowCoalReceived: true, gambleDailyNetSeconds: { '2026-11-25': 7200 } } },
      ],
      contextExtras: {
        copyableCardIds: ['r-charity', 'sr-lightning'],
        assessmentYears: [2024, 2025],
        recordedSecondsByWeek: { [WEEK]: { u1: 40 * 3600 } },
      },
      actions: [
        { actorId: 'u1', action: { action: 'draw', count: 1 } },
        { actorId: 'u1', action: { action: 'draw', count: 10 } },
        { actorId: 'u2', action: { action: 'draw', count: 1 } },
        { actorId: 'u2', action: { action: 'use', cardId: 'n-reduce', targetId: 'u1' } },
        { actorId: 'u3', action: { action: 'use', cardId: 'n-reduce', targetId: 'u1' } },
        { actorId: 'u3', action: { action: 'use', cardId: 'ssr-invincible' } },
        { actorId: 'u4', action: { action: 'use', cardId: 'r-capsule' } },
        { actorId: 'u4', action: { action: 'use', cardId: 'ssr-snowcoal', targetId: 'u1' } },
        { actorId: 'u4', action: { action: 'use', cardId: 'n-gamble' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'sr-copy', copyCardId: 'r-charity' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'sr-copy', copyCardId: 'sr-copy' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'sr-copy', copyCardId: 'ssr-arrows' } },
        { actorId: 'u2', action: { action: 'gift', cardId: 'n-shield', targetId: 'u1' } },
        { actorId: 'u4', action: { action: 'use', cardId: 'n-acceleration' } },
        { actorId: 'u4', action: { action: 'use', cardId: 'n-acceleration' } },
      ],
    });
  });
});

describe('差分：punch-card-engine 多分支定向场景', () => {
  const FULL_INVENTORY: Record<string, number> = Object.fromEntries(CARD_IDS.map((id) => [id, 20]));
  const SAME_GRADE_PLAYERS: CardPlayer[] = [
    { id: 'u1', username: 'alice', name: '爱丽丝', enrollYear: 2025 },
    { id: 'u2', username: 'bob', name: '鲍勃', enrollYear: 2025 },
    { id: 'u3', username: 'alice', name: '爱丽丝二号', enrollYear: 2025 },
    { id: 'u4', username: 'dave', name: '大卫', enrollYear: 2025 },
  ];

  it('同年级四人场景：全部卡牌 × 多目标/第二目标/复制目标一致', () => {
    const actions: CardScenario['actions'] = [];
    for (const card of current.CARD_CATALOG) {
      for (const targetId of ['u1', 'u2', 'u3', 'u4']) {
        actions.push({
          actorId: 'u1',
          action: {
            action: 'use',
            cardId: card.id,
            targetId,
            ...(card.id === 'sr-chain' ? { secondTargetId: 'u3' } : {}),
            ...(card.id === 'sr-copy' ? { copyCardId: 'sr-again' } : {}),
          },
        });
      }
    }
    assertScenarioSame({
      seed: 777,
      week: WEEK,
      now: NOW,
      players: SAME_GRADE_PLAYERS,
      baseSeconds: { u1: 20 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 10 * 3600 },
      recordedSeconds: { u1: 20 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 10 * 3600 },
      actorCoinBalance: 1_000_000,
      inventories: { u1: FULL_INVENTORY, u2: FULL_INVENTORY, u3: FULL_INVENTORY, u4: FULL_INVENTORY },
      actions,
    });
  });

  it('防御/免疫/锁定/兵粮/因果等交互分支一致', () => {
    assertScenarioSame({
      seed: 31415,
      week: WEEK,
      now: NOW,
      players: SAME_GRADE_PLAYERS,
      baseSeconds: { u1: 20 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 10 * 3600 },
      recordedSeconds: { u1: 20 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 10 * 3600 },
      actorCoinBalance: 10_000,
      inventories: { u1: FULL_INVENTORY, u2: FULL_INVENTORY, u3: FULL_INVENTORY, u4: FULL_INVENTORY },
      weekOverrides: [
        { userId: 'u2', weekKey: WEEK, patch: { starvedUntil: NOW + 3_600_000 } },
        { userId: 'u3', weekKey: WEEK, patch: { immuneUntil: NOW + 3_600_000 } },
        { userId: 'u4', weekKey: WEEK, patch: { lockedUntil: NOW + 3_600_000 } },
      ],
      actions: [
        { actorId: 'u1', action: { action: 'use', cardId: 'r-thief', targetId: 'u2' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'r-steal', targetId: 'u2' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'n-reduce' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'r-skip', targetId: 'u2' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'sr-famine', targetId: 'u3' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'ssr-arrows', targetId: 'u2' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'sr-chain', targetId: 'u2', secondTargetId: 'u3' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'sr-invasion' } },
        { actorId: 'u3', action: { action: 'use', cardId: 'ssr-invincible' } },
        { actorId: 'u4', action: { action: 'use', cardId: 'n-acceleration' } },
        { actorId: 'u2', action: { action: 'use', cardId: 'r-mystery' } },
        { actorId: 'u2', action: { action: 'use', cardId: 'r-capsule' } },
      ],
    });
  });

  it('随机数序列定向：再来亿次 99 档与复制减半、赌卡胜负与每日上限一致', () => {
    assertScenarioSame({
      seed: 1,
      week: WEEK,
      now: NOW,
      players: SAME_GRADE_PLAYERS,
      baseSeconds: { u1: 20 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 30 * 3600 },
      recordedSeconds: { u1: 20 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 30 * 3600 },
      actorCoinBalance: 10_000,
      inventories: { u1: FULL_INVENTORY, u2: FULL_INVENTORY, u3: FULL_INVENTORY, u4: FULL_INVENTORY },
      weekOverrides: [
        {
          userId: 'u4',
          weekKey: WEEK,
          patch: { gambleDailyNetSeconds: { '2026-11-25': 7200 }, capsuleStored: true, snowCoalReceived: true },
        },
      ],
      randomIntOverride: (maxExclusive) => maxExclusive - 1,
      actions: [
        { actorId: 'u1', action: { action: 'use', cardId: 'sr-again' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'sr-copy', copyCardId: 'sr-again' } },
        { actorId: 'u2', action: { action: 'use', cardId: 'n-gamble' } },
        { actorId: 'u3', action: { action: 'use', cardId: 'n-gamble' } },
        { actorId: 'u4', action: { action: 'use', cardId: 'n-gamble' } },
      ],
    });
    assertScenarioSame({
      seed: 2,
      week: WEEK,
      now: NOW,
      players: SAME_GRADE_PLAYERS,
      baseSeconds: { u1: 20 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 30 * 3600 },
      recordedSeconds: { u1: 20 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 30 * 3600 },
      actorCoinBalance: 10_000,
      inventories: { u1: FULL_INVENTORY, u2: FULL_INVENTORY, u3: FULL_INVENTORY, u4: FULL_INVENTORY },
      randomIntOverride: () => 0,
      actions: [
        { actorId: 'u1', action: { action: 'use', cardId: 'n-gamble' } },
        { actorId: 'u2', action: { action: 'use', cardId: 'n-gamble' } },
      ],
    });
  });

  it('团队光环同周结算/跨周补结算/重复触发一致', () => {
    assertScenarioSame({
      seed: 2718,
      week: WEEK,
      now: NOW,
      players: SAME_GRADE_PLAYERS,
      baseSeconds: { u1: 20 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 30 * 3600 },
      recordedSeconds: { u1: 40 * 3600, u2: 40 * 3600, u3: 40 * 3600, u4: 40 * 3600 },
      actorCoinBalance: 10_000,
      inventories: { u1: FULL_INVENTORY, u2: FULL_INVENTORY, u3: FULL_INVENTORY, u4: FULL_INVENTORY },
      statePatch: {
        teamAuras: [
          { week: '2026-11-16', enrollYear: 2025, createdBy: 'u1', settled: false },
          { week: '2026-11-16', enrollYear: 2024, createdBy: 'u3', settled: false },
        ],
        links: [{ a: 'u1', b: 'u2', week: WEEK, createdBy: 'u1' }],
      },
      contextExtras: {
        recordedSecondsByWeek: {
          [WEEK]: { u1: 40 * 3600, u2: 40 * 3600, u3: 40 * 3600, u4: 40 * 3600 },
          '2026-11-16': { u1: 40 * 3600, u2: 40 * 3600, u3: 40 * 3600, u4: 40 * 3600 },
        },
      },
      actions: [
        { actorId: 'u1', action: { action: 'use', cardId: 'r-aura' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'r-aura' } },
        { actorId: 'u2', action: { action: 'draw', count: 1 } },
      ],
    });
  });

  it('非法参数与不支持操作（count/actorId/action）一致抛错', () => {
    for (const [actorId, action] of [
      ['u1', { action: 'draw', count: 2 }],
      ['u1', { action: 'use', count: 10, cardId: 'n-reduce' }],
      ['missing', { action: 'draw', count: 1 }],
      ['u1', { action: 'unknown' }],
    ] as Array<[string, unknown]>) {
      const makeRun = (engine: typeof current) => {
        const state = engine.createGameState();
        engine.getPlayerWeek(state, 'u1', WEEK);
        state.members.u1.inventory = { ...FULL_INVENTORY };
        const context: current.GameContext = {
          week: WEEK,
          now: NOW,
          players: SAME_GRADE_PLAYERS,
          baseSeconds: { u1: 20 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 30 * 3600 },
          recordedSeconds: { u1: 20 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 30 * 3600 },
          actorCoinBalance: 1000,
          random: () => 0.5,
          randomInt: (maxExclusive) => maxExclusive - 1,
        };
        const outcome = captureStep(() =>
          engine.applyGameAction(state, actorId, action as CardAction, context),
        );
        return { outcome, state };
      };
      const legacyRun = makeRun(legacy);
      const currentRun = makeRun(current);
      assertSameValue(currentRun.outcome, legacyRun.outcome, `非法参数 ${JSON.stringify(action)} 结果`);
      assertSameValue(currentRun.state, legacyRun.state, `非法参数 ${JSON.stringify(action)} 后状态`);
    }
  });

  it('r-capsule 时长不足与重复封存、ssr-snowcoal 区间/减半/零加成、ssr-explode 时长边界一致', () => {
    assertScenarioSame({
      seed: 999,
      week: WEEK,
      now: NOW,
      players: SAME_GRADE_PLAYERS,
      baseSeconds: { u1: 1800, u2: 30 * 3600, u3: 36 * 3600, u4: 0 },
      recordedSeconds: { u1: 1800, u2: 30 * 3600, u3: 36 * 3600, u4: 0 },
      actorCoinBalance: 10_000,
      inventories: { u1: FULL_INVENTORY, u2: FULL_INVENTORY, u3: FULL_INVENTORY, u4: FULL_INVENTORY },
      weekOverrides: [
        { userId: 'u2', weekKey: WEEK, patch: { capsuleStored: true, snowCoalReceived: true } },
      ],
      actions: [
        { actorId: 'u1', action: { action: 'use', cardId: 'r-capsule' } },
        { actorId: 'u2', action: { action: 'use', cardId: 'r-capsule' } },
        { actorId: 'u2', action: { action: 'use', cardId: 'ssr-snowcoal', targetId: 'u1' } },
        { actorId: 'u2', action: { action: 'use', cardId: 'ssr-snowcoal', targetId: 'u3' } },
        { actorId: 'u2', action: { action: 'use', cardId: 'sr-copy', copyCardId: 'ssr-snowcoal' } },
        { actorId: 'u4', action: { action: 'use', cardId: 'ssr-explode', targetId: 'u2' } },
        { actorId: 'u4', action: { action: 'use', cardId: 'ssr-snowcoal', targetId: 'u2' } },
      ],
    });
  });

  it('随机源回退、非法随机值、空批量融卡与复制特殊卡一致', () => {
    assertScenarioSame({
      seed: 424242,
      week: WEEK,
      now: NOW,
      players: SAME_GRADE_PLAYERS,
      baseSeconds: { u1: 26 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 30 * 3600 },
      recordedSeconds: { u1: 26 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 30 * 3600 },
      actorCoinBalance: 10_000,
      inventories: { u1: FULL_INVENTORY },
      useRandomFallback: true,
      actions: [
        { actorId: 'u1', action: { action: 'draw', count: 1 } },
        { actorId: 'u1', action: { action: 'draw', count: 10 } },
        { actorId: 'u1', action: { action: 'use', cardId: 'sr-again' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'n-reduce' } },
      ],
    });
    assertScenarioSame({
      seed: 11,
      week: WEEK,
      now: NOW,
      players: SAME_GRADE_PLAYERS,
      baseSeconds: { u1: 20 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 30 * 3600 },
      recordedSeconds: { u1: 20 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 30 * 3600 },
      actorCoinBalance: 10_000,
      inventories: { u1: FULL_INVENTORY },
      randomIntOverride: (maxExclusive) => maxExclusive,
      actions: [{ actorId: 'u1', action: { action: 'draw', count: 1 } }],
    });
    assertScenarioSame({
      seed: 12,
      week: WEEK,
      now: NOW,
      players: SAME_GRADE_PLAYERS,
      baseSeconds: { u1: 20 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 30 * 3600 },
      recordedSeconds: { u1: 20 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 30 * 3600 },
      actorCoinBalance: 10_000,
      inventories: { u1: FULL_INVENTORY },
      actions: [
        { actorId: 'u1', action: { action: 'fuse-batch', rarity: 'N', pairs: [] } },
        {
          actorId: 'u1',
          action: {
            action: 'fuse-batch',
            rarity: 'N',
            pairs: Array.from({ length: 11 }, () => ({ cardId: 'n-shield', secondCardId: 'n-shield' })),
          },
        },
      ],
    });
    assertScenarioSame({
      seed: 13,
      week: WEEK,
      now: NOW,
      players: SAME_GRADE_PLAYERS,
      baseSeconds: { u1: 26 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 0 },
      recordedSeconds: { u1: 26 * 3600, u2: 30 * 3600, u3: 36 * 3600, u4: 0 },
      actorCoinBalance: 10_000,
      inventories: {
        u1: { 'sr-copy': 20, 'r-steal': 20 },
        u2: {},
        u3: {},
      },
      weekOverrides: [
        { userId: 'u1', weekKey: WEEK, patch: { immuneUntil: NOW + 3_600_000 } },
      ],
      actions: [
        { actorId: 'u1', action: { action: 'use', cardId: 'sr-copy', copyCardId: 'n-acceleration' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'sr-copy', copyCardId: 'r-skip', targetId: 'u2' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'sr-copy', copyCardId: 'sr-famine', targetId: 'u2' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'sr-copy', copyCardId: 'ssr-invincible' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'r-steal', targetId: 'u2' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'sr-copy', copyCardId: 'ssr-explode', targetId: 'u4' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'sr-copy', copyCardId: 'ssr-snowcoal', targetId: 'u1' } },
        { actorId: 'u1', action: { action: 'use', cardId: 'sr-copy', copyCardId: 'ssr-snowcoal', targetId: 'u2' } },
      ],
    });
  });
});

describe('差分：punch-card-engine 随机属性场景', () => {
  const FULL_INVENTORY: Record<string, number> = Object.fromEntries(CARD_IDS.map((id) => [id, 20]));
  const cardsByRarity = {
    N: CARD_IDS.filter((id) => current.CARD_CATALOG.find((card) => card.id === id)?.rarity === 'N'),
    R: CARD_IDS.filter((id) => current.CARD_CATALOG.find((card) => card.id === id)?.rarity === 'R'),
    SR: CARD_IDS.filter((id) => current.CARD_CATALOG.find((card) => card.id === id)?.rarity === 'SR'),
    SSR: CARD_IDS.filter((id) => current.CARD_CATALOG.find((card) => card.id === id)?.rarity === 'SSR'),
  };
  const secondsArb = fc.integer({ min: 0, max: 60 * 3600 });
  const baseSecondsArb = fc.record({ u1: secondsArb, u2: secondsArb, u3: secondsArb, u4: secondsArb });
  const sparseInventoryArb = fc
    .array(fc.tuple(fc.constantFrom(...CARD_IDS), fc.integer({ min: 0, max: 3 })), { maxLength: 12 })
    .map((entries) => Object.fromEntries(entries) as Record<string, number>);
  const inventoryArb = fc.oneof(fc.constant(FULL_INVENTORY), sparseInventoryArb);
  const playerIdArb = fc.constantFrom(...PLAYER_IDS);
  const weekKeyArb = fc.constantFrom(WEEK, '2026-11-16', '2026-11-30');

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
  const batchFuseActionArb = fc.oneof(
    ...(['N', 'R', 'SR', 'SSR'] as const).map((rarity) =>
      fc.record({
        action: fc.constant('fuse-batch' as const),
        rarity: fc.constant(rarity),
        pairs: fc.array(
          fc.record({
            cardId: fc.constantFrom(...cardsByRarity[rarity]),
            secondCardId: fc.constantFrom(...cardsByRarity[rarity]),
          }),
          { minLength: 1, maxLength: 3 },
        ),
        boostTier: fc.constantFrom(0 as const, 1 as const, 2 as const, 3 as const),
      }),
    ),
  );
  const actionArb = fc.oneof(
    drawActionArb,
    useActionArb,
    giftActionArb,
    conversionActionArb,
    batchFuseActionArb,
  ) as unknown as fc.Arbitrary<CardAction>;

  // 周状态补丁：依赖 now 时间偏移的字段先生成相对偏移，再在 map 中转成绝对时间。
  type WeekPatchDraft =
    | { kind: 'acceleration'; offsetMs: number; half: boolean }
    | { kind: 'draws'; freeUsed: number; paidDrawsUsed: number; extraPaidDrawLimit: number; bonusDraws: number }
    | { kind: 'timed'; starvedOffsetMs?: number; lockedOffsetMs?: number; immuneOffsetMs?: number }
    | { kind: 'flags'; capsuleStored: boolean; snowCoalReceived: boolean }
    | { kind: 'boosted'; ids: string[] }
    | { kind: 'gamble'; netSeconds: number };
  const weekPatchDraftArb: fc.Arbitrary<WeekPatchDraft> = fc.oneof(
    fc.record({
      kind: fc.constant('acceleration' as const),
      offsetMs: fc.integer({ min: -7200000, max: 7200000 }),
      half: fc.boolean(),
    }),
    fc.record({
      kind: fc.constant('draws' as const),
      freeUsed: fc.integer({ min: 0, max: 2 }),
      paidDrawsUsed: fc.integer({ min: 0, max: 25 }),
      extraPaidDrawLimit: fc.integer({ min: 0, max: 6 }),
      bonusDraws: fc.integer({ min: 0, max: 3 }),
    }),
    fc.record({
      kind: fc.constant('timed' as const),
      starvedOffsetMs: fc.option(fc.integer({ min: -3600000, max: 3600000 }), { nil: undefined }),
      lockedOffsetMs: fc.option(fc.integer({ min: -3600000, max: 3600000 }), { nil: undefined }),
      immuneOffsetMs: fc.option(fc.integer({ min: -3600000, max: 3600000 }), { nil: undefined }),
    }),
    fc.record({
      kind: fc.constant('flags' as const),
      capsuleStored: fc.boolean(),
      snowCoalReceived: fc.boolean(),
    }),
    fc.record({
      kind: fc.constant('boosted' as const),
      ids: fc.array(fc.constantFrom('s1', 's2', 's3'), { maxLength: 2 }),
    }),
    fc.record({
      kind: fc.constant('gamble' as const),
      netSeconds: fc.integer({ min: -14400, max: 14400 }),
    }),
  );

  const rawScenarioArb = fc.record({
    seed: fc.integer({ min: 1, max: 0x7fffffff }),
    baseNow: fc.integer({
      min: Date.parse('2026-11-18T00:00:00+08:00'),
      max: Date.parse('2026-11-30T23:59:59+08:00'),
    }),
    weekShift: fc.constantFrom(0, 7),
    baseSeconds: baseSecondsArb,
    actorCoinBalance: fc.integer({ min: 0, max: 20_000 }),
    inventories: fc
      .array(fc.tuple(playerIdArb, inventoryArb), { maxLength: 4 })
      .map((entries) => Object.fromEntries(entries) as Record<string, Record<string, number>>),
    weekOverrides: fc.array(
      fc.record({
        userId: playerIdArb,
        weekKey: weekKeyArb,
        patch: weekPatchDraftArb,
      }),
      { maxLength: 4 },
    ),
    pity: fc.option(
      fc.record({
        userId: playerIdArb,
        sr: fc.constantFrom(0, 1, 28, 29, 30, 68, 69, 70),
        ssr: fc.constantFrom(0, 1, 38, 39, 40, 68, 69, 70),
      }),
      { nil: undefined },
    ),
    copyable: fc.option(fc.array(fc.constantFrom(...CARD_IDS), { maxLength: 4 }), { nil: undefined }),
    sessions: fc.option(
      fc.array(
        fc.record({
          id: fc.constantFrom('s1', 's2', 's3', 's4'),
          userId: playerIdArb,
          offsetMs: fc.integer({ min: -7200000, max: 7200000 }),
          durationSeconds: fc.integer({ min: 0, max: 20000 }),
          weekKey: weekKeyArb,
        }),
        { maxLength: 3 },
      ),
      { nil: undefined },
    ),
    assessmentYears: fc.option(
      fc.array(fc.constantFrom(2023, 2024, 2025, 2026), { maxLength: 3 }),
      { nil: undefined },
    ),
    actions: fc.array(
      fc.record({ actorId: playerIdArb, action: actionArb }),
      { minLength: 1, maxLength: 10 },
    ),
  });

  function materializePatch(draft: WeekPatchDraft, now: number): Partial<current.PlayerWeek> {
    switch (draft.kind) {
      case 'acceleration':
        return {
          accelerationAt: now + draft.offsetMs,
          ...(draft.half ? { accelerationHalf: true } : {}),
        };
      case 'draws':
        return {
          freeUsed: draft.freeUsed,
          paidDrawsUsed: draft.paidDrawsUsed,
          extraPaidDrawLimit: draft.extraPaidDrawLimit,
          bonusDraws: draft.bonusDraws,
        };
      case 'timed':
        return {
          ...(draft.starvedOffsetMs !== undefined ? { starvedUntil: now + draft.starvedOffsetMs } : {}),
          ...(draft.lockedOffsetMs !== undefined ? { lockedUntil: now + draft.lockedOffsetMs } : {}),
          ...(draft.immuneOffsetMs !== undefined ? { immuneUntil: now + draft.immuneOffsetMs } : {}),
        };
      case 'flags':
        return { capsuleStored: draft.capsuleStored, snowCoalReceived: draft.snowCoalReceived };
      case 'boosted':
        return { boostedSessionIds: draft.ids };
      case 'gamble': {
        const dayKey = new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
        return { gambleDailyNetSeconds: { [dayKey]: draft.netSeconds } };
      }
    }
  }

  const scenarioArb: fc.Arbitrary<CardScenario> = rawScenarioArb.map((raw) => {
    const week = raw.weekShift === 0 ? WEEK : '2026-11-30';
    const now = raw.baseNow + raw.weekShift * 86400000;
    const contextExtras: CardScenario['contextExtras'] = {};
    if (raw.copyable) contextExtras.copyableCardIds = raw.copyable;
    if (raw.assessmentYears) contextExtras.assessmentYears = raw.assessmentYears;
    if (raw.sessions) {
      contextExtras.sessions = raw.sessions.map((session) => ({
        id: session.id,
        userId: session.userId,
        checkOutAt: now + session.offsetMs,
        durationSeconds: session.durationSeconds,
        weekKey: session.weekKey,
      }));
    }
    return {
      seed: raw.seed,
      week,
      now,
      players: PLAYERS,
      baseSeconds: raw.baseSeconds,
      actorCoinBalance: raw.actorCoinBalance,
      inventories: raw.inventories,
      ...(raw.pity
        ? { memberPity: { [raw.pity.userId]: { sr: raw.pity.sr, ssr: raw.pity.ssr } } }
        : {}),
      weekOverrides: raw.weekOverrides.map((override) => ({
        userId: override.userId,
        weekKey: override.weekKey === WEEK && raw.weekShift === 7 ? '2026-11-23' : override.weekKey,
        patch: materializePatch(override.patch, now),
      })),
      ...(Object.keys(contextExtras).length > 0 ? { contextExtras } : {}),
      // 部分场景把奇数步切到相邻周与对应时间，确保真实覆盖跨周操作，而不只是整体落在不同周。
      actions: raw.actions.map((step, index) => {
        const crossWeekStep = raw.seed % 4 === 0 && index % 2 === 1;
        return {
          actorId: step.actorId,
          action: step.action,
          ...(crossWeekStep
            ? {
                week: week === WEEK ? '2026-11-30' : '2026-11-23',
                now: now + 7 * 86_400_000,
              }
            : {}),
        };
      }),
    };
  });

  it('随机生成 200 组场景（抽卡/用卡/赠礼/融拆/批量融卡/跨周/各类周状态）结果完全一致', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        assertScenarioSame(scenario);
        return true;
      }),
      { numRuns: 200, seed: 20261220 },
    );
  });

  it('生成器覆盖自检：关键动作/成功路径/错误路径/周状态桶均被随机场景命中', async () => {
    const scenarios = await fc.sample(scenarioArb, { numRuns: 250, seed: 20261220 });
    const requestedKinds = new Set<string>();
    const okByKind = new Map<string, number>();
    const errorCount = { value: 0 };
    const usedCards = new Set<string>();
    const conversionOutcomes = new Set<string>();
    const drawAnimations = new Set<string>();
    let drawWithPity = 0;
    let multiWeekActions = 0;
    let crossWeekActions = 0;
    let sessionAccelerations = 0;
    for (const scenario of scenarios) {
      const { outcomes } = runScenario(current, scenario);
      scenario.actions.forEach((step, index) => {
        const kind = step.action.action;
        requestedKinds.add(kind);
        if (scenario.week !== WEEK) multiWeekActions += 1;
        if (step.week && step.week !== scenario.week) crossWeekActions += 1;
        const outcome = outcomes[index]!;
        if (outcome.status === 'error') {
          errorCount.value += 1;
          return;
        }
        okByKind.set(kind, (okByKind.get(kind) ?? 0) + 1);
        const value = outcome.value as current.GameActionResult;
        if (kind === 'use' && 'cardId' in step.action && step.action.cardId) {
          usedCards.add(step.action.cardId);
        }
        if (value.conversion) conversionOutcomes.add(value.conversion.success ? 'success' : 'fail');
        if (value.batchConversion) {
          for (const group of value.batchConversion.groups) {
            conversionOutcomes.add(group.success ? 'success' : 'fail');
          }
        }
        if (value.drawAnimation) drawAnimations.add(value.drawAnimation);
        if (value.ssrPity) drawWithPity += 1;
      });
      if (scenario.contextExtras?.sessions && scenario.weekOverrides?.some((item) => item.patch.accelerationAt !== undefined)) {
        sessionAccelerations += 1;
      }
    }

    expect([...requestedKinds].sort()).toEqual(['draw', 'fuse', 'fuse-batch', 'gift', 'split', 'use']);
    for (const kind of requestedKinds) {
      expect(okByKind.get(kind) ?? 0).toBeGreaterThan(0);
    }
    expect(errorCount.value).toBeGreaterThan(0);
    expect(usedCards.size).toBeGreaterThanOrEqual(15);
    expect(conversionOutcomes.size).toBeGreaterThanOrEqual(2);
    expect(drawAnimations.has('blue')).toBe(true);
    expect(drawWithPity).toBeGreaterThan(0);
    expect(multiWeekActions).toBeGreaterThan(0);
    expect(crossWeekActions).toBeGreaterThan(0);
    expect(sessionAccelerations).toBeGreaterThan(0);
  });
});
