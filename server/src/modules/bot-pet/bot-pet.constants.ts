import { createHash, randomBytes } from 'node:crypto';

export const MAX_ACTIVE_BOT_TOKENS_PER_USER = 5;
export const BOT_PUSH_RATE_LIMIT_MAX = 20;
export const BOT_PUSH_IP_RATE_LIMIT_MAX = 60;
export const BOT_TEST_PUSH_RATE_LIMIT_MAX = 10;
export const BOT_PUSH_RATE_LIMIT_WINDOW_MS = 60_000;

export const PET_FOOD_CATALOG = [
  {
    id: 'snack', name: '能量小饼干', description: '轻巧补能，桌宠开心啃两口',
    costCoins: 2, satietyGain: 15, affectionGain: 10, expGain: 10,
    mood: 'happy', action: 'nibble', defaultSpeech: '咔嚓咔嚓~ 收到能量小饼干，元气 +10！',
  },
  {
    id: 'bento', name: '星际小鱼干便当', description: '双倍美味，亲密度大涨',
    costCoins: 5, satietyGain: 38, affectionGain: 30, expGain: 30,
    mood: 'excited', action: 'jump', defaultSpeech: '哇塞！是香喷喷的小鱼干便当，今天也要陪你冲刺！',
  },
  {
    id: 'feast', name: '豪华乐币大餐', description: '满汉全席，触发专属庆祝动画',
    costCoins: 15, satietyGain: 80, affectionGain: 100, expGain: 100,
    mood: 'celebrate', action: 'spin', defaultSpeech: '太豪华啦！！吃得超满足，我永远是你最忠实的推送搭档 ✨',
  },
] as const;

export function hashBotToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

export function generateRawBotToken() {
  const rawToken = 'obot_' + randomBytes(24).toString('hex');
  return { rawToken, tokenHash: hashBotToken(rawToken), tokenPrefix: rawToken.slice(0, 12) + '...' };
}

export function computePetLevelProgress(exp: number) {
  const thresholds = [0, 50, 140, 280, 480];
  let level = 1;
  let start = 0;
  let next = thresholds[1];
  while (exp >= next && Number.isFinite(exp)) {
    level++;
    start = next;
    next = thresholds[level] ?? start + 250 * (level - 4);
  }
  const currentLevelExp = Math.max(0, exp - start);
  const nextLevelExp = next - start;
  return { level, currentLevelExp, nextLevelExp, progress: Math.min(1, currentLevelExp / nextLevelExp) };
}

export function computeDecayedSatiety(satiety: number, lastFedAt: Date | null, now: Date): number {
  const elapsed = lastFedAt ? Math.max(0, now.getTime() - lastFedAt.getTime()) : 0;
  return Math.max(10, Math.min(100, satiety - Math.floor(elapsed / 900_000)));
}

export function isSafeHttpsUrl(raw: string): boolean {
  if (raw.length > 500 || !/^https:\/\/[^/\\?#@\s]+(?:[/?#]|$)/i.test(raw) || /[\s\\]/.test(raw)) {
    return false;
  }
  const url = URL.parse(raw);
  return !!url && url.protocol === 'https:' && !url.username && !url.password;
}
