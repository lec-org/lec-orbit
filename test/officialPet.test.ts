import { afterEach, expect, spyOn, test } from 'bun:test';
import { OfficialPet } from '../electron/officialPet';

const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

function setup(confirm: (message: string) => Promise<boolean>) {
  const posts: unknown[] = [];
  const session = { user: 'a' };
  spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
    if (init?.body) {
      posts.push(JSON.parse(String(init.body)));
      return Response.json({ alreadyProcessed: false });
    }
    return Response.json({ foods: [{ id: 'snack', costCoins: 2, name: '饼干' }] });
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
