import type { GameContext } from './types.js';

/** 生成 [0, maxExclusive) 范围内的无偏随机整数：优先使用 CSPRNG randomInt，单测可回退至 context.random。 */
export function nextInt(context: GameContext, maxExclusive: number): number {
  if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
    throw new Error('随机上界必须为正整数');
  }
  if (context.randomInt) {
    const value = context.randomInt(maxExclusive);
    if (!Number.isInteger(value) || value < 0 || value >= maxExclusive) {
      throw new Error('randomInt 返回值超出合法范围');
    }
    return value;
  }
  return Math.min(maxExclusive - 1, Math.max(0, Math.floor(context.random() * maxExclusive)));
}

/** 整数伯努利判定：以 numerator / denominator 的精确有理数概率返回 true。 */
export function bernoulliInt(context: GameContext, numerator: number, denominator: number): boolean {
  if (numerator <= 0) return false;
  if (numerator >= denominator) return true;
  return nextInt(context, denominator) < numerator;
}

/** Fisher-Yates 洗牌（返回新数组，使用统一整数随机源）。 */
export function shuffleWithContext<T>(items: readonly T[], context: GameContext): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = nextInt(context, i + 1);
    const tmp = result[i];
    result[i] = result[j];
    result[j] = tmp;
  }
  return result;
}

export function pick<T>(items: T[], context: GameContext): T {
  if (!items.length) throw new Error('没有可选目标');
  return items[nextInt(context, items.length)];
}
