import { json } from '@nestjs/platform-node/body-parser/body-parser.js';

// 2 MiB 的凭证编码为 Base64 后约 2.67 MiB，给 JSON 元数据留出空间。
const parseLedgerEntry = json({ limit: '3mb' });

export const parseLedgerEntryBody: typeof parseLedgerEntry = (request, response, next) => {
  const path = request.url?.split('?', 1)[0]?.replace(/\/$/, '');
  if (request.method === 'POST' && path === '/team-ledger/admin/entries') {
    return parseLedgerEntry(request, response, next);
  }
  return next();
};
