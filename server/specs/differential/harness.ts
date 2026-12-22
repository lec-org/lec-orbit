import assert from 'node:assert/strict';

export type SeededRng = {
  /** [0, 1) 的随机浮点数 */
  random: () => number;
  /** [0, maxExclusive) 的随机整数 */
  randomInt: (maxExclusive: number) => number;
};

/**
 * mulberry32 确定性 PRNG。
 * 旧实现与新实现分别以相同 seed 初始化，保证随机调用序列完全一致。
 */
export function makeSeededRng(seed: number): SeededRng {
  let state = (seed >>> 0) || 0x9e3779b9;
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    random: next,
    randomInt: (maxExclusive: number) => {
      assert.ok(
        Number.isInteger(maxExclusive) && maxExclusive > 0,
        `randomInt maxExclusive 必须为正整数，收到 ${maxExclusive}`,
      );
      return Math.min(maxExclusive - 1, Math.floor(next() * maxExclusive));
    },
  };
}

export type NormalizedError = { name: string; message: string };
export type StepOutcome =
  | { status: 'ok'; value: unknown }
  | { status: 'error'; error: NormalizedError };

/** 执行一段逻辑，将返回值或抛错统一成可比较的结果。 */
export function captureStep(fn: () => unknown): StepOutcome {
  try {
    return { status: 'ok', value: fn() };
  } catch (error) {
    const err = error as { name?: string; message?: string } | undefined;
    return {
      status: 'error',
      error: {
        name: err?.name ?? 'Error',
        message: err?.message ?? String(error),
      },
    };
  }
}

/**
 * 归一化比较值：
 * - Map / Set 转为按 key 排序后的可比较结构（避免无序容器比较受插入顺序影响）
 * - Date 转 ISO 字符串
 * - undefined / NaN / Infinity 转哨兵值（便于 JSON 输出定位差异）
 */
export function normalizeValue(value: unknown): unknown {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '__InvalidDate__' : `Date(${value.toISOString()})`;
  }
  if (value instanceof Map) {
    const entries = [...value.entries()]
      .map(([key, item]) => [String(key), normalizeValue(item)] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(entries);
  }
  if (value instanceof Set) {
    return [...value.values()]
      .map(normalizeValue)
      .sort((a, b) => {
        const sa = JSON.stringify(a);
        const sb = JSON.stringify(b);
        return sa < sb ? -1 : sa > sb ? 1 : 0;
      });
  }
  if (Array.isArray(value)) {
    return value.map(normalizeValue);
  }
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      out[key] = normalizeValue(source[key]);
    }
    return out;
  }
  if (typeof value === 'number' && Number.isNaN(value)) return '__NaN__';
  if (value === Infinity) return '__Infinity__';
  if (value === -Infinity) return '__-Infinity__';
  if (value === undefined) return '__undefined__';
  return value;
}

/** 断言新旧实现输出一致，失败时给出差异路径与场景标签。 */
export function assertSameValue(legacy: unknown, next: unknown, label: string): void {
  assert.deepStrictEqual(normalizeValue(next), normalizeValue(legacy), `${label}: 新旧实现输出不一致`);
}
