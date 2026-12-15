#!/usr/bin/env node
/**
 * 零外部依赖 Orbit 个人 Bot 推送 CLI（支持 Node 18+ / Bun）。
 * 用法：
 *   ORBIT_BOT_TOKEN=obot_xxx node orbit-push.mjs --title "构建完成" --body "全部通过" --level success
 */

function parseArgs(argv) {
  const result = {
    title: '',
    body: '',
    level: 'info',
    mood: undefined,
    bubbleText: undefined,
    url: undefined,
    silent: false,
    token: process.env.ORBIT_BOT_TOKEN || '',
    apiBase: process.env.ORBIT_API_BASE || 'https://orbit.lecspace.top',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`参数 ${arg} 缺少取值`);
      }
      i += 1;
      return argv[i];
    };
    switch (arg) {
      case '--title':
      case '-t':
        result.title = next();
        break;
      case '--body':
      case '-b':
        result.body = next();
        break;
      case '--level':
      case '-l':
        result.level = next();
        break;
      case '--mood':
      case '-m':
        result.mood = next();
        break;
      case '--bubble':
        result.bubbleText = next();
        break;
      case '--url':
      case '-u':
        result.url = next();
        break;
      case '--silent':
        result.silent = true;
        break;
      case '--token':
        result.token = next();
        break;
      case '--api-base':
        result.apiBase = next();
        break;
      case '--help':
      case '-h':
        console.log(
          '用法: node orbit-push.mjs --title <标题> [--body <正文>] [--level info|success|warning|error] [--mood happy|talking|alert|excited|celebrate|idle|sleep] [--bubble <气泡短句>] [--url https://...] [--silent]',
        );
        process.exit(0);
      default:
        throw new Error(`未知参数: ${arg}`);
    }
  }
  return result;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.token.trim()) {
    console.error('错误：缺少 ORBIT_BOT_TOKEN 环境变量（或通过 --token 传入）');
    process.exit(1);
  }
  if (!opts.title.trim()) {
    console.error('错误：必须提供 --title 标题');
    process.exit(1);
  }

  const endpoint = `${opts.apiBase.replace(/\/+$/, '')}/api/v1/bot/push`;
  const payload = {
    title: opts.title.trim(),
    body: opts.body,
    level: opts.level,
    ...(opts.mood ? { mood: opts.mood } : {}),
    ...(opts.bubbleText ? { bubbleText: opts.bubbleText } : {}),
    ...(opts.url ? { url: opts.url } : {}),
    silent: opts.silent,
  };

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${opts.token.trim()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });

  const text = await res.text();
  if (!res.ok) {
    console.error(`推送失败 (HTTP ${res.status}): ${text}`);
    process.exit(1);
  }
  console.log(text);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
