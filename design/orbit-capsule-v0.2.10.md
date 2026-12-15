# Orbit Capsule（资源胶囊）架构设计 · v0.2.10

**本期决策**　Orbit Server 统一分发桌面资源胶囊，PostgreSQL 是策略提交与审计的唯一权威源。业务子平台从同一次 Web 构建导出制品，前端通过统一桥接报告就绪和编辑状态。Orbit 桌面端按渠道独立验签、安装和恢复，用户编辑期间保留当前挂载。

**本期范围**　交付多渠道注册、发布与回滚、平台权限、更新通知和桌面运行时，只启用 `lec-doc`。后续 LecDrive（`lec-drive`）、博客、工具等可复用同一套分发协议，无需给业务后端增加胶囊模块。

**非目标**　不接入第二个真实业务渠道，不做移动端或其他宿主端，不建运维台 UI、灰度分桶、遥测大盘或自动止损。本期只做整包更新，不做差分、双编辑视图或完整离线编辑。主程序、原生模块、Preload 与小程序沿用各自的发布链路。

## 1. 源码基线与迁移起点

Orbit 基线为 `release/v0.2.10@6ed6fe2`。源码链接与行号均指向该提交。未标明仓库的路径相对 `lec-orbit` 根目录。LecDoc 路径相对 `lec-doc` 仓库根目录，核对点为 `feat/orbit-capsule-v1@e5a5225`。本节记录代码现状，后文描述目标架构与验收条件，不推断线上部署状态。

| 接入点 | 已有实现与待改处 |
| --- | --- |
| [服务端模块](../server/src/app.module.ts#L32)、[环境配置](../server/src/config/env.config.ts#L72)、[数据源](../server/src/database/data-source.ts#L138) | 已有数据库、认证、存储与实时模块。尚未注册胶囊模块，`LEC_S3_*`、`PUNCH_S3_*` 各有用途。迁移列表末项为 `AddCalendarOccurrences1765900000000`。 |
| [AuthService](../server/src/modules/auth/auth.service.ts#L96)、[AuthUser](../server/src/modules/auth/auth.types.ts#L2)、[CaptainGuard](../server/src/common/guards/captain.guard.ts#L17) | JWT 从组织角色和 `studio:admin:access` 判定 `isCaptain`，不透明令牌走 `/me` 和角色判断。队长守卫只检查 `isCaptain`，尚无平台权限集合。 |
| [主进程](../electron/main.ts#L1358)、[旧分发源](../electron/capsules/sources/lecDocCapsuleSource.ts#L74)、[发布工作流](../.github/workflows/release.yml#L169) | 打包态直接构造一套 Doc 管理器与健康检查。运行时和 CI 均指向 LecDoc。CI 已固定同一份签名种子供双平台打包。 |
| [类型](../electron/capsules/capsuleTypes.ts#L3)、[验签](../electron/capsules/capsuleVerifier.ts#L20)、[安装](../electron/capsules/capsuleInstaller.ts#L8)、[种子](../electron/capsules/capsuleSeed.ts#L7)、[公钥](../electron/capsules/capsuleKeys.ts#L7) | 渠道字面量、入口标记和种子路径写死。四把公钥已填入，当前只按环境选取。 |
| [CapsuleStore](../electron/capsules/capsuleStore.ts#L38)、[LocalDB](../electron/storage/localDb.ts#L57)、[SQLite 迁移](../electron/storage/localDb.ts#L384) | Store 引用具体 `LocalDB` 类型，后者引用胶囊领域类型。SQLite 已在 `user_version = 6` 建立按环境和渠道隔离的两张表。 |
| [策略选择](../electron/capsules/capsulePolicy.ts#L99)、[管理器](../electron/capsules/capsuleManager.ts#L207)、[健康观察](../electron/capsules/capsuleHealth.ts#L90)、[视图](../electron/windows/windowManager.ts#L784)、[本地宿主](../electron/doc/localDocHost.ts#L537)、[桥接](../electron/doc/docPreload.ts#L40) | 已有后台检查、固定挂载、按读验证、安全刷新和健康回退。当前只暴露 `window.orbitDocBridge`。 |
| LecDoc 的 `services/lec-doc/scripts/capsule/build.mjs`、`deploy/lec-doc/Dockerfile`、`services/lec-doc/src/core/lec/capsule/` | 已有 `--channel` 和 `capsule-export`，入口仍强制要求 Doc 占位符。三条分发路由和依赖对象存储条件写的发布脚本均在 LecDoc。 |

## 2. 分发与发布中枢

### 2.1 职责与数据流

```mermaid
flowchart LR
    Build["业务前端原始 dist"] --> Web["业务 Web 镜像"]
    Build -->|确定性打包| CLI["受保护的发布 CLI"]
    Web -->|部署完成与契约证明| CLI
    CLI -->|上传 ZIP 与清单| S3["RustFS 不可变制品"]
    subgraph Server["Orbit Server"]
        Admin["管理接口与权限校验"] --> Release["发布与回滚服务"]
        Release -->|锁渠道行并追加| PG["PostgreSQL 渠道与发布记录"]
        Release -->|提交成功后| Hub["RealtimeHub"]
        Read["公开只读接口"] -->|最新已提交策略| PG
    end
    CLI -->|签名候选与预期序号| Admin
    Read -->|原始字节| S3
    Hub -.->|提示检查| Registry["桌面渠道注册表"]
    Registry --> Manager["各渠道独立管理器"]
    Manager -->|HTTPS 拉取| Read
    Manager --> Local["本地验签、安装、挂载与恢复"]
    Local --> View["业务视图与受限桥接"]
    View -->|业务 API 与协作| Business["业务后端"]
```

在 `server/src/app.module.ts` 注册拟增的 `server/src/modules/capsules/` 模块。公开读取和受保护管理使用独立控制器。按 [Nest 启动入口](../server/src/main.ts#L16) 的现有方式显式声明 `api/capsules/v1` 前缀。正式分发源固定为 **`https://orbit.lecspace.top`**。`doc.lecspace.top` 继续承载 LecDoc Web、业务 API 和协作，不再分发胶囊。胶囊模块不代理各平台的业务请求。

### 2.2 公开只读接口

| 路由 | 响应 |
| --- | --- |
| `GET /api/capsules/v1/:channel/policy.json` | 返回该环境、渠道最大已提交 `policy_seq` 对应的原始签名信封。`Cache-Control: no-cache, must-revalidate`，按信封字节生成 ETag。304 仅复用同一作用域、同一 ETag 的已验签缓存。 |
| `GET /api/capsules/v1/:channel/artifacts/:artifactId.zip` | 原始 ZIP，`Cache-Control: public, max-age=31536000, immutable`。 |
| `GET /api/capsules/v1/:channel/artifacts/:artifactId.files.json` | 同一制品的原始清单字节，缓存策略同 ZIP。禁止 JSON 包装、重排或补换行。 |

- 三条 GET 不要求登录，不携带用户 Cookie。环境取自服务端部署配置 `CAPSULE_ENVIRONMENT`（`production` 或 `staging`）。渠道只允许小写字母、数字和中划线组成的单个安全路径段，保留 `admin`，并须命中已启用注册项。`artifactId` 必须为 64 位小写十六进制 SHA-256。服务端拼接对象键，拒绝自定义路径、跨环境读取和重定向。
- 未知或停用渠道、缺失策略或对象返回 404，依赖故障返回 5xx，不返回 SPA 页面。允许按确切摘要回读待发布制品，以便提交前验证。对象可读不代表获准安装。停用渠道无法撤回已缓存资源，需要撤销时先发布签名策略。
- 在 `server/src/config/env.config.ts` 的 `RawEnvSchema`、`AppConfig` 和 `loadAppConfig` 接入独立的 `CAPSULE_S3_*` 配置，包含端点、桶、区域和访问凭据。分发副本对制品桶只读，受保护的制品上传任务单独授权。不得回落到公共存储、LecPunch 或业务附件凭据。RustFS 只存 `capsules/<env>/<channel>/artifacts/<id>.zip` 与 `capsules/<env>/<channel>/artifacts/<id>.files.json`，不存当前策略、历史策略或序号。

### 2.3 PostgreSQL 注册表与不可变发布记录

新增幂等 TypeORM 迁移 `server/src/database/migrations/1766000000000-AddCapsuleRegistryTables.ts`。在新模块下定义两个实体，通过 `TypeOrmModule.forFeature([CapsuleChannelEntity, CapsuleReleaseEntity])` 注册，并将实体、迁移分别加入 [ALL_ENTITIES](../server/src/database/data-source.ts#L84) 和 [ALL_MIGRATIONS](../server/src/database/data-source.ts#L138)。生产保持 `synchronize: false`。

| 表与实体 | 字段和约束 |
| --- | --- |
| `capsule_channels` · `CapsuleChannelEntity` | `channel text` 主键，`name text`、`enabled boolean`、`allowed_key_ids text[]`、`supported_bridge_protocols integer[]`、`supported_api_contracts integer[]`、`created_at`、`updated_at`。预置并启用 `lec-doc`（云文档），桥协议和 API 契约初值均为 `[1]`。密钥白名单初始包含第 4.1 节的四个 ID，验签时与当前环境、渠道的可信公钥环取交集。 |
| `capsule_releases` · `CapsuleReleaseEntity` | 联合主键 `(environment, channel, policy_seq)`，`channel` 外键指向注册表。`policy_seq`、`revision` 为正 `bigint` 且 `revision ≤ policy_seq`。保存 `artifact_id`、`signed_policy`（原始信封文本）、`payload_sha256`、`action`、`mode`、`git_sha`、`operator`、`deployment_name`、`image_digest`、`created_at`。按 `(environment, channel, artifact_id, policy_seq)` 建历史查询索引。 |

迁移可重复建表、建索引和插入初始渠道，已有行冲突时跳过，保留运维调整过的启用态和白名单。时间字段用 `timestamptz`。发布表只允许追加和读取，禁止更新或删除历史行。策略和审计同一行提交，无需另写“当前版本”指针。所有序号进入线协议前检查 JavaScript 安全整数范围。

### 2.4 平台权限与管理接口

在 `server/src/modules/auth/` 定义 `PlatformPermission` 枚举、`@RequirePermissions(...)` 和 `PermissionsGuard`，通过 [AuthModule](../server/src/modules/auth/auth.module.ts#L9) 注册并导出守卫。`AuthUser` 新增必填 `permissions: string[]`。保留 `isCaptain`、`@RequireCaptain()` 与 `CaptainGuard` 的既有逻辑，旧接口行为不变。胶囊管理不要求队长身份，单凭 `isCaptain` 也不能获得平台权限。

1. `AuthService` 在 LecSSO JWT 验签后，按空白拆分 `scope`，提取目标组织的可信组织权限和 `organization_roles`。仅对匹配 Orbit API 受众与配置组织的授权生效，受众与组织分别取自 `LEC_ORBIT_API_RESOURCE` 和 `LEC_SSO_ORG_ID`。带组织前缀的角色须精确匹配，无前缀角色须能确认所属组织。显式权限与角色映射取并集，按枚举白名单过滤、去重。旧 `studio:admin:access` 不自动扩展为胶囊写权限。
2. 不透明令牌沿用 `/me` 身份校验和缓存。JWT 和 `/me` 响应都必须明确声明 `aud`，其字符串值或数组中的一项须与 `LEC_ORBIT_API_RESOURCE` 完全一致。资源未配置、受众缺失或不匹配、组织归属无法确认时，平台权限均返回 `[]`，不改变原有 `isCaptain` 判定与业务接口行为。未识别角色和其他组织的授权均不授予权限。以下为本期建议的默认映射，具体角色由 LecSSO 分配。

| 目标组织角色 | `platform:capsule:read` | `platform:capsule:publish` | `platform:capsule:rollback` |
| --- | --- | --- | --- |
| `studio-admin` | 允许 | 允许 | 允许 |
| `maintainer` | 允许 | 允许 | — |
| `release-ops` | 允许 | 允许 | 允许 |
| 仅 `captain` 或无映射角色 | — | — | — |

管理接口先经 [SsoAuthGuard](../server/src/common/guards/sso-auth.guard.ts#L25) 认证，再由 `PermissionsGuard` 检查声明的权限。多个静态权限须全部满足。缺少有效身份返回 401，权限不足返回 403。管理路由未声明权限时拒绝访问。

| 预留管理路由 | 授权与行为 |
| --- | --- |
| `GET /api/capsules/v1/admin/channels` | `platform:capsule:read`，列出渠道、启用态与兼容范围。 |
| `GET /api/capsules/v1/admin/channels/:channel/releases` | `platform:capsule:read`，按当前环境和渠道分页倒序读取发布历史与审计信息。 |
| `POST /api/capsules/v1/admin/channels/:channel/releases` | `action=publish` 需要 `platform:capsule:publish`，`action=rollback` 需要 `platform:capsule:rollback`。传入 `expectedSeq`、签名候选和部署证明，返回已提交序号及制品摘要。 |

两个 GET 用 `@RequirePermissions(PlatformPermission.CapsuleRead)` 声明读权限。POST 使用按动作匹配的权限声明，分别映射到 `PlatformPermission.CapsulePublish`、`PlatformPermission.CapsuleRollback`，不能把两个写权限静态叠加。守卫先检查请求动作，发布服务再校对验签后的 `action` 并复查对应授权。未知动作、请求与签名不一致、以发布名义降低修订号均拒绝。`operator` 取自已认证主体，禁止从请求体指定。CLI 经同一管理接口调用发布服务，后续运维台沿用该入口，不另设绕过授权的数据库写入路径。

### 2.5 发布、回滚与并发

1. **准备制品。** 业务流水线从未注入运行配置的原始 `dist` 同时生成 Web 镜像和胶囊。发布任务上传 ZIP 和清单，按内容寻址，已有对象只校验复用，不同字节立即中止。通过 Orbit 公开路径回读，核对两份摘要、大小和清单渠道。确认业务镜像已完成滚动部署，核对 Deployment、镜像摘要、构建提交和在役 API 契约。
2. **构造候选。** 读取同一环境和渠道的最近记录，首次 `expectedSeq = 0`。受保护签名环境以 `expectedSeq + 1` 作为候选 `policySeq`。新摘要的 `revision` 等于首次发布序号，同摘要必须复用原始目标元数据。回滚仅选取本渠道历史制品，重新回读并确认当前后端兼容，保留原 `revision`，以新序号签发 `rollback`。例如 A 首发 100、B 首发 101，回滚 A 的序号为 102，修订号仍为 100。
3. **提交前校验。** 服务端独立验签并复核作用域、目标、部署证明、制品与兼容性。网络 I/O、上传和签名均在事务外完成。Ed25519 私钥仅在受保护签名环境使用，不进入业务镜像、分发副本、桌面包和日志。
4. **原子追加。** 使用 `DataSource.transaction(async manager => …)`，所有库操作经事务内的 `manager`。先按 `channel` 对 `capsule_channels` 行加 `pessimistic_write` 锁，再确认启用态、许可密钥、桥协议与 API 契约。按 `(environment, channel)` 重读最大已提交序号，须等于 `expectedSeq`，签名序号须等于该值加一。复核历史目标、撤销列表和修订下限，原子插入一行 `capsule_releases`。首发同样锁注册行，不能依赖锁定尚不存在的发布记录。
5. **处理结果。** 前序冲突返回 409，重新读取后由操作者判断，禁止自动重签覆盖。失败不公开候选、不广播，孤立制品不能推进策略。响应丢失时查询已提交序号和载荷摘要确认结果。所有副本从 PostgreSQL 读取已提交记录，数据库不可用时不切换权威源。策略提交完全不依赖 RustFS `If-Match` 或 ETag 条件写。
6. **通知。** 事务成功返回后调用 [RealtimeHub.broadcast](../server/src/modules/realtime/realtime.hub.ts#L181)，发送 `{ type: 'capsule.updated', payload: { channel, policySeq } }`。沿用 `/api/v1/ws`。配置 `REDIS_URL` 时复用 Redis 跨副本转发，否则只投递本机连接。推送失败记录告警，由轮询补齐，不能回滚已提交发布。回滚业务镜像、发布回滚策略和桌面本地故障回退是三个独立动作。

## 3. 制品协议与跨仓交付

### 3.1 构建、发布与测试向量

| 归属 | 本期调整 |
| --- | --- |
| LecDoc 构建 | 保留 `services/lec-doc/scripts/capsule/build.mjs` 和 `build.test.mjs`。沿用 `--dist`、`--out`、`--git-sha` 和 `--channel`，新增可选 `--entry-marker`。通用 Vite 构建省略标记时只跳过占位符检查，仍验证非空入口、本地依赖、路径与字节上限。 |
| LecDoc 镜像 | `deploy/lec-doc/Dockerfile` 的 `capsule-build` 显式传 `--channel lec-doc --entry-marker '<!--window-config-->'`，`capsule-export` 导出 ZIP、清单和构建摘要。默认目标仍是 Web 运行镜像。输出在 `dist` 之外，拒绝已注入 `window.CONFIG` 或含 `index-template.html` 的 Doc 产物。 |
| LecDoc 前端 | `apps/lec-doc/src/lib/orbit-bridge.ts`、`apps/lec-doc/src/lib/orbit-lifecycle.ts` 和 `apps/lec-doc/src/components/shell/OrbitBootReporter.tsx` 仅承担桥接适配、编辑保护和就绪探针。普通 Web 无桥可运行。 |
| Orbit 发布 | 将 LecDoc 的 `services/lec-doc/scripts/capsule/release.mjs` 迁为 `server/scripts/capsule/release.mjs`，同步迁移 `release.test.mjs`。发布和回滚都支持 `--channel`，校对计划、清单、签名和路由中的渠道。CLI 负责准备、签名、调用管理接口，唯一提交逻辑见第 2.5 节。移除旧条件写探测脚本 `probe-storage.mjs`，上传逻辑改用独立胶囊存储配置，测试改用固定构建样本，消除对邻仓脚本的导入。 |
| Orbit 测试 | `server/scripts/capsule/policy-vector.json` 为迁入后的唯一固定向量。当前 LecDoc 的 `services/lec-doc/scripts/capsule/policy-vector.json` 与 Orbit 的 `test/fixtures/capsule/policy-vector.json` 字节一致。统一修改桌面测试及辅助函数的导入和读盘路径，移除两处旧副本。保留原始字节摘要、测试公钥、发布、回滚和篡改用例，另用虚拟渠道验证隔离。 |

LecDoc 服务端删除 `services/lec-doc/src/core/lec/capsule/` 整个模块及测试，从 `services/lec-doc/src/core/core.module.ts` 移除 `CapsuleModule` 和中间件排除项，从 `services/lec-doc/src/main.ts` 移除 `isPublicCapsuleGet` 例外。清理 `deploy/lec-doc/.env.example` 及部署中的胶囊配置、凭据和旧发布任务。构建脚本只在构建期运行，业务后端不承担胶囊鉴权、存储、分发、签名或迁移。

### 3.2 V1 线协议

沿用 [现有字段](../electron/capsules/capsuleTypes.ts#L8) 和 [验签字节约定](../electron/capsules/capsuleVerifier.ts#L81)。将 `CapsuleScope`、清单及开发种子的渠道从字面量改成经注册表校验的字符串，`LecDocSeed` 改为通用 `CapsuleSeed`。扩展渠道无需改变协议版本。

| 对象 | 字段与语义 |
| --- | --- |
| `SignedCapsulePolicy` | `keyId`、`algorithm: 'Ed25519'`、`payload`、`signature`。后两项使用无填充 Base64URL。签名输入为 UTF-8 的 `Orbit Capsule/v1`、一个零字节和原始策略 JSON 字节。`payload_sha256` 覆盖这段完整输入。先验原字节，再核对协议域并解析，禁止重排后验签。 |
| `CapsulePolicy` | `schemaVersion: 1`、`environment`、`channel`、`policySeq`、`issuedAt`、`action`（`publish / rollback`）、`mode`（`background / force`）、`target`、`revokedArtifactIds`、可选 `minAllowedRevision`、`remoteAllowed`。 |
| `CapsuleArtifact` | `revision`、`artifactId`（完整 ZIP 摘要）、`gitSha`、`zipBytes`、`filesSha256`（原始清单摘要）、`fileCount`、`uncompressedBytes`、`minOrbitVersion`、可选 `maxOrbitVersion`、`bridgeProtocol`、`apiContract`。 |
| `CapsuleFileManifest` | `{ schemaVersion: 1, channel, files: [{ path, size, sha256 }] }`。清单在 ZIP 外，不含发布序号。种子内嵌清单按同一规则还原字节后核验。 |
| `CapsuleSeed` | `schemaVersion: 1`。`kind: 'signed'` 含 `policy` 签名信封和 `filesManifest`。`kind: 'development'` 含 `channel`、`builtAt`、可选 `gitSha`，只允许未打包开发态使用。 |

ZIP 根为原始 `dist` 内容。相对路径使用正斜线、NFC，按 UTF-8 字节升序。固定 ZIP 时间、权限、条目顺序和压缩参数。清单按表中字段顺序编码为紧凑 UTF-8 JSON，无 BOM 和尾换行。摘要均为小写十六进制 SHA-256。宿主版本按 SemVer 闭区间检查。业务后端升级要兼容仍获准运行的资源，破坏性变更前评估离线旧端。

## 4. 桌面多渠道运行时

### 4.1 注册表与依赖方向

新增 `electron/capsules/capsuleRegistry.ts`。主进程在 `LocalDB` 与共享会话就绪后创建 `CapsuleRegistry`，以 `(environment, channel)` 为键，每项持有独立的源、`CapsuleStore`、`CapsuleManager` 和 `CapsuleHealth`。首期仅注册 `lec-doc`。服务端注册表控制哪些渠道可分发，桌面内置注册表控制宿主可运行哪些渠道。服务端响应或推送不能动态注册代码、指定挂载目录或改变信任根。

| 部件 | 目标行为 |
| --- | --- |
| 分发源 | 用 `electron/capsules/sources/orbitCapsuleSource.ts` 替换 `electron/capsules/sources/lecDocCapsuleSource.ts`。`OrbitCapsuleSource` 接受 `{ environment, channel, origin? }`，生产固定 `https://orbit.lecspace.top/api/capsules/v1/:channel`，禁止覆写。预发仅允许受信 HTTPS 源，回环测试通过测试注入。保留超时、取消、流式限额、无凭据和拒绝重定向。管理器同时核对源和 Store 的环境与渠道。 |
| 参数与校验 | `capsuleTypes.ts`、`capsuleVerifier.ts`、`capsuleInstaller.ts`、`capsuleManager.ts` 和 `capsuleHealth.ts` 去掉 Doc 专用类型、路径断言、入口标记和文案。所有下载、复用、安装、种子和挂载校验均显式传递作用域，要求策略与本地作用域一致、清单渠道匹配。Doc 入口规则、展示名和业务能力由渠道配置或宿主适配器提供。 |
| 密钥环 | `capsuleKeys.ts` 按 `(environment, channel)` 查找专属公钥环，未配置时回落到**同环境**的平台根公钥环。原样保留 `production-v1`、`production-v2`、`staging-v1`、`staging-v2` 四把 Ed25519 公钥。已配专属环却找不到 `keyId` 时拒绝，禁止跨环试钥。先随宿主分发新钥，再切签名，待种子和可回退包不再依赖旧钥时退役。 |
| 种子 | `capsuleSeed.ts` 不再导出固定的 Doc 生产作用域。注册项指定资源目录名、元数据文件名、入口标记、支持的桥协议和 API 契约。Doc 沿用 `lec-doc-dist`、`lec-doc-seed.json`、`<!--window-config-->` 和两组 `[1]`。资源名限可信根下的单个安全名称，禁止渠道间重用目录。 |
| 生命周期 | `electron/main.ts` 统一启动、转发唤醒与网络恢复，按渠道路由聚焦、检查和挂载。`WindowManager` 仅使用 Doc 注册项，`LocalDocHost` 保留会话、路由、配置注入与协作代理。退出时先解除监听、取消检查和健康观察、释放挂载，再关闭宿主与数据库。 |

在 `electron/capsules/` 内声明以下持久化端口，复用现有领域类型和 [LocalDB 方法](../electron/storage/localDb.ts#L413)。`electron/storage/localDb.ts` 实现端口，`CapsuleStore` 构造器只接收端口，主进程负责注入。这样胶囊模块不再导入具体数据库，存储层也无需引用 Store。

```ts
interface CapsulePersistencePort {
  isPersistent(): boolean
  getCapsuleChannel(scope: CapsuleScope): CapsuleChannelState | null
  listCapsuleArtifacts(scope: CapsuleScope): CapsuleArtifactRecord[]
  /** 同步事务内提交同一作用域的渠道状态、制品记录和可选删除项。 */
  saveCapsuleChannel(state: CapsuleChannelState, records?: CapsuleArtifactRecord[], removeId?: string): void
}
```

本地 SQLite 的 `capsule_channels` 以 `(environment, channel)` 为主键，保存防回放下限、策略信封、载荷摘要、ETag、启动记录和检查结果。`capsule_artifacts` 再以 `artifact_id` 区分制品，保存历史信封、修订号、健康、隔离和回收状态。复用现有第 6 版迁移。与 PostgreSQL 同名的本地渠道表仅保存设备状态。同步事务内不等待网络或文件 I/O。持久化不可用或记录冲突时停止自动推进，禁止以内存状态重置可信下限。

### 4.2 更新提示与调度

- 沿用 [主窗口 WS 连接](../src/app/App.tsx#L406)，在 [OrbitWsEvent](../src/services/orbitServerApi.ts#L294) 增加 `capsule.updated`，由 [applyOrbitWsEvent](../src/stores/useOrbitStore.ts#L1614) 通过受限 IPC 转交注册表。仅接受当前主窗口主框架，校验事件结构、渠道及序号（正安全整数）。当前环境由宿主确定，未知渠道忽略。
- 注册表按渠道节流，短时重复事件合并为一次 `checkForUpdate()`。在途检查期间的新提示最多追加一次尾部检查。`policySeq` 只作提示，不能提升本地序号、解除隔离、触发直接安装或强制刷新。所有变化都必须重新拉取并验签。推送丢失、未登录或断线时仍可更新。
- 沿用启动后 3～5 秒、后台每 30 分钟加 ±20% 抖动、唤醒后 5 秒、网络恢复后 2 秒、聚焦间隔 5～10 分钟的调度。手动检查跳过时间节流。同作用域合并检查和相同目标的下载，安装提交、激活、回退和回收按渠道串行。新策略可取消旧下载，提交前复查完整目标和准入状态。

### 4.3 四种状态与策略优先级

| 状态 | 字段 | 写入时机 |
| --- | --- | --- |
| 线上允许安装什么 | `acceptedPolicy.target` | 验签、防回放、结构与策略一致性检查通过即持久化，下载失败仍保留撤销和准入约束 |
| 哪份制品已经就绪 | `stagedArtifactId` | 完整校验、目录提交、复查当前策略后写入。过时或已撤销即清除。 |
| 视图实际运行什么 | `activeArtifactId` | 绑定当前挂载后写入并清除已消费的暂存指针，销毁后清空。重启时不把残留值当成运行中的视图。 |
| 哪份制品经过验证 | `lastKnownGoodId`、`previousGoodId` | 仅 H3 成功后滚动更新，重复启动同摘要不挤掉上一健康版本 |

例如 A 正在编辑，B 下载完成时，目标与待激活均为 B，运行与健康均为 A。切换后运行变为 B，健康仍为 A。B 观察期崩溃时可恢复 A，客户端不会因此自行改写线上目标。

1. 按环境、渠道验证签名种子和持久化策略。以 `max(seedPolicySeq, persistedPolicySeq)` 为下限，取可信的最高序号策略。种子下限取自签名策略，禁止用资源 revision 替代。低序号拒绝，同序号同载荷摘要幂等，同序号异摘要拒绝并告警。更高序号仅显式 `rollback` 可降低目标 revision。目标自身不得落入撤销列表或低于下限。
2. 按最新可信策略，对所有候选统一检查 `revokedArtifactIds`、`minAllowedRevision`、兼容性、完整性和隔离记录。新策略不再允许的下载或暂存立即失效。目标不兼容仍须执行该策略的撤销限制。宿主过旧引导升级 Orbit，过新或协议不支持则保留允许的兼容版本或显示恢复页，停止重复下载。
3. 优先复用已在本地且允许的目标。新版 Orbit 带来的更新种子优先于旧缓存，更新的已知策略也可要求保留较新健康包或退回旧制品。`background` 目标未就绪时先用允许的本地健康版本或种子，首次离线安装可直接启动签名种子。
4. `force` 独立于下载状态持久生效。下一次新建或安全切换须满足强制目标，未就绪时显示进度、重试和获准的浏览器入口。现有编辑会话提示先同步，禁止强杀。目标故障时若当前策略仍强制该目标，则进入恢复流程。只有新的可信策略放行其他版本，才能恢复本地启动。撤销和版本下限对种子、健康包、重试一律有效。
5. 本期不设硬性 `expiresAt`。`issuedAt` 不参与准入。请求失败保留已验证决策，分别记录成功检查时间、策略改变时间和最后错误。签名和序号可以拒绝已知旧策略，无法发现持续返回的合法旧策略背后是否已有新撤销。

## 5. 视图、桥接与故障恢复

### 5.1 统一前端桥接

在专用 Preload 挂载 `window.orbitCapsuleBridge`，所有渠道共享 `OrbitCapsuleBridgeV1`。LecDoc 保留 `window.orbitDocBridge` 兼容别名，生命周期方法指向同一实现，页面上下文、申请编辑权、浮层和主题等原有能力由 Doc 适配器保留。前端优先检测新桥，缺失时使用旧桥，避免重复注册或上报。普通浏览器无桥时跳过探针。

```ts
interface OrbitCapsuleBridgeV1 {
  readonly isOrbit: true
  readonly protocolVersion: 1
  reportReady(payload: { attemptId: string }): void
  reportBootFailed(payload: { attemptId: string, reason?: string }): void
  reportEditorState(state: {
    dirty: boolean, pendingChanges: number, pendingUploads: number,
    composing: boolean, pendingForm: boolean, drawing: boolean
  }): void
  onPrepareForReload(handler: (requestId: string) => void): () => void
  confirmReload(reply: { requestId: string, safe: boolean, reason?: string }): void
}
```

- **隐藏启动**：普通业务视图在 H1/H2 期间尚未挂入窗口，`document.visibilityState` 为 `hidden`，Chromium 可能暂停 `requestAnimationFrame`。应用壳提交后，隐藏时用短定时器上报 `reportReady`；可见时如等待动画帧，也必须有定时器兜底。只上报一次，卸载或失败时取消待执行的回调。仅等待动画帧会让页面与宿主互相等待。
- **旧种子兼容**：`did-finish-load` 只能证明入口加载完成，不能证明应用壳可用。宿主不代报 H2，也不提前展示业务视图。仅依赖动画帧的旧包须通过修复后的签名胶囊或新版随包种子替换。
- **身份校验。** 沿用 [主进程桥接入口](../electron/main.ts#L220) 和 [视图校验](../electron/windows/windowManager.ts#L655)。宿主将渠道、WebContents、主框架、精确本地 Origin、`mountId` 和 `attemptId` 绑定。页面只回传宿主注入的尝试标识，不能指定渠道或挂载。拒绝过期视图、子框架、SSO 和远端页面的健康报告。桥接不暴露令牌、文件路径、签名能力或通用 IPC。
- **编辑保护。** 外部授权页直接重载。本地应用尚未就绪且未报告编辑活动时可立即重建。其余刷新、可交互视图的故障恢复及休眠共用 [一次性握手](../electron/windows/windowManager.ts#L1102)。已就绪视图仍须确认编辑状态。主进程生成 `requestId`，页面汇总编辑器、标题防抖、表单、上传、输入法组合和绘图。LecDoc 的 `apps/lec-doc/src/features/editor/orbit-editor.ts` 要求本地同步完成、已与远端同步、无本地变更且 `provider.hasUnsyncedChanges === false`。断连无法判断时否决。只读页面无需等待不存在的协作连接。
- **确认与取消。** 页面短暂冻结输入并复查，主进程收到 `safe: true` 后再核对视图、挂载、路由、策略、暂存目标和激活状态。否决、缺失握手能力、3 秒超时或状态变化都保留原视图，页面最迟 4 秒自动解冻。协作确认不保证数据库已落盘，进程重启后不承诺恢复未同步草稿。

### 5.2 固定挂载与安全切换

1. 每个视图固定一份不可变挂载。后台安装只更新暂存状态，工作区提示「云文档已更新，刷新后生效」。切换标签、SPA 导航和下载结束均不重建。静态请求在首次异步等待前取得引用，结束、中止或异常时只释放一次。旧视图首次加载绘图等资源仍读取旧包。
2. 首开、休眠后重建或安全刷新时复核准入。已有视图通过握手后保存规范 URL，显示宿主骨架，停止接收旧挂载的新请求。销毁旧视图并排空已有请求后再绑定新挂载。排空超时保留引用，进入可重试恢复态，禁止旧请求改读新目录。
3. Doc 在同一进程内保持同一回环端口、Origin 和共享 Session，不清理 IndexedDB。新视图在 H2 前隐藏，登录和授权页面单独展示。本地同源 `/login` 可上报首绘、完成 H2，仅暂停 H3。外部 SSO 与 `/api/auth/*` 停留期间暂停启动和观察计时，拒绝就绪上报。视图代次变化时丢弃迟到回调。登出或切换账号优先失效旧会话、销毁视图并排空 Cookie 写入，避免旧身份进入新会话。

### 5.3 安装、读取与回收

| 关口 | 必须满足的条件 |
| --- | --- |
| 安装前 | 限制响应实际字节。校验策略信封、协议域和业务结构。先核对 `filesSha256` 再解析清单，核对渠道、路径、文件数、总大小。ZIP 流式写入临时文件，核对 `zipBytes` 和 `artifactId`，中断不提交。 |
| 解压与发布 | 检查中央目录和本地头一致性。拒绝绝对路径、穿越、空段、NUL、盘符、Windows 设备名及路径别名、大小写或 Unicode 折叠冲突、链接、特殊文件、加密和不支持的压缩。限制声明值和实际输出。逐文件比对大小、摘要与完整集合，额外文件也拒绝。 |
| 挂载与读取 | 每次挂载复核签名、清单、非空入口、渠道声明的占位符和本地 JS、CSS、modulepreload，拒绝未授权远端入口。仅在验证后的 HTML 上注入主题、白名单配置和启动参数。动态 chunk、Worker、WASM、字体等首次读取须校验并返回**同一份 Buffer**。按挂载代次限量缓存，淘汰后重读重验。禁止只缓存校验标记再按路径开流。 |
| 本机 HTTP / WS | 仅监听 IPv4 回环，精确检查 Host 和端口。在读取 Cookie 前校验 Origin、请求上下文和方法，拒绝跨站敏感请求，保留明确的 SSO 回调。Doc 代理限定 `/api`、`/socket.io`、`/collab` 路径边界。静态只允许 GET、HEAD，规范化后查清单，SPA 回退仅限前端导航。胶囊响应采用 `no-store`，杜绝同源旧缓存跨代复用。 |
| 视图隔离 | 保留 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false` 和专用 Preload。桥接适用第 5.1 节全部检查，拒绝仅凭 URL 前缀或页面声称的身份放行。 |

策略信封上限为 64 KiB，清单为 2 MiB。沿用[解压限额](../electron/archive/secureZipExtractor.ts#L11)，ZIP 和单文件各限 32 MiB，展开合计不超过 128 MiB、3,000 个文件和 20 层路径。策略不得抬高宿主上限。

`userData/capsules/<environment>/<channel>/` 下分 `staging/`、`artifacts/<artifactId>/` 和 `trash/`。每份制品目录保存 `dist/` 与原始 `files.json`。同卷临时目录完成全量验证后关闭文件句柄，原子改名到未占用的目标路径，再提交数据库指针。同摘要已存在则复核复用，禁止就地覆盖。启动时清理半包，复核无记录目录或不存在的引用，绝不凭目录存在自动激活。

稳态保留当前健康、上一健康、待激活最多三个热更目录，随包种子单独只读。渠道软上限 150 MiB。运行视图、启动尝试、排空中的请求及安装任务持有引用，暂时超限时先推迟下载或清理。回收前串行复查所有指针和引用，先移至 `trash/` 再异步删除。Windows 遇 `EBUSY`、`EPERM`，若改名失败则原地标记 `gc_pending`，删除失败则保留回收目录。启动或空闲时退避重试，不阻塞新包安装。

### 5.4 健康检查与本地回退

| 关口 | 成功信号 | 失败与取消 |
| --- | --- | --- |
| H0 制品完整 | 安装完成、入口即时复核通过 | 安装前拒绝异常数据，已安装文件确定损坏立即隔离 |
| H1 本地加载 | 主框架入口与关键资源加载成功，时限 10 秒 | 监听 Doc 自身加载失败和渲染进程退出，排除主动取消与正常导航 |
| H2 应用就绪 | Router、Provider 初始化，正常应用壳提交到 DOM 后由当前尝试报告 `ready`，时限 20 秒，允许展示 | 禁止在 `root.render()` 后直接报告。根 ErrorBoundary 兜底不报就绪。登录、离线或无权限提供对应界面，不据此判坏包 |
| H3 稳定运行 | H2 后观察 15 秒无致命故障才晋升健康 | 观察期崩溃不晋升。系统睡眠、实际切到后台、SSO 与授权停留暂停计时，启动骨架遮挡不暂停 |

- **启动事务**　创建视图前写 `pendingBoot`，以 `attemptId + mountId + artifactId` 关联事件。H3 在一次同步事务内滚动健康指针、确认运行版本、清理本次临时失败和启动记录，保留期间新到的暂存目标。主动退出或销毁取消对应尝试。重启发现未完成记录，优先恢复允许的健康版本，单次异常退出不永久隔离。
- **故障归因**　入口或懒加载资源确定损坏立即隔离。可归因的启动超时、致命渲染错误或崩溃在 10 分钟内累计 2 次即隔离，在 `failedVersions` 中记录摘要、宿主版本、桥协议、策略序号、原因与时间窗。单次打开最多自动恢复 2 次。签名拒绝、断网、磁盘不足、OOM、401/403、API 500、Yjs 故障及 SSO 重定向分别诊断，避免误封。仍有可交互编辑器时，恢复重建也须经过握手。
- **回退顺序**　排除故障摘要，依次选允许的最近健康版本、上一健康版本、兼容且未撤销的签名种子。若均无效，只有 `remoteAllowed=true` 且用户明确选择时才打开浏览器，否则呈现 Orbit 原生恢复页，提供重试或升级。远端运行不写本地健康记录。
- **防循环**　同摘要同宿主被隔离后，轮询和单纯提高策略序号均不解除。新摘要独立判定。协议或宿主发生变化时仅对相关兼容故障允许一次复测，手工恢复仍须满足最新准入规则。

## 6. 本期改造清单与上线顺序

现有单渠道实现是改造起点。以下 Step 2–4 均属于 v0.2.10，验收用例是后续实施门槛。

### Step 2 · 建立 Orbit Server 中枢和平台权限

- [ ] 注册第 2 节模块、配置、实体和幂等迁移。接入三条公开 GET、三条管理路由、权限映射、事务发布服务与提交后广播。验证正式入口能将 `/api/capsules/v1/` 转发至 Orbit Server。
- [ ] 将发布脚本、测试和向量迁到 `server/scripts/capsule/`，让 CLI 通过受保护的管理接口提交。用隔离 PostgreSQL、制品存储和测试密钥验证首次发布、并发冲突、回滚、权限和多副本读取。
- [ ] 在 `server/` 执行 `bun run typecheck`、`bun run test`、`bun run build`，覆盖 `server/specs/schema-sql-integrity.spec.ts`，另执行迁入的 `node --test scripts/capsule/release.test.mjs`。

### Step 3 · 收窄 LecDoc 职责，改造桌面通用运行时

- [ ] LecDoc 完成参数化构建和桥接兼容，移除服务端胶囊模块、例外路由、存储配置与旧发布脚本。运行 `node --test services/lec-doc/scripts/capsule/build.test.mjs`，验证默认 Web 镜像与 `capsule-export` 的同源构建、无桥 Web 和新旧桥握手。代码改造与线上撤除顺序分开，按 Step 4 切流。
- [ ] Orbit 完成通用分发源、注册表、持久化端口、渠道密钥环、种子和入口校验。更新 `electron/main.ts`、`electron/preload.ts`、`src/shared/ipc.ts` 及 WS 事件处理。迁移 `test/lecDocCapsuleSource.test.ts`，补齐注册表、端口、桥接和虚拟渠道隔离测试。
- [ ] 同步调整 `scripts/prepare-lec-doc-seed.ts`、`scripts/verify-lec-doc-seed.ts` 和 `.github/workflows/release.yml`。生产源、渠道配置和校验逻辑与运行时共用。保留 `package.json` 中的 `bundle:doc:seed`、`bundle:doc:verify` 入口和 `electron-builder.yml` 资源映射。执行 `bun run typecheck`、`bun run test`、`bun run build`。

### Step 4 · 切换分发源并验收双平台

- [ ] 冻结旧发布入口，核对各环境是否有既有签名历史。若有，逐条验签并导入 PostgreSQL，保留序号、原始信封、载荷摘要、修订号和审计信息，复核历史制品可读。历史断档或同序冲突先核对，禁止重置客户端防回放下限。无历史时才从 `expectedSeq = 0` 首发。全程只有一个写入口。
- [ ] 先上线 Orbit 读取与管理能力，在预发完成 A→B→A 回滚演练，经正式源完成发布和回读验签。确认新策略、ZIP 和清单可用后切换桌面与 CI，再下线 LecDoc 旧端点、撤销旧凭据。仍固定使用旧源的客户端无法从新源获取更新，需随 Orbit 主程序升级迁移。
- [ ] 在 CI 固定同一份签名快照，执行 `bun run bundle:doc:seed` 和 `bun run bundle:doc:verify`。macOS 和 Windows 复用同一快照，解包复核 `resources/lec-doc-dist/` 与 `resources/lec-doc-seed.json` 对应内容。离线快照也须重新验签。打包态只接受签名种子，禁止开发地址、目录或环境覆写，缺失或损坏阻止打包。运行时种子损坏仍须遵守可验签的撤销和强制策略，仅允许其他合格签名制品或恢复页。未打包开发态保留 HMR 与 `bundle:doc`。
- [ ] 在两端安装后回归第 7 节。各仓执行 `git diff --check`，Orbit 另执行 `node scripts/check-nested-ternaries.mjs`。记录检查时间、序号、摘要、耗时、隔离与回退原因，不记录页面内容、URL、令牌或密钥。

## 7. 验收矩阵

| 场景 | 必须观察到的结果 |
| --- | --- |
| 迁移与并发 | 空库可建表，重复迁移不改既有渠道配置。两个副本以相同 `expectedSeq` 首发或更新时仅一个提交，另一个收到 409。失败无新记录或推送。RustFS 不支持条件写时结果相同。 |
| 权限与审计 | 未登录 401，无权限 403。非队长按角色或显式权限操作。仅队长、其他组织同名角色、只读令牌不能写。仅发布权无法伪装回滚。CLI 与管理接口的审计主体、部署及镜像信息可追溯，旧队长接口回归通过。 |
| 分发与制品 | 三条公开 GET 无需登录，多副本返回相同信封和原始字节。验证 ETag、304、非法路径、停用渠道、缺失对象和拒绝重定向。LecDoc 后端无胶囊路由或凭据。相同输入两次构建字节一致。 |
| 渠道隔离 | 用测试注册项和 `lec-doc` 同时运行，即使序号或 ZIP 摘要相同，密钥、清单、种子、目录、ETag、指针、隔离和回收也不串用。拒绝跨渠道签名、预发密钥进入生产及专属环未知密钥。 |
| 通知与离线 | 重复、乱序、伪造大序号只触发本渠道节流检查，未知渠道无任务。漏推由轮询恢复。无已验签缓存不能接受 304。首次断网可从签名种子打开本地应用壳。 |
| 版本与准入 | 种子和缓存取可信最高序号。拒绝重放及同序异载荷，同序同载荷幂等。回滚序号前进、修订号保留。宿主过旧提示升级。撤销或强制更新后即使下载失败也阻止不合格版本重启，保护现有编辑。 |
| 安装与磁盘 | 拒绝篡改、路径别名、超限解压和清单外文件。安装中撤销、解压中断、改名后事务前强退都不激活半包。入口或延迟资源损坏不返回坏字节。Windows 锁文件不阻塞新包，解锁后可回收。 |
| 编辑与身份 | 暂存不打断光标、路由和协作。未同步、输入法、表单、绘图、上传、超时或休眠时重新激活均否决销毁。旧请求排空后才能换包。拒绝子框架和迟到确认，账号切换无旧 Cookie 回写。 |
| 健康回退 | 首屏失败或观察期崩溃不晋升健康，达到阈值后隔离并有限回退。登录、离线及服务异常不误封。重复检查不反复启动同一坏包，无允许候选时进入恢复页。 |
