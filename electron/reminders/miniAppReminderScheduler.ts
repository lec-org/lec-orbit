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

const Generation = z.string().uuid();
const Schedule = z.array(z.object({
  appId: z.string().min(1),
  reminder: Reminder,
  generation: Generation.optional(),
  dueAt: z.number().int().nonnegative(),
}));
type Entries = z.infer<typeof Schedule>;

/** 主进程持有单例。账号由会话提供，应用身份由容器解析。 */
export class MiniAppReminderScheduler {
  private running = false;
  private timer?: ReturnType<typeof setInterval>;
  private active?: { userId: string; file: string; entries: Entries };

  constructor(
    private readonly userDataDir: string,
    private readonly getUserId: () => string | null,
    private readonly onDue: (appId: string, reminder: MiniAppReminder) => void,
    private readonly now: () => number = Date.now,
    private readonly onCorrupt?: () => void,
    private readonly isAvailable: (appId: string) => boolean = () => true,
    private readonly onChanged?: () => void,
  ) {}

  /** 同步当前账号可实际投递的提醒；其他账号或旧安装代次不应压制宿主提醒。 */
  activeIds(appId: string): string[] {
    const userId = this.getUserId();
    if (!userId || !this.running) return [];
    try {
      const entries = this.load(userId).entries.filter(e => e.appId === appId);
      if (!entries.length || !this.isAvailable(appId)) return [];
      return entries.map(e => e.reminder.id);
    } catch {
      console.warn('[miniapp] 无法读取有效提醒，保留宿主提醒');
      return [];
    }
  }

  refresh(): void {
    const userId = this.running && this.getUserId();
    if (!userId) this.active = undefined;
    let poll = false;
    if (userId) {
      try {
        poll = this.load(userId).entries.length > 0;
      } catch {
        // 临时读取失败仍需重试，不能把存档当作空任务。
        poll = true;
      }
    }
    if (!poll) {
      clearInterval(this.timer);
      this.timer = undefined;
    } else if (!this.timer) {
      this.timer = setInterval(() => {
        try {
          this.tick();
        } catch {
          console.warn('[miniapp] 提醒调度失败，下个周期重试');
        }
      }, 10_000);
    }
    this.onChanged?.();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.refresh();
  }

  stop(): void {
    this.running = false;
    this.refresh();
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
    // 换代文件由本单例写入。读取时剔除其他账号卸载期间失效的任务，不改写原存档。
    const generations = new Map<string, string | undefined>();
    entries = entries.filter(e => {
      if (!generations.has(e.appId)) generations.set(e.appId, this.getGeneration(e.appId));
      return e.generation === generations.get(e.appId);
    });
    this.active = { userId, file, entries };
    return this.active;
  }

  private current() {
    const userId = this.getUserId();
    if (!userId) throw new Error('请先登录');
    return this.load(userId);
  }

  private writeJson(file: string, value: unknown): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = file + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(temp, file);
  }

  private save(state: { file: string; entries: Entries }, entries: Entries): void {
    this.writeJson(state.file, entries);
    state.entries = entries;
  }

  private generationFile(appId: string): string {
    const key = createHash('sha256').update(appId).digest('hex');
    return path.join(this.userDataDir, 'miniapp-reminder-generations', key + '.json');
  }

  private getGeneration(appId: string): string | undefined {
    try {
      return Generation.parse(JSON.parse(fs.readFileSync(this.generationFile(appId), 'utf8')));
    } catch (error) {
      // 没卸载过的应用沿用初始代次（包括以前未写入代次的提醒）。
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  /** 只在显式卸载时换代；无需读取或改写其他账号的存档。 */
  invalidateApp(appId: string): void {
    this.writeJson(this.generationFile(appId), randomUUID());
    if (this.active) this.active.entries = this.active.entries.filter(e => e.appId !== appId);
    this.refresh();
  }

  schedule(appId: string, raw: unknown): void {
    const reminder = Reminder.parse(raw);
    const state = this.current();
    if (!this.isAvailable(appId)) throw new Error('该应用当前不可设置提醒');
    const generation = this.getGeneration(appId);
    const entries = state.entries.filter(e => e.appId !== appId || e.reminder.id !== reminder.id);
    if (entries.filter(e => e.appId === appId).length >= 8) throw new Error('每个应用最多可设置 8 个提醒');
    entries.push({ appId, reminder, generation, dueAt: this.now() + reminder.intervalMinutes * 60_000 });
    this.save(state, entries);
    this.refresh();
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
    this.refresh();
  }

  tick(): void {
    if (this.running) this.refresh();
    const userId = this.getUserId();
    if (!userId) {
      this.active = undefined;
      return;
    }
    const state = this.load(userId);
    const now = this.now();
    if (!state.entries.some(e => e.dueAt <= now)) return;
    const availability = new Map<string, boolean>();
    const entries = state.entries;
    const due = new Set(entries.filter(e => {
      if (e.dueAt > now) return false;
      if (!availability.has(e.appId)) availability.set(e.appId, this.isAvailable(e.appId));
      return availability.get(e.appId);
    }));
    if (due.size) {
      // 缓存缺失时保留原计时；恢复后每项最多补发一次，先提交下次时间。
      this.save(state, entries.map(e => due.has(e) ? {
        ...e, dueAt: now + e.reminder.intervalMinutes * 60_000,
      } : e));
    }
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
