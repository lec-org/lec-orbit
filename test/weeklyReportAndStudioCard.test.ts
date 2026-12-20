import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import axios, { type InternalAxiosRequestConfig } from 'axios';

const rootDir = resolve(import.meta.dir, '..');
let punchApi: typeof import('../src/services/punchApi').punchApi;
let lastRequest: InternalAxiosRequestConfig;
let mockResponse: unknown;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

beforeAll(async () => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      orbit: {
        auth: { getApiToken: async () => 'test-token' },
      },
    },
  });
  const originalAdapter = axios.defaults.adapter;
  axios.defaults.adapter = async (config) => {
    lastRequest = config;
    return {
      data: mockResponse,
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    };
  };
  try {
    ({ punchApi } = await import('../src/services/punchApi'));
  } finally {
    axios.defaults.adapter = originalAdapter;
  }
});

afterAll(() => {
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

describe('周报客户端契约与工作室名片横向滚动回归', () => {
  it('saveWeeklyReport 发送规范正文负载并正确归一化服务端返回结构', async () => {
    mockResponse = {
      week: '2026-W49',
      item: {
        id: 'wr-1',
        weekKey: '2026-W49',
        content: '本周完成周报修复',
        status: 'generated',
        githubPath: null,
        rawUrl: null,
        generatedAt: '2026-12-01T01:30:00.000Z',
        updatedAt: '2026-12-01T01:30:00.000Z',
      },
    };

    const result = await punchApi.saveWeeklyReport('2026-W49', '  本周完成周报修复  ');
    expect(lastRequest.method).toBe('put');
    expect(lastRequest.url).toBe('/weekly-reports/me');
    expect(lastRequest.params).toEqual({ week: '2026-W49' });
    expect(JSON.parse(lastRequest.data)).toEqual({
      weekKey: '2026-W49',
      content: '本周完成周报修复',
      status: 'generated',
    });
    expect(result).toMatchObject({
      id: 'wr-1',
      week: '2026-W49',
      weekKey: '2026-W49',
      content: '本周完成周报修复',
      status: 'generated',
      submittedAt: '2026-12-01T01:30:00.000Z',
    });
  });

  it('fetchWeeklyReport 兼容服务端返回 null 正文与空周报记录', async () => {
    mockResponse = { week: '2026-W49', item: null };
    expect(await punchApi.fetchWeeklyReport('2026-W49')).toBeNull();

    mockResponse = {
      week: '2026-W49',
      item: {
        id: 'wr-2',
        weekKey: '2026-W49',
        content: null,
        status: 'generated',
        githubPath: 'weekly/2026-W49.md',
        rawUrl: 'https://raw.githubusercontent.com/lec-org/notes/main/weekly/2026-W49.md',
        generatedAt: '2026-12-01T01:35:00.000Z',
      },
    };
    const item = await punchApi.fetchWeeklyReport('2026-W49');
    expect(item).toMatchObject({
      week: '2026-W49',
      content: '',
      status: 'generated',
      githubPath: 'weekly/2026-W49.md',
    });
  });

  it('工作室成员名片底栏支持横向滚动且标签不压缩截断', () => {
    const css = readFileSync(resolve(rootDir, 'src/pages/punch-studio/PunchStudio.module.css'), 'utf8');
    const stripTsx = readFileSync(resolve(rootDir, 'src/pages/punch-studio/MemberSocialStrip.tsx'), 'utf8');
    const cardTsx = readFileSync(resolve(rootDir, 'src/pages/punch-studio/PunchStudioMemberCard.tsx'), 'utf8');

    const pillsBlock = css.match(/\.memberSocialPills\s*\{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(pillsBlock).toContain('overflow-x: auto;');
    expect(pillsBlock).toContain('flex-wrap: nowrap;');
    expect(pillsBlock).not.toContain('overflow: hidden;');

    const pillBlock = css.match(/\.memberSocialPill\s*\{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(pillBlock).toContain('flex-shrink: 0;');

    expect(stripTsx).toContain('function MemberSocialStrip');
    expect(cardTsx).toContain('<MemberSocialStrip>');
    expect(stripTsx).toContain('(e.buttons & 1) === 0');
    expect(stripTsx).toContain("window.addEventListener('pointerup', onWindowRelease, true)");
    expect(stripTsx).toContain("window.removeEventListener('pointerup', onWindowRelease, true)");
  });
});
