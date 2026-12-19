import { afterEach, expect, spyOn, test } from 'bun:test';
import { OfficialPet } from '../electron/officialPet';

const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

function setup(confirm: (message: string) => Promise<boolean>) {
  const posts: unknown[] = [];
  const session = { user: 'a', balance: 2, response: () => Response.json({ alreadyProcessed: false }) };
  spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
    if (init?.body) {
      posts.push(JSON.parse(String(init.body)));
      return session.response();
    }
    return Response.json({ coinBalance: session.balance, foods: [{ id: 'snack', costCoins: 2, name: '饼干' }] });
  });
  const pet = new OfficialPet({ getUserId: () => session.user, getOrbitApiToken: async () => 'test', confirm });
  return { pet, session, posts };
}

test('只提交已确认的食物和请求键，拒绝并发投喂', async () => {
  const { pet, posts } = setup(async message => message.includes('2 乐币') && message.includes('饼干'));
  const first = pet.feedPet('snack', 'key');
  await expect(pet.feedPet('snack', 'second')).rejects.toThrow('正在处理');
  await first;
  expect(posts).toEqual([{ foodId: 'snack', requestKey: 'key' }]);
});

test('取消或切换账号不扣币', async () => {
  const cancelled = setup(async () => false);
  await expect(cancelled.pet.feedPet('snack', 'key')).rejects.toThrow('取消');
  expect(cancelled.posts).toEqual([]);
  const next = setup(async () => { next.session.user = 'b'; return true; });
  await expect(next.pet.feedPet('snack', 'key')).rejects.toThrow('变更');
  expect(next.posts).toEqual([]);
});

test('余额为零时拒绝新消费，但允许确认后用原键取回已扣款的回执', async () => {
  const messages: string[] = [];
  const { pet, posts, session } = setup(async message => { messages.push(message); return true; });
  session.balance = 0;
  await expect(pet.feedPet('snack', 'new')).rejects.toThrow('乐币不足');
  expect(messages).toHaveLength(0);
  session.response = () => Response.json({ alreadyProcessed: true, coinBalance: 0 });
  expect((await pet.feedPet('snack', 'saved', true)).alreadyProcessed).toBe(true);
  expect(messages[0]).toContain('已成功则不重复扣款');
  expect(messages[0]).toContain('否则将花费 2 乐币');
  expect(posts).toEqual([{ foodId: 'snack', requestKey: 'saved' }]);
});

test('区分明确拒绝、请求键冲突和结果未知', async () => {
  const { pet, session } = setup(async () => true);
  session.response = () => Response.json({ message: '当前可用乐币不足' }, { status: 400 });
  await expect(pet.feedPet('snack', 'a')).rejects.toThrow('乐币不足');
  session.response = () => new Response(null, { status: 409 });
  await expect(pet.feedPet('snack', 'b')).rejects.toThrow('投喂请求冲突');
  session.response = () => new Response(null, { status: 503 });
  await expect(pet.feedPet('snack', 'c')).rejects.toThrow('请核对余额');
});
