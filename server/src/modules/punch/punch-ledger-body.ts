import type { NestNodeApplication } from '@nestjs/platform-node';

function matchesJsonRoute(
  request: { method?: string; url?: string; headers: Record<string, string | string[] | undefined> },
  method: string,
  routePath: string,
): boolean {
  const path = request.url?.split('?', 1)[0]?.replace(/\/$/, '');
  const rawCt = request.headers['content-type'];
  const ct = Array.isArray(rawCt) ? rawCt[0] : rawCt;
  const mediaType = ct?.split(';', 1)[0]?.trim().toLowerCase();
  return request.method === method && path === routePath && mediaType === 'application/json';
}

export function registerLedgerEntryBodyParser(app: NestNodeApplication): void {
  // 2 MiB 凭证经 Base64 编码后约 2.67 MiB，仅新增流水接口使用 3 MiB JSON 上限。
  app.useBodyParser('json', {
    limit: '3mb',
    type: (request) => matchesJsonRoute(request, 'POST', '/team-ledger/admin/entries'),
  });
  // GitHub Releases 大包导入可随包附带最多 5 MiB 云函数源码（Base64 编码后约 6.7 MiB），仅该接口放宽至 8 MiB。
  app.useBodyParser('json', {
    limit: '8mb',
    type: (request) => matchesJsonRoute(request, 'POST', '/api/v1/apps/import-github'),
  });
  // 注册了定制 JSON parser 后，NodeAdapter 不会再自动注册默认 JSON parser。
  app.useBodyParser('json');
}
