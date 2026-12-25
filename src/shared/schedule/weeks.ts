

// ───────────────────────────────────────────────────────────────────────────
// 周次位图 / 文本解析与格式化
// ───────────────────────────────────────────────────────────────────────────

/** 将金智 SKZC 二进制位图（如 "00000000010100000000"）转为 1-based 递增周次数组 */
export function parseSkzcBitmap(skzc: unknown): number[] {
  if (typeof skzc !== 'string') return [];
  const trimmed = skzc.trim();
  if (!/^[01]+$/.test(trimmed)) return [];
  const weeks: number[] = [];
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === '1') weeks.push(i + 1);
  }
  return weeks;
}

/** 将用户输入的周次表达式（如 "1-9,11-16"、"2-12(双)"、"1-15单"）解析为有序去重周次数组 */
export function parseWeeksExpression(raw: string, maxWeeks = 30): number[] {
  const normalized = raw
    .replace(/[，、；;]/g, ',')
    .replace(/[～~—–]/g, '-')
    .replace(/周/g, '')
    .trim();
  if (!normalized) return [];

  const set = new Set<number>();
  for (const tokenRaw of normalized.split(',')) {
    const token = tokenRaw.trim();
    if (!token) continue;
    const isOdd = /单/.test(token);
    const isEven = /双/.test(token);
    const clean = token.replace(/[()（）单双\s]/g, '');
    const rangeMatch = clean.match(/^(\d+)-(\d+)$/);
    if (rangeMatch) {
      const a = Math.max(1, Math.min(maxWeeks, Number(rangeMatch[1])));
      const b = Math.max(1, Math.min(maxWeeks, Number(rangeMatch[2])));
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      for (let w = lo; w <= hi; w += 1) {
        if (isOdd && w % 2 === 0) continue;
        if (isEven && w % 2 === 1) continue;
        set.add(w);
      }
      continue;
    }
    const singleMatch = clean.match(/^(\d+)$/);
    if (singleMatch) {
      const w = Number(singleMatch[1]);
      if (w >= 1 && w <= maxWeeks) set.add(w);
    }
  }
  return [...set].sort((a, b) => a - b);
}

/** 将周次数组格式化为紧凑可读文案（如 "1-9周"、"10-12周(双)"、"11-12,14-18周"） */
export function formatWeeksCompact(weeks: number[]): string {
  const sorted = [...new Set(weeks.filter((w) => Number.isInteger(w) && w >= 1))].sort((a, b) => a - b);
  if (sorted.length === 0) return '';
  if (sorted.length === 1) return `${sorted[0]}周`;

  // 检测纯等差步长 2 的单周或双周
  const allOdd = sorted.every((w) => w % 2 === 1);
  const allEven = sorted.every((w) => w % 2 === 0);
  if (allOdd || allEven) {
    let contiguousStep2 = true;
    for (let i = 1; i < sorted.length; i += 1) {
      if (sorted[i]! - sorted[i - 1]! !== 2) {
        contiguousStep2 = false;
        break;
      }
    }
    if (contiguousStep2) {
      return `${sorted[0]}-${sorted[sorted.length - 1]}周(${allOdd ? '单' : '双'})`;
    }
  }

  // 按连续区间合并
  const segments: string[] = [];
  let start = sorted[0]!;
  let prev = start;
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i]!;
    if (cur === prev + 1) {
      prev = cur;
    } else {
      segments.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = cur;
      prev = cur;
    }
  }
  segments.push(start === prev ? `${start}` : `${start}-${prev}`);
  return `${segments.join(',')}周`;
}
