import { afterAll, beforeAll, expect, it } from 'bun:test';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { getCurrentIsoWeek, getCurrentPunchIsoWeek, isoWeekToMondayKey } from '../src/shared/punch';

let punchApi: typeof import('../src/services/punchApi').punchApi;
let PunchApiError: typeof import('../src/services/punchApi').PunchApiError;
let request: InternalAxiosRequestConfig;
let response: unknown;
let errorStatus: number | undefined;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

beforeAll(async () => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { orbit: { auth: { getApiToken: async () => 'test-token' } } },
  });
  const originalAdapter = axios.defaults.adapter;
  axios.defaults.adapter = async (config) => {
    request = config;
    const result = { data: response, status: errorStatus ?? 200, statusText: '', headers: {}, config };
    if (errorStatus) throw new AxiosError('Request failed', undefined, config, undefined, result);
    return result;
  };
  try {
    ({ punchApi, PunchApiError } = await import('../src/services/punchApi'));
  } finally {
    axios.defaults.adapter = originalAdapter;
  }
});

afterAll(() => {
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

it('将 ISO 周转换为周一日期，并校验跨年及第 53 周', () => {
  expect(isoWeekToMondayKey('2020-W53')).toBe('2020-12-28');
  expect(isoWeekToMondayKey('2026-W01')).toBe('2025-12-29');
  expect(isoWeekToMondayKey('2025-W53')).toBeNull();
  expect(isoWeekToMondayKey('2025-W00')).toBeNull();
  expect(getCurrentIsoWeek(new Date('2025-12-29T12:00:00'))).toBe('2026-W01');
  expect(getCurrentPunchIsoWeek(new Date('2025-12-28T15:59:59Z'))).toBe('2025-W52');
  expect(getCurrentPunchIsoWeek(new Date('2025-12-28T16:00:00Z'))).toBe('2026-W01');
});

it('CSV 导出使用文本响应和周一日期，不限周次时省略日期', async () => {
  response = 'id,weekKey\n1,2025-12-29';
  expect(await punchApi.exportAdminRecordsCsv('2026-W01')).toBe(response as string);
  expect(request.url).toBe('/records/admin/export');
  expect(request.responseType).toBe('text');
  expect(request.params).toEqual({ week: '2025-12-29' });
  expect(request.headers.get('Authorization')).toBe('Bearer test-token');

  await punchApi.exportAdminRecordsCsv();
  expect(request.params.week).toBeUndefined();
  await expect(punchApi.exportAdminRecordsCsv('2025-W53')).rejects.toBeInstanceOf(PunchApiError);
});

it('调时保留调用方的幂等键，并在未提供时生成新键', async () => {
  const input = { userId: 'u1', operation: 'add', durationSeconds: 60 } as const;
  await punchApi.createAdminDurationAdjustment({ ...input, requestKey: 'retry-key' });
  expect(request.url).toBe('/attendance/admin/current-week-duration-adjustments');
  expect(JSON.parse(request.data)).toMatchObject({ ...input, requestKey: 'retry-key' });

  await punchApi.createAdminDurationAdjustment(input);
  expect(JSON.parse(request.data).requestKey).toMatch(/^[a-f0-9-]{36}$/i);
});

it('调时上下文按是否传入成员返回对应结构', async () => {
  response = { userId: 'u1', totalDurationSeconds: 60 };
  expect(await punchApi.fetchAdminAdjustmentContext('u1')).toMatchObject({ userId: 'u1', totalDurationSeconds: 60 });
  expect(request.params).toEqual({ userId: 'u1' });

  response = { weekKey: '2026-11-23', items: [] };
  expect(await punchApi.fetchAdminAdjustmentContext()).toEqual(response as object);
  expect(request.params.userId).toBeUndefined();
});

it('成员记录编码路径参数并保留标记和分页字段', async () => {
  response = { items: [{ id: 'rec-1', isMarked: true }], total: 31, page: 2, pageSize: 30 };
  expect(await punchApi.fetchMemberRecords('signed/a+b', 2)).toEqual(response as object);
  expect(request.url).toBe('/records/member/signed%2Fa%2Bb');
  expect(request.params).toEqual({ page: 2, pageSize: 30 });
});

it('队长接口继续将 401 和 403 归一化为 PunchApiError', async () => {
  try {
    response = {};
    for (const status of [401, 403]) {
      errorStatus = status;
      const error = await punchApi.fetchAdminMembers().catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(PunchApiError);
      expect(error).toMatchObject({ status });
    }
  } finally {
    errorStatus = undefined;
  }
});
