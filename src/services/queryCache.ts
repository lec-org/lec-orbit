import type { AuthState } from '@shared/ipc';

export function accountScope(auth: AuthState, epoch: number) {
  const roles = [...new Set((auth.profile?.roles ?? []).map(role => role.trim().toLowerCase()).filter(Boolean))].sort();
  // 对齐排班入口的组织角色判断：组织标识区分大小写，角色名称忽略大小写。
  const organizationRoles = [...new Set((auth.profile?.organizationRoles ?? []).map(raw => {
    const role = raw.trim();
    const start = role.lastIndexOf(':') + 1;
    return role.slice(0, start) + role.slice(start).trim().toLowerCase();
  }).filter(Boolean))].sort();
  const organizations = [...new Set(auth.profile?.organizations ?? [])].sort();
  return JSON.stringify([epoch, auth.authenticated, auth.profile?.subject ?? null, auth.isStudioMember,
    auth.isAdmin, roles, organizations, organizationRoles, auth.permissions && [...new Set(auth.permissions)].sort()]);
}

/** 渲染进程的服务地址在启动时固定。域对应只读操作，参数对象不受属性顺序影响。 */
export function queryKey(scope: string, domain: string, params?: unknown) {
  return JSON.stringify([domain, scope, params], (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value);
}

export function permissionDenied(error: unknown) {
  return typeof error === 'object' && error !== null && 'status' in error &&
    (error.status === 401 || error.status === 403);
}

interface CachedValue<T> { value: T; expiresAt: number }

/** 仅用于只读操作。失效会解除在途关联，旧消费者仍可等待原结果。 */
export class QueryCache {
  private readonly values = new Map<string, CachedValue<unknown>>();
  private readonly pending = new Map<string, Promise<unknown>>();
  private readonly consumers = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private readonly invalidations = new Set<(domain: string) => void>();
  constructor(private readonly now = () => Date.now()) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** 只在最后一个页面消费者离开时撤销结果回填，兼容 StrictMode 的同步卸载再挂载。 */
  retain(key: string) {
    this.consumers.set(key, (this.consumers.get(key) ?? 0) + 1);
    return () => {
      const remaining = (this.consumers.get(key) ?? 1) - 1;
      if (remaining) {
        this.consumers.set(key, remaining);
        return;
      }
      this.consumers.delete(key);
      const task = this.pending.get(key);
      if (task) queueMicrotask(() => {
        if (!this.consumers.has(key) && this.pending.get(key) === task) this.pending.delete(key);
      });
    };
  }

  onInvalidate(domain: string, listener: () => void) {
    const match = (prefix: string) => {
      if (domain === prefix || domain.startsWith(prefix + '/')) listener();
    };
    this.invalidations.add(match);
    return () => { this.invalidations.delete(match); };
  }

  peek<T>(key: string) {
    return this.values.get(key) as CachedValue<T> | undefined;
  }

  read<T>(key: string, load: (isCurrent: () => boolean) => Promise<T>, ttlMs = 0, force = false): Promise<T> {
    const pending = this.pending.get(key) as Promise<T> | undefined;
    if (pending) return pending;
    const cached = this.peek<T>(key);
    if (ttlMs > 0 && !force && cached && cached.expiresAt > this.now()) return Promise.resolve(cached.value);
    // 先登记再同步启动，覆盖加载态订阅者同步重入及同步抛错。
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const task = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    this.pending.set(key, task);
    const run = async () => {
      try {
        const value = await load(() => this.pending.get(key) === task);
        if (ttlMs > 0 && this.pending.get(key) === task) {
          this.values.set(key, { value, expiresAt: this.now() + ttlMs });
          this.notify();
        }
        resolve(value);
      } catch (error) {
        if (this.pending.get(key) === task && permissionDenied(error) && this.values.delete(key)) this.notify();
        reject(error);
      } finally {
        if (this.pending.get(key) === task) this.pending.delete(key);
      }
    };
    void run();
    return task;
  }

  invalidate(domain?: string) {
    for (const key of new Set([...this.pending.keys(), ...this.values.keys()])) {
      const [name] = JSON.parse(key) as [string];
      if (domain && name !== domain && !name.startsWith(domain + '/')) continue;
      this.pending.delete(key);
      this.values.delete(key);
    }
    this.notify();
    if (domain) for (const listener of this.invalidations) listener(domain);
  }

  private notify() { for (const listener of this.listeners) listener(); }
}

export const orbitQueries = new QueryCache();
export function invalidateAdminCache(prefix: string) {
  orbitQueries.invalidate('admin/' + prefix);
  // 时长页命中缓存时不会重读名单，成员变化须同时失效其周统计。
  if (prefix === 'members') orbitQueries.invalidate('admin/attendance/durations');
}

