import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { capsuleKeys as clientCapsuleKeys } from '../electron/capsules/capsuleKeys';
import { lecDocChannelConfig } from '../electron/capsules/capsuleSeed';
import { capsuleKeys as serverCapsuleKeys } from '../server/src/modules/capsules/capsule-crypto';
import vector from '../server/scripts/capsule/policy-vector.json';
import {
  CAPSULE_BRIDGE_PROTOCOL_VERSION,
  CAPSULE_DOC_API_CONTRACT,
} from '../src/shared/capsule';

const ROOT = path.resolve(import.meta.dir, '..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

function interfaceMemberNames(source: string, name: string, fileName = 'capsule.ts'): string[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const iface = sf.statements.find(
    (node): node is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(node) && node.name.text === name,
  );
  if (!iface) throw new Error(`未找到接口 ${name}`);
  return iface.members
    .map((member) => {
      if (!ts.isPropertySignature(member) && !ts.isMethodSignature(member)) {
        throw new Error(`接口 ${name} 包含不支持的成员形态`);
      }
      return member.name.getText(sf).replace(/^['"]|['"]$/g, '');
    })
    .sort();
}

function exportedPems(ring: ReadonlyMap<string, any>): Map<string, string> {
  return new Map(
    [...ring.entries()].map(([keyId, key]) => [
      keyId,
      String(key.export({ type: 'spki', format: 'pem' })),
    ]),
  );
}

describe('Capsule 契约与密钥配置防漂移', () => {
  test('渠道配置、协议版本、服务端迁移种子与策略向量保持一致', () => {
    expect(lecDocChannelConfig.channel).toBe('lec-doc');
    expect([...lecDocChannelConfig.bridgeProtocols]).toEqual([CAPSULE_BRIDGE_PROTOCOL_VERSION]);
    expect([...lecDocChannelConfig.apiContracts]).toEqual([CAPSULE_DOC_API_CONTRACT]);

    const migration = read(
      'server/src/database/migrations/1766000000000-AddCapsuleRegistryTables.ts',
    );
    const seed = migration.match(
      /VALUES\s*\('([^']+)'\s*,\s*'[^']*'\s*,\s*true\s*,\s*ARRAY\[([^\]]*)\]\s*,\s*ARRAY\[([^\]]*)\]\s*,\s*ARRAY\[([^\]]*)\]\)/s,
    );
    expect(seed).not.toBeNull();
    expect(seed![1]).toBe(lecDocChannelConfig.channel);

    expect(vector.samples.length).toBeGreaterThan(0);
    for (const sample of vector.samples) {
      expect(sample.policy.channel).toBe(lecDocChannelConfig.channel);
      expect(sample.policy.target.bridgeProtocol).toBe(CAPSULE_BRIDGE_PROTOCOL_VERSION);
      expect(sample.policy.target.apiContract).toBe(CAPSULE_DOC_API_CONTRACT);
    }
  });

  test('OrbitCapsuleBridgeV1 接口成员与设计文档契约保持同步', () => {
    const source = read('src/shared/capsule.ts');
    const design = read('design/orbit-capsule-v0.2.10.md');
    const block = design.match(/```ts\r?\ninterface OrbitCapsuleBridgeV1 \{([\s\S]*?)\r?\n\}/)?.[1];
    expect(block).toBeDefined();
    const documentMembers = interfaceMemberNames(
      `interface OrbitCapsuleBridgeV1 {${block!}}`,
      'OrbitCapsuleBridgeV1',
      'design.md',
    );
    expect(interfaceMemberNames(source, 'OrbitCapsuleBridgeV1')).toEqual(documentMembers);

    const documentedProtocol = Number(block!.match(/readonly protocolVersion:\s*(\d+)/)?.[1]);
    expect(documentedProtocol).toBe(CAPSULE_BRIDGE_PROTOCOL_VERSION);
    expect(read('electron/doc/docPreload.ts')).toContain(
      'protocolVersion: CAPSULE_BRIDGE_PROTOCOL_VERSION',
    );
  });

  test('客户端与服务端公钥环逐槽一致且每个环境至少保留当前与下一把密钥', () => {
    const allClientKeyIds: string[] = [];
    for (const environment of ['production', 'staging'] as const) {
      const clientRing = exportedPems(clientCapsuleKeys(environment));
      const serverRing = exportedPems(
        serverCapsuleKeys({
          capsuleEnvironment: environment,
          nodeEnv: environment === 'staging' ? 'production' : 'production',
          capsulePublicKeys: {},
        } as never),
      );
      const clientEntries = [...clientRing.entries()].sort(([a], [b]) => a.localeCompare(b));
      const serverEntries = [...serverRing.entries()].sort(([a], [b]) => a.localeCompare(b));
      expect(clientEntries.map(([keyId]) => keyId)).toEqual(serverEntries.map(([keyId]) => keyId));
      expect(clientEntries.length).toBeGreaterThanOrEqual(2);
      expect(new Map(clientEntries)).toEqual(new Map(serverEntries));
      for (const [keyId, pem] of clientEntries) {
        expect(keyId.startsWith(`${environment}-`)).toBe(true);
        expect(pem.startsWith('-----BEGIN PUBLIC KEY-----')).toBe(true);
        allClientKeyIds.push(keyId);
      }
    }

    const migrationFiles = readdirSync(path.join(ROOT, 'server/src/database/migrations'))
      .filter((file) => file.endsWith('.ts'))
      .map((file) => read(`server/src/database/migrations/${file}`));
    const migratedKeyIds = new Set(
      migrationFiles.flatMap((sql) => [...sql.matchAll(/'(production|staging)-v\d+'/g)].map((match) => match[0].slice(1, -1))),
    );
    for (const keyId of allClientKeyIds) expect(migratedKeyIds.has(keyId)).toBe(true);
    expect(migrationFiles.some((sql) => sql.includes('supported_bridge_protocols'))).toBe(true);
    expect(migrationFiles.some((sql) => sql.includes('supported_api_contracts'))).toBe(true);
  });
});
