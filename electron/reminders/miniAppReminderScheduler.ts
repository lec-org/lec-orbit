import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const ReminderId = z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/);
const Reminder = z.object({
  id: ReminderId,
  intervalMinutes: z.number().int().min(1).max(1440),
  title: z.string().trim().min(1).max(80),
  body: z.string().trim().max(300).optional(),
}).strict();
export type MiniAppReminder = z.infer<typeof Reminder>;

const Schedule = z.array(z.object({
  appId: z.string().min(1),
  reminder: Reminder,
  dueAt: z.number().int().nonnegative(),
}));
type Entries = z.infer<typeof Schedule>;

/** 主进程持有单例。账号由会话提供，应用身份由容器解析。 */
export class MiniAppReminderScheduler {
  private timer?: ReturnType<typeof setInterval>;
  private active?: { userId: string; file: string; entries: Entries };

  constructor(
    private readonly userDataDir: string,
    private readonly getUserId: () => string | null,
    private readonly onDue: (appId: string, reminder: MiniAppReminder) => void,
    private readonly now: () => number = Date.now,
    private readonly onCorrupt?: () => void,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.tick();
      } catch {
        console.warn('[miniapp] 提醒调度失败，下个周期重试');
      }
    }, 10_000);
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.active = undefined;
  }

  private load(userId: string) {
    if (this.active?.userId === userId) return this.active;
    const key = createHash('sha256').update(userId).digest('hex');
    const file = path.join(this.userDataDir, 'miniapp-reminders', key + '.json');
    let entries: Entries = [];
    try {
      entries = Schedule.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof z.ZodError) {
        // 只隔离确定无法解析的内容；备份失败或暂时无法读取时禁止写回。
        fs.renameSync(file, `${file}.${randomUUID()}.bak`);
        this.onCorrupt?.();
      } else if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
    this.active = { userId, file, entries };
    return this.active;
  }

  private current() {
    const userId = this.getUserId();
    if (!userId) throw new Error('请先登录');
    return this.load(userId);
  }

  private save(state: { file: string; entries: Entries }, entries: Entries): void {
    fs.mkdirSync(path.dirname(state.file), { recursive: true });
    const temp = state.file + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(entries), { mode: 0o600 });
    fs.renameSync(temp, state.file);
    state.entries = entries;
  }

  schedule(appId: string, raw: unknown): void {
    const reminder = Reminder.parse(raw);
    const state = this.current();
    const entries = state.entries.filter(e => e.appId !== appId || e.reminder.id !== reminder.id);
    if (entries.filter(e => e.appId === appId).length >= 8) throw new Error('每个应用最多可设置 8 个提醒');
    entries.push({ appId, reminder, dueAt: this.now() + reminder.intervalMinutes * 60_000 });
    this.save(state, entries);
  }

  cancel(appId: string, id: unknown): void {
    this.remove(appId, ReminderId.parse(id));
  }

  cancelAll(appId: string): void {
    this.remove(appId);
  }

  private remove(appId: string, id?: string): void {
    const state = this.current();
    const entries = state.entries.filter(e => e.appId !== appId || (id !== undefined && e.reminder.id !== id));
    if (entries.length !== state.entries.length) this.save(state, entries);
  }

  tick(): void {
    const userId = this.getUserId();
    if (!userId) {
      this.active = undefined;
      return;
    }
    const state = this.load(userId);
    const now = this.now();
    const due = state.entries.filter(e => e.dueAt <= now);
    if (!due.length) return;
    // 休眠后每项只提醒一次，先提交下次时间，避免重启重复通知。
    this.save(state, state.entries.map(e => e.dueAt > now ? e : {
      ...e, dueAt: now + e.reminder.intervalMinutes * 60_000,
    }));
    for (const { appId, reminder } of due) {
      if (this.getUserId() !== userId) break;
      try {
        this.onDue(appId, { ...reminder });
      } catch {
        console.warn('[miniapp] 提醒投递失败');
      }
    }
  }
}
