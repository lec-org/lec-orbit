import { afterEach } from 'bun:test';
import { createPublicKey } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256Hex } from '../../electron/archive/secureZipExtractor';
import { lecDocChannelConfig } from '../../electron/capsules/capsuleSeed';
import { CapsuleManager, type CapsuleClock } from '../../electron/capsules/capsuleManager';
import type { verifyInstalled } from '../../electron/capsules/capsuleInstaller';
import { CapsuleStore } from '../../electron/capsules/capsuleStore';
import type { CapsuleSource } from '../../electron/capsules/sources/orbitCapsuleSource';
import { LocalDB } from '../../electron/storage/localDb';
import vector from '../../server/scripts/capsule/policy-vector.json';

const scope = { environment: 'staging', channel: 'lec-doc' } as const;
const keys = new Map([[vector.keyId, createPublicKey(vector.publicKeyPem)]]);
const host = { orbitVersion: '1.1.0', ...lecDocChannelConfig };
export const [a, b, rollback] = vector.samples;
export const first = a.policy.target.artifactId;
export const second = b.policy.target.artifactId;
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));

// 由 LecDoc 第一阶段 createCapsule 对签名向量 A、B 的原始入口分别生成，测试无需相邻仓库。
export const zips = new Map([
  [first, Buffer.from('UEsDBAoAAAAIAAAAISgQXoM8IAAAACIAAAAKAAAAaW5kZXguaHRtbLNR1NUtz8xLyS/XTc7PS8tM19W1s8lNzMyzc7TRB9MAUEsBAh4DCgAAAAgAAAAhKBBegzwgAAAAIgAAAAoAAAAAAAAAAAAAAKQBAAAAAGluZGV4Lmh0bWxQSwUGAAAAAAEAAQA4AAAASAAAAAAA', 'base64')],
  [second, Buffer.from('UEsDBAoAAAAIAAAAISjzWQyyIAAAACIAAAAKAAAAaW5kZXguaHRtbLNR1NUtz8xLyS/XTc7PS8tM19W1s8lNzMyzc7LRB9MAUEsBAh4DCgAAAAgAAAAhKPNZDLIgAAAAIgAAAAoAAAAAAAAAAAAAAKQBAAAAAGluZGV4Lmh0bWxQSwUGAAAAAAEAAQA4AAAASAAAAAAA', 'base64')],
]);

export function manifest(id: string, channel: string = scope.channel) {
  const html = Buffer.from(`<!--window-config--><main>${id === first ? 'A' : 'B'}</main>`);
  return encode({ schemaVersion: 1, channel, files: [
    { path: 'index.html', size: html.length, sha256: sha256Hex(html) },
  ] });
}

export function fakeSource() {
  return {
    ...scope, policy: a, checks: 0, downloads: 0,
    async fetchPolicy() {
      this.checks++;
      return { notModified: false as const, bytes: encode(this.policy.envelope), etag: '"测试"' };
    },
    async fetchFilesManifest(id: string) { return manifest(id); },
    async downloadZip(id: string, dest: string, opts: Parameters<CapsuleSource['downloadZip']>[2]) {
      this.downloads++;
      const zip = zips.get(id)!;
      await fs.writeFile(dest, zip);
      opts.onProgress?.(zip.length);
      return { bytes: zip.length, sha256: sha256Hex(zip) };
    },
  };
}

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

export const trust = { keys, scope, config: lecDocChannelConfig };

export async function setup(source = fakeSource(), clock?: CapsuleClock, version = host.orbitVersion,
  extra: { verifyInstalled?: typeof verifyInstalled } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orbit-manager-'));
  const db = new LocalDB(dir);
  const resources = path.join(dir, 'resources');
  const store = new CapsuleStore(db, dir, scope);
  const options = { signedSeed: resources, source, store, keys, host: { ...host, orbitVersion: version }, clock, ...extra };
  const managers: CapsuleManager[] = [];
  const restart = (crashed = false) => {
    if (!crashed) managers.at(-1)?.dispose();
    const manager = new CapsuleManager(options);
    managers.push(manager);
    return manager;
  };
  const manager = restart();
  cleanup.push(async () => {
    managers.at(-1)?.dispose();
    if (db.isPersistent()) await store.collect().catch(() => {});
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  async function publish(sample = a) {
    const fromDir = path.join(dir, 'release');
    const id = sample.policy.target.artifactId;
    await fs.mkdir(path.join(fromDir, 'artifacts'), { recursive: true });
    await fs.writeFile(path.join(fromDir, 'policy.json'), encode(sample.envelope));
    const prefix = path.join(fromDir, 'artifacts', id);
    await fs.writeFile(prefix + '.files.json', manifest(id));
    await fs.writeFile(prefix + '.zip', zips.get(id)!);
    return { fromDir };
  }
  return { manager, source, resources, store, restart, publish };
}

export function capsuleClock() {
  let now = 0;
  const tasks = new Map<() => void, number>();
  return {
    now: () => now, random: () => 0.5,
    schedule(delay: number, work: () => void) {
      tasks.set(work, now + delay);
      return () => { tasks.delete(work); };
    },
    tick(ms: number) {
      now += ms;
      for (const [work, deadline] of tasks) {
        if (now < deadline) continue;
        tasks.delete(work);
        work();
      }
    },
  };
}
