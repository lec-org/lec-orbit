import { afterAll, beforeAll, expect, test } from 'bun:test';
import axios, { type InternalAxiosRequestConfig } from 'axios';
import { createPunchReportForm, formatLedgerYuan, yuanToCents } from '../src/shared/punchAdminPhase2';

let punchApi: typeof import('../src/services/punchApi').punchApi;
let orbitServerApi: typeof import('../src/services/orbitServerApi').orbitServerApi;
let request: InternalAxiosRequestConfig;
let response: unknown;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

beforeAll(async () => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true, value: { orbit: { auth: { getApiToken: async (service: string) => `${service}-token` } } },
  });
  const adapter = axios.defaults.adapter;
  axios.defaults.adapter = async (config) => {
    request = config;
    return { config, headers: {}, status: 200, statusText: 'OK', data: response };
  };
  try {
    ({ punchApi } = await import('../src/services/punchApi'));
    ({ orbitServerApi } = await import('../src/services/orbitServerApi'));
  } finally {
    axios.defaults.adapter = adapter;
  }
});

afterAll(() => {
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

test('账本金额保留整数分并拒绝无效元值', () => {
  expect(yuanToCents('12.50')).toBe(1250);
  expect(yuanToCents(' 0.01 ')).toBe(1);
  expect(yuanToCents('0.29')).toBe(29);
  for (const invalid of ['0', '-10', '1e3', '2.001', '', '900719925474100']) {
    expect(yuanToCents(invalid)).toBeNull();
  }
  expect(formatLedgerYuan(-29)).toBe('-0.29');
});

test('反馈 FormData 保留重试键和重复图片字段，并在请求前校验文件', async () => {
  const images = [new File(['png'], 'a.png', { type: 'image/png' }), new File(['jpg'], 'b.jpg', { type: 'image/jpeg' })];
  const form = createPunchReportForm({ description: '  问题描述  ', images, requestKey: 'stable-key' });
  expect(form.get('description')).toBe('问题描述');
  expect(form.get('requestKey')).toBe('stable-key');
  expect(form.getAll('images').map((image) => (image as File).name)).toEqual(['a.png', 'b.jpg']);
  expect(() => createPunchReportForm({ description: ' ', images })).toThrow();
  expect(() => createPunchReportForm({ description: '反馈', images: [...images, ...images] })).toThrow();
  expect(() => createPunchReportForm({ description: '反馈', images: [new File(['svg'], 'x.svg', { type: 'image/svg+xml' })] })).toThrow();
  expect(() => createPunchReportForm({ description: '反馈', images: [new File([new Uint8Array(3 * 1024 * 1024 + 1)], 'large.png', { type: 'image/png' })] })).toThrow();
  response = { id: 'report-1' };
  await punchApi.submitPunchReport({ description: '问题描述', images, requestKey: 'stable-key' });
  expect(request.url).toBe('/reports');
  expect(request.headers.get('Authorization')).toBe('Bearer punch-token');
  expect(request.data).toBeInstanceOf(FormData);
});

test('账本 CSV 使用文本响应，图片接口使用 Blob 和可取消信号', async () => {
  response = 'id,amountCents\ne1,100';
  expect(await punchApi.exportAdminLedgerCsv()).toBe(response as string);
  expect(request.url).toBe('/team-ledger/admin/export');
  expect(request.responseType).toBe('text');
  expect(request.headers.get('Accept')).toBe('text/csv');
  const controller = new AbortController();
  response = new Blob(['image']);
  expect(await punchApi.fetchAdminReportImageBlob('r/1', 'img 1', controller.signal)).toBe(response as Blob);
  expect(request.url).toBe('/reports/admin/r%2F1/images/img%201');
  expect(request.responseType).toBe('blob');
  expect(request.signal).toBe(controller.signal);
});

test('经济接口使用 Orbit 鉴权并编码路径参数', async () => {
  response = { items: [{ appId: 'game' }] };
  expect(await orbitServerApi.listEconomyCredentials()).toEqual([{ appId: 'game' }] as never);
  expect(request.headers.get('Authorization')).toBe('Bearer orbit-token');
  const credential = { allowedAssets: ['coin'] as ('coin')[], maxCoinPerOrder: 50, maxPunchPerOrder: 30, dailyOrderLimit: 10 };
  response = { secret: 'test-once' };
  expect((await orbitServerApi.issueOrRotateEconomyCredential('game/1', credential)).secret).toBe('test-once');
  expect(request.url).toBe('/api/v1/admin/economy/apps/game%2F1/credential');
  expect(JSON.parse(request.data)).toEqual(credential);
  await orbitServerApi.revokeEconomyCredential('game/1');
  expect(request.method).toBe('delete');
  response = { items: [] };
  await orbitServerApi.listMyEconomyLedger({ asset: 'punch_minutes', limit: 15 });
  expect(request.params).toEqual({ asset: 'punch_minutes', limit: 15 });
  await orbitServerApi.listMyEconomyOrders();
  expect(request.params).toEqual({ limit: 50 });
  await orbitServerApi.resolveEconomyOrder('uuid', { result: 'win', winnerUserId: 'sso-1', note: '结果已核对' });
  expect(request.url).toBe('/api/v1/admin/economy/orders/uuid/resolve');
  expect(JSON.parse(request.data)).toMatchObject({ winnerUserId: 'sso-1' });
  await orbitServerApi.forceRefundEconomyOrder('uuid', '撤回');
  expect(request.url).toBe('/api/v1/admin/economy/orders/uuid/refund');
  await orbitServerApi.grantEconomyCoins({ userId: 'sso-1', amount: 100, title: '活动奖励' });
  expect(request.url).toBe('/api/v1/admin/economy/grant');
  await orbitServerApi.tipEconomyCoin({ toUserId: 'sso-2', amount: 5, note: '感谢' });
  expect(request.url).toBe('/api/v1/economy/tip');
});
