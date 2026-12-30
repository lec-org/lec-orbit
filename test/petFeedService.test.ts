import { afterEach, expect, spyOn, test } from 'bun:test';
import { PetFeedService } from '../electron/extensions/petFeedService';

const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

function setup(confirm: (message: string) => Promise<boolean>) {
  const posts: unknown[] = [];
  const notifications: string[] = [];
  const session = {
    user: 'a' as string | null,
    balance: 2,
    profileAvailable: true,
    response: () => Response.json({ alreadyProcessed: false }),
  };
  spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (init?.method === 'POST') {
      expect(String(url)).toEndWith('/api/v1/bot/pet/feed/confirmed');
      posts.push(JSON.parse(String(init.body)));
      return session.response();
    }
    if (!session.profileAvailable) throw new Error('profile offline');
    return Response.json({ coinBalance: session.balance, foods: [{ id: 'snack', costCoins: 2, name: '饼干' }] });
  });
  const pet = new PetFeedService({
    getUserId: () => session.user,
    getOrbitApiToken: async () => 'test',
    confirm,
    onWalletChanged: user => { notifications.push(user); },
  });
  return { pet, session, posts, notifications };
}

test('只提交已确认的价格、食物和请求键，拒绝并发投喂', async () => {
  const { pet, posts, notifications } = setup(async message => message.includes('2 乐币') && message.includes('饼干'));
  const first = pet.feedPet('snack', 'key');
  expect(await pet.feedPet('snack', 'second')).toEqual({ status: 'notSubmitted' });
  expect((await first).status).toBe('ok');
  expect(posts).toEqual([{ foodId: 'snack', requestKey: 'key', expectedCostCoins: 2 }]);
  expect(notifications).toEqual(['a']);
});

test('取消、预检失败或切换账号不提交请求', async () => {
  const cancelled = setup(async () => false);
  expect(await cancelled.pet.feedPet('snack', 'key')).toEqual({ status: 'cancelled' });
  expect(cancelled.posts).toEqual([]);
  const unavailable = setup(async () => { throw new Error('must not confirm'); });
  unavailable.session.profileAvailable = false;
  expect(await unavailable.pet.feedPet('snack', 'key')).toEqual({ status: 'notSubmitted' });
  expect(unavailable.posts).toEqual([]);
  expect(unavailable.notifications).toEqual([]);
  const next = setup(async () => { next.session.user = 'b'; return true; });
  expect(await next.pet.feedPet('snack', 'key')).toEqual({ status: 'notSubmitted' });
  expect(next.posts).toEqual([]);
});

test('余额为零时拒绝新消费，但允许确认后用原键取回已扣款的回执', async () => {
  const messages: string[] = [];
  const { pet, posts, session } = setup(async message => { messages.push(message); return true; });
  session.balance = 0;
  expect(await pet.feedPet('snack', 'new')).toEqual({ status: 'insufficientBalance' });
  expect(messages).toHaveLength(0);
  session.response = () => Response.json({ alreadyProcessed: true, coinBalance: 0 });
  expect(await pet.feedPet('snack', 'saved', true)).toEqual({ status: 'ok', receipt: { alreadyProcessed: true, coinBalance: 0 } });
  expect(messages[0]).toContain('已成功则不重复扣款');
  expect(messages[0]).toContain('否则将花费 2 乐币');
  expect(posts).toEqual([{ foodId: 'snack', requestKey: 'saved', expectedCostCoins: 2 }]);
});

test('区分报价变动、明确拒绝和结果未知，旧服务器不回退到无报价接口', async () => {
  const { pet, session, posts, notifications } = setup(async () => true);
  session.response = () => Response.json({ message: '当前可用乐币不足' }, { status: 400 });
  expect(await pet.feedPet('snack', 'a')).toEqual({ status: 'insufficientBalance' });
  session.response = () => Response.json({ error: '食物价格已变，请刷新后重新确认' }, { status: 412 });
  expect(await pet.feedPet('snack', 'b')).toEqual({ status: 'priceChanged' });
  session.response = () => new Response(null, { status: 409 });
  expect(await pet.feedPet('snack', 'c')).toEqual({ status: 'rejected' });
  session.response = () => new Response(null, { status: 404 });
  expect(await pet.feedPet('snack', 'd')).toEqual({ status: 'notSubmitted' });
  expect(posts).toHaveLength(4);
  expect(notifications).toEqual([]);
  session.response = () => new Response(null, { status: 503 });
  expect(await pet.feedPet('snack', 'e')).toEqual({ status: 'unknown' });
  expect(notifications).toEqual(['a']);
});

test('回执到达前关闭窗口仍失效原账号余额，但不返回回执给已关闭的窗口', async () => {
  const { pet, posts, notifications, session } = setup(async () => true);
  session.response = () => {
    session.user = null; // 容器不再认为该窗口是当前实例
    return Response.json({ alreadyProcessed: false, coinBalance: 0 });
  };
  expect(await pet.feedPet('snack', 'post-then-close')).toEqual({ status: 'unknown' });
  expect(posts).toHaveLength(1);
  expect(notifications).toEqual(['a']);
});
