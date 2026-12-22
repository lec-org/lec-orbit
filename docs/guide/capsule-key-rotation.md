# Capsule 密钥轮换与交接 SOP

本 SOP 适用于 Orbit Capsule 渠道签名策略（`SignedCapsulePolicy`）的 Ed25519 密钥生命周期管理。目标不是“换一把钥匙”，而是保证存量宿主、签名种子、回退包和策略历史在轮换期间都能连续验签，并且在私钥泄露时能够在限定时间内完成止损。

## 1. 权责边界

| 资产 | 保存位置 | 负责人 | 禁止事项 |
| --- | --- | --- | --- |
| 发布签名私钥 | 受保护的发布环境变量 `CAPSULE_SIGNING_KEY_FILE` 指向的密钥文件 / 密钥管理系统 | Capsule 发布负责人 + 至少一名备份保管人 | 禁止提交仓库、写入 PR/Issue、贴进聊天或 CI 日志 |
| 客户端公钥环 | `electron/capsules/capsuleKeys.ts` 的 `slots` | Orbit 客户端维护者 | 禁止把私钥或测试私钥混入槽位 |
| 服务端公钥环 | `server/src/modules/capsules/capsule-crypto.ts` 的 `slots` | Orbit 服务端维护者 | 客户端与服务端槽位必须逐键一致 |
| 渠道密钥白名单 | `capsule_channels.allowed_key_ids`（初始迁移 `server/src/database/migrations/1766000000000-AddCapsuleRegistryTables.ts`） | 发布管理员 | 轮换期间必须同时包含旧钥与新钥 |
| 渠道协议配置 | `lecDocChannelConfig.bridgeProtocols / apiContracts` 与 `CAPSULE_BRIDGE_PROTOCOL_VERSION / CAPSULE_DOC_API_CONTRACT` | Orbit 平台维护者 | 改动契约必须同步设计文档、迁移种子和策略向量 |

密钥命名固定为 `<environment>-v<序号>`，`production` 与 `staging` 公钥环严格隔离；`production` 环境的策略只允许以 `production-` 开头的 `keyId` 签名。

## 2. 双钥常备模型

每个环境必须至少保留 **当前钥 + 下一把备用钥** 两个槽位：

- Orbit 发版和签名种子只信任仓库中已发布的公钥；
- `staging` 只用于演练，禁止使用 `production` 私钥；
- 正常轮换遵循“**先分发下一把公钥，再切换签名私钥，最后退役旧钥**”，任何时刻都不让存量宿主失去验签能力；
- `server/scripts/capsule/release.mjs` 的 `publicKeys` 必须包含验证历史策略所需的旧钥与新钥，不能只放当前签名公钥。

## 3. 正常轮换步骤

### 步骤 0：准备与记录

1. 在密钥管理系统（或离线受控环境）生成新的 Ed25519 密钥对，记录新 `keyId`，例如 `production-v3`；
2. 创建轮换记录（见第 6 节模板），明确旧钥 `keyId`、新钥 `keyId`、计划发布日期与回退负责人；
3. 确认当前生产版本仍支持旧钥，且新钥只交给签名任务使用。

### 步骤 1：先分发新公钥

1. 将新公钥分别加入客户端 `electron/capsules/capsuleKeys.ts` 和服务端 `server/src/modules/capsules/capsule-crypto.ts` 的 `slots.<environment>`；旧钥必须保留；
2. 若包含渠道白名单变更，新增迁移把新 `keyId` 加入目标渠道 `allowed_key_ids`；若只是后备公钥可先只加公钥环，实际启用签名前再确保白名单包含新 `keyId`；
3. 运行契约防漂移检查，确认两端公钥逐槽一致且每个环境至少两把钥：

   ```bash
   bun test test/capsuleContract.test.ts
   cd server && bun run test:capsule
   ```

4. 发布包含新公钥的 Orbit 客户端，等待存量宿主更新到覆盖用户；种子与可回退包仍由旧钥签名，因此这一阶段不会破坏在线验签。

### 步骤 2：切换发布端签名

1. 在受保护发布环境准备 `CAPSULE_SIGNING_KEY_FILE` 指向新私钥；
2. 构造发布计划时使用新 `keyId`，并在 `publicKeys` 中同时放入旧钥与新钥（历史策略读回需要旧钥验签）；
3. 预期序号 `expectedSeq` 必须与当前渠道最高序号一致，提交前由 `release.mjs` 复核部署证明 `deployment.apiContracts` 与目标 `apiContract`；
4. 先用 `staging` 完整演练一次发布与回滚，再执行生产发布；
5. 发布后在 Orbit 管理端/客户端确认新策略 `keyId` 为新钥、历史策略仍可验签、频道收到 `capsule.updated` 通知。

### 步骤 3：观察期后退役旧钥

1. 观察期至少覆盖一个发布周期，并确认：存量宿主最低版本已包含新公钥、签名种子可正常启动、回退包验签正常、策略历史可读；
2. 从客户端与服务端 `slots` 移除旧公钥，并同步更新通道白名单迁移（保留历史记录审计能力）；
3. 旧私钥在密钥管理系统标记为 destroyed/retired，禁止继续用于任何签名任务；
4. 运行 `bun test test/capsuleContract.test.ts`、`cd server && bun run test:capsule` 与 `bun run typecheck`，确认没有残留单钥假设。

## 4. 紧急轮换（私钥泄露 / 签名环境失陷）

1. **立即停止**旧发布任务的执行权限，冻结发布管理令牌，保留审计日志；
2. 生成新密钥对并加入客户端/服务端公钥环与渠道白名单，尽快发布带新受信公钥的 Orbit 版本；
3. 使用新私钥签发新的可信策略，必要时包含 `force` 模式并撤销受影响制品（`revokedArtifactIds`），不要继续使用旧钥重签历史；
4. 通过受控渠道通知成员升级 Orbit；旧宿主在升级前仍可能信任旧钥，必须把“升级到含新公钥版本”作为止损动作写入公告；
5. 更新签名种子与构建产物，确认回落/回退路径都只依赖新钥；
6. 完成复盘：泄露路径、影响制品范围、旧钥退役确认、补充的预防措施写入轮换记录。

## 5. 交接清单（负责人变更时必须逐项确认）

- [ ] 当前生产/预发签名 `keyId` 与公钥槽位清单已核对；
- [ ] 私钥保管位置、访问审批流程与备份保管人已交接（私钥本身不经聊天/邮件明文传输）；
- [ ] 发布管理令牌 `CAPSULE_ADMIN_TOKEN` 与对象存储写入凭据保管人已交接；
- [ ] 最近一次正常轮换与紧急演练记录可查；
- [ ] 渠道 `allowed_key_ids`、`supported_bridge_protocols`、`supported_api_contracts` 与代码配置一致；
- [ ] 新负责人已在 `staging` 独立完成一次发布 + 回滚演练；
- [ ] 联系人、升级渠道与应急停止权限已写入值班文档。

## 6. 轮换记录模板

```text
日期：
环境：production / staging
旧 keyId：
新 keyId：
公钥分发版本：
计划 expectedSeq：
实际 policySeq：
发布/回滚结果：
观察期结束日期：
旧钥退役日期与执行人：
应急事件（如有）：
复盘链接：
```

## 7. 自动化防线

CI 会执行以下检查，任何一项失败都禁止合并或发版：

- `test/capsuleContract.test.ts`：桥接协议版本、`apiContract`、渠道配置、服务端迁移种子与策略向量一致；`OrbitCapsuleBridgeV1` 接口与设计文档同步；客户端/服务端公钥环逐槽一致且每个环境至少两把密钥；
- `server/scripts/capsule/release.test.mjs`（`cd server && bun run test:capsule`）：验签向量、发布/回滚、并发冲突、篡改拒绝与公钥历史校验；
- 注意：CI 只能验证仓库内的契约和密钥环，**无法代替生产环境 `verify-network-policy.sh` 式的实机确认**；每次真实轮换仍须按本 SOP 执行并保留记录。
