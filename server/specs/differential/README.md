# 差分测试（Differential Testing）

God File 拆分期间用于保证「拆分前后行为完全一致」的安全网。

## 原理

- **基准 commit**：`24707b1`（`release/v0.2.11` 合并进 `main` 后的提交）
- **legacy oracle**：`legacy/*.legacy.ts` 是基准 commit 上旧实现的快照（由 `scripts/materialize-legacy.mjs` 自动生成，相对 import 已修正到当前源码路径）
- **当前实现**：`server/src/modules/punch/*.ts`
- 每一条差分用例把同一份输入同时喂给旧实现与新实现，逐步骤比较返回值、抛错（名称 + message）和完整状态快照
- 随机性使用可注入的确定性 PRNG（`makeSeededRng`），fast-check 失败时可通过 seed 复现

## 运行

```sh
# 在 apps/lec-orbit 根目录
bun run test:diff

# 或在 server 目录
bun test specs/differential/
```

## 重新生成 legacy 快照

```sh
# apps/lec-orbit 根目录
node scripts/materialize-legacy.mjs            # 默认 24707b1
node scripts/materialize-legacy.mjs <git-ref>
```

> 不要手工编辑 `legacy/` 下的文件。

## 当前覆盖

| 文件 | 覆盖内容 |
| --- | --- |
| `punch-card-engine.diff.spec.ts` | 导出契约；固定场景（连续抽卡、乐币不足、SR/SSR 保底边界、27 张卡 × 目标 use、fuse/split 及 boostTier、fuse-batch）；150 组 fast-check 随机场景 |
| `punch-title-engine.diff.spec.ts` | 导出契约；空输入/完整场景/18000s 会话边界；时间工具（固定样本 + 随机）；streak/release 工具；回执解析器随机输入；`projectMemberTitleDisplay`；100 组 fast-check 随机团队评估场景 |

## 拆分完成后

1. 对应文件拆分验收通过（全量单测 + e2e + 差分测试全绿）后，**删除该文件的 legacy 快照**；
2. 把差分测试中仍有长期价值的部分（属性测试、固定回归场景）保留，去掉 `legacy` 引用；
3. 后续拆 `localDb`、`windowManager`、`authService`、`containerManager`、`useOrbitStore` 等模块时，按同一模式扩展本目录。
