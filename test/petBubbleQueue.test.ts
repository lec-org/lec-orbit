import { expect, test } from 'bun:test';
import { parseBotPayload } from '../src/services/botPayload';
import { BUILTIN_DEFAULT_PET_PACK as builtin, type PetFeedResponseDTO } from '../src/shared/pet';
import { enqueuePetBubble, resolveMoodForLevel, resolveFeedBubbleSpeech, computeBubbleDurationMs } from '../example-extensions/desktop-pet/petBubbleQueue';

test('FIFO retains newest messages at capacity without mutating the input', () => {
  const queue = [{ title: 'a' }, { title: 'b' }];
  expect(enqueuePetBubble(queue, { title: 'c' }, 2).map(i => i.title)).toEqual(['b', 'c']);
  expect(queue[0].title).toBe('a');
  expect(enqueuePetBubble(Array(20).fill(queue[0]), queue[1])).toHaveLength(20);
  expect(enqueuePetBubble(queue, queue[0], 0)).toEqual([]);
});

test('level defaults match bot push semantics', () => {
  expect(([undefined, 'info', 'success', 'warning', 'error'] as const).map(resolveMoodForLevel))
    .toEqual(['talking', 'talking', 'happy', 'alert', 'alert']);
});

test('custom level-up and food lines take priority, otherwise use server speech', () => {
  const reaction: PetFeedResponseDTO['reaction'] = {
    foodId: 'snack', foodName: '饼干', costCoins: 2, action: 'nibble', mood: 'happy', leveledUp: true, speech: 'server',
  };
  const pack = { ...builtin, builtin: false, dialogues: { levelUp: ['up'], feed: { snack: ['yum'] } } };
  expect(resolveFeedBubbleSpeech(builtin, reaction)).toBe('server');
  expect(resolveFeedBubbleSpeech(pack, reaction)).toBe('up');
  expect(resolveFeedBubbleSpeech(pack, { ...reaction, leveledUp: false })).toBe('yum');
  expect(resolveFeedBubbleSpeech({ ...pack, dialogues: { levelUp: [' '] } }, reaction)).toBe('server');
  expect(resolveFeedBubbleSpeech({ ...pack, dialogues: { feed: pack.dialogues.feed } }, reaction)).toBe('yum');
});

test('duration scales with code points and stays bounded', () => {
  expect(computeBubbleDurationMs('')).toBe(4500);
  expect(computeBubbleDurationMs('⭐')).toBe(computeBubbleDurationMs('🍪'));
  expect(computeBubbleDurationMs('长消息')).toBeGreaterThan(computeBubbleDurationMs('短'));
  expect(computeBubbleDurationMs('a'.repeat(2000))).toBe(15000);
});

test('bot metadata rejects unsafe links and malformed fields independently', () => {
  const payload = parseBotPayload({ level: 'error', mood: 1, silent: 'true', url: 'HTTPS://example.com/path', botName: ' Bot ' });
  expect(payload).toMatchObject({ level: 'error', mood: undefined, silent: false, url: 'https://example.com/path', botName: 'Bot' });
  for (const url of ['http://example.com', 'javascript:bad', 'https://', 'https://user:pass@example.com', 12]) {
    expect(parseBotPayload({ url }).url).toBeUndefined();
  }
  expect(parseBotPayload({ silent: true, level: 'unknown', bubbleText: {} })).toMatchObject({
    silent: true, level: 'info', bubbleText: undefined,
  });
});
