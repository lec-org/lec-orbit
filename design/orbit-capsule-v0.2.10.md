# Orbit Capsule（资源胶囊）架构设计 · v0.2.10

**阶段 0 · 主架构师评审稿**　Orbit 基线 `release/v0.2.10@1a42a76`，LecDoc 只读核对点 `05fa1e2`。本文记录两轮研讨定稿与实施建议。第 1 节描述现状，其余为拟实施设计。阶段 0 只升级桌面版本号并落盘本稿。

LecDoc 一次构建，同时交付 Web 前端和可独立发布的签名资源胶囊。Orbit 启动时优先打开本地可信版本，后台下载更新。用户编辑期间继续使用原版本，安全刷新或下次新建视图时才切换。新版本启动失败时，Orbit 只回退到当前策略允许的健康版本。

**评审重点**　建议 Phase 1 从 LecDoc 离线制品生成起步。签名前须确定校园 RustFS 条件写能力，生产启用前须通过编辑保护、签名种子与故障恢复验收。见[发布决策](#22-发布与回滚)、[验收矩阵](#7-v10-验收矩阵)和[实施拆解](#8-v10-渐进实施)。

## 1. 背景、源码基线与非目标

当前 Orbit 发版要另行构建 LecDoc，桌面内置前端受客户端发版节奏约束。第一轮样本有 440 个文件，原始大小 17,016,662 字节，ZIP 约 6.6 MiB。V1.0 采用整包下载，保留文件摘要供完整性验证和后续增量收益测算。样本数据不作为新构建的固定断言。

### 1.1 Orbit 接入点

下表行号均以 `1a42a76` 为准。按 `git rev-list --count 367bdeb..1a42a76` 计算，研讨基线至本次核对点有 53 个新增可达提交。该区间与分支同步批次的统计口径分开。

| 源码与行号 | 当前行为和相对 `367bdeb` 的变化 | 接入约束 |
| --- | --- | --- |
| [localDocHost.ts](../electron/doc/localDocHost.ts#L27) 27–37、76–99、153–168、232–299 | `LocalDocHostMode` 改用 [DocHostMode](../src/shared/business-enums.ts#L75) 的模板字面量类型，仍为 `dev / bundled / remote`。目录候选改为函数。`start()` 返回 `Promise<{ mode, origin }>`，会读开发变量，找不到目录时直接返回远端源，监听成功时为 `127.0.0.1:随机端口`，入口默认短等配置 800 ms。 | 复用模式枚举。生产选源改由胶囊管理器控制，保留开发入口和配置等待机制。 |
| [localDocHost.ts](../electron/doc/localDocHost.ts#L383) 370–391、437–455、462–553、591–663、670–725 | `invalidateSessionCookies()` 推进 Cookie 代次并等待已发出的写入。当前 HTTP 分流把 `distDir` 传给 `serveStaticFile`，入口注入配置，其他文件直接流式发送，`/assets/` 长缓存。WS 独立走 `handleUpgrade`。 | 仅替换静态文件读取和挂载选择。保留 POST 暂停与恢复、Cookie 代次、SSO 重定向及协作隧道。 |
| [windowManager.ts](../electron/windows/windowManager.ts#L120) 120–157、178–215、320–340、505–530 | 构造器在 `docAuthOptions?` 后新增 `healthStorageDir?: string`，供饮水、久坐提醒使用。主题解析改写，主窗口导航与崩溃路径新增快捷键录制清理。`resetDocSession()` 仍先失效 Cookie 并销毁旧视图。 | 保留尾参及现有清理顺序。资源健康检查独立于 `HealthReminderTimer`。主窗口崩溃不能直接记成 Doc 坏包。 |
| [windowManager.ts](../electron/windows/windowManager.ts#L591) 579–724、726–765、773–825、848–880 | `ensureDocView(targetUrl?)` 同步创建或复用单一视图。`deactivateDoc()` 隐藏视图并启动休眠计时，超时走 `destroyDocView(true)`，796 行跳过 `beforeunload`。`docReload()` 直接 `reloadIgnoringCache()`。核心语义未变。 | 将异步准入放在创建或重建之前，覆盖激活、导航、鉴权恢复、刷新和休眠。默认 15 分钟，配置范围 3～120 分钟，见 [ipc.ts 第 140 行](../src/shared/ipc.ts#L140)。 |
| [main.ts](../electron/main.ts#L529) 529–553、708–736、1093–1119、1271–1298、1317–1344、1395–1437 | Doc IPC 和桥接负载校验仍在，旧桥接处理器忽略事件来源。先建 `LocalDB` 和共享会话宿主，再建 `WindowManager`，新增末参 `userDataDir`、快捷键与快速打卡清理、提醒启动。账号变化改为比较登录状态和主体，仍调用 `onAuthSessionUpdated`。现有 CSP 挂在默认 Session。 | 按实际 `authService.getSharedSession()` 注入，不能假定一定是持久分区。胶囊调度在宿主和数据库关闭前停止，避免复用主程序更新器或提醒计时器。 |
| [localDb.ts](../electron/storage/localDb.ts#L119) 70–100、119–142、340–406 | 本轮改动为课程表、日历来源枚举。`engine` 支持 SQLite 或内存回退，数据库句柄私有，WAL 迁移仍到 `user_version = 5`，`withWriteTx` 可重入、同步提交。 | 当前预留迁移 6，落地时复查。新增窄读写接口，事务内不等待网络或文件 I/O。 |
| [zipExtractor.ts](../electron/miniapp/zipExtractor.ts#L396) 59–83、119、197–217、278、396–405、480–588 | 两提交间文件无变化。同步检查与解压、异步 `extractZipFileSafelyAsync` 都有小程序语义。异步路径先处理 `orbit.manifest.json`，支持 `expectedAppId`、进度、取消、提交钩子和旧目录备份。 | 抽出通用解压内核，保留小程序适配层及 [packageManager.ts 第 305 行](../electron/miniapp/packageManager.ts#L305) 调用约定。胶囊使用外置清单，禁止覆盖已发布目录。 |

[docPreload.ts 第 23–39 行](../electron/doc/docPreload.ts#L23) 已暴露页面上下文、编辑权申请和主题订阅。新增握手须保持旧调用可用。[docRoute.ts 第 208–247 行](../electron/doc/docRoute.ts#L208) 在首绘前注入主题与公开配置并移除 `COLLAB_URL`，继续让协作走本机 WS。现有 [release.yml 第 155–230 行](../.github/workflows/release.yml#L155) 单独检出并构建 LecDoc，[打包脚本第 137–214 行](../scripts/bundle-lec-doc.mjs#L137) 还支持邻仓构建、跳过和占位目录，生产迁移要覆盖两条路径。

以下按旧行号 → 新行号列出研讨稿中的接入点。`LocalDocHost.start` 227 → 232，`serveStaticFile` 586 → 591，`ensureDocView` 501 → 591，`deactivateDoc` 728 → 818，`docReload` 781 → 871，主进程 `pageContext` 633 → 709，`new LocalDocHost` 1165 → 1296，`new WindowManager` 1186 → 1317，`withWriteTx` 381 → 382。

### 1.2 LecDoc 约束

- `apps/lec-doc/vite.config.ts:27–55` 注入构建标记，`apps/lec-doc/src/lib/orbit-bridge.ts:25–49` 的 `isOrbit()` 同时识别运行时桥接。当前未发现仅靠 `IS_ORBIT_BUILD` 做业务裁剪的分支。沿用普通 Web 构建，用同一份产物验证两种宿主。
- `deploy/lec-doc/Dockerfile:20–40` 构建并复制原始 `dist`。`apps/lec-doc/index.html:24` 含 `<!--window-config-->`。`services/lec-doc/src/integrations/static/static.module.ts:20–61` 启动时保存模板，再原地改写入口。必须在改写前取包，拒绝已经注入线上 `window.CONFIG` 的产物。
- `apps/lec-doc/src/main.tsx:79–125` 有 Router、Provider 和根 ErrorBoundary。`features/editor/page-editor.tsx:430–473`（相对 `apps/lec-doc/src/`）已接入 `IndexeddbPersistence`、同步事件和隐藏时断连。目前未读取 Provider 提供的 `hasUnsyncedChanges`，须补入握手。`services/lec-doc/src/collaboration/collaboration.gateway.ts:55–57` 配置 10 秒防抖、最长 45 秒，协作确认不能充当数据库落盘回执。
- `services/lec-doc/src/main.ts:44、131–166` 已加全局 `api` 前缀、工作区检查和响应包装，`services/lec-doc/src/core/core.module.ts:55–73` 还注册域名和审计中间件。分发控制器使用 `lec/capsule/v1`，三个 GET 方法精确匹配公开路由，逐方法使用 `@SkipTransform()` 并发送原始字节，避免清单被包装后摘要改变。

### 1.3 非目标

V1.0 只接入 `lec-doc` 渠道。主程序、原生模块、Preload 和小程序继续走各自发布链路。暂不建设统一发布后台、灰度、二进制差分、双编辑视图或完整离线编辑。进程重启后端口可能变化，不承诺恢复未同步的 Yjs 草稿。若要求切换前确认 PostgreSQL 已持久化，需另行设计服务端确认协议。

## 2. 总体架构与发布拓扑

### 2.1 职责分配

```mermaid
flowchart LR
    subgraph Doc["LecDoc"]
        API["同源只读分发"] --> Objects["RustFS 制品与策略"]
        API -. "条件写不可用时读策略" .-> PG["PostgreSQL 发布记录"]
        Business["业务 API、SSO 与协作"]
    end
    subgraph Orbit["Orbit 主进程"]
        Source["LecDocCapsuleSource"] -->|HTTPS| API
        Manager["CapsuleManager"] --> Source
        Manager --> Verify["验签与安全安装"]
        Verify --> Store["SQLite 与不可变目录"]
        Manager --> Store
        Manager --> Health["CapsuleHealth"]
        Health --> Store
        WM["WindowManager"] --> Manager
        WM --> View["单一 Doc View"]
        View --> Host["LocalDocHost 固定挂载"]
        Host --> Store
        Host -->|HTTP 与 WS| Business
        View -->|受限桥接| WM
    end
```

| Orbit 拟增文件 | 职责 |
| --- | --- |
| `electron/archive/secureZipExtractor.ts` | 限额、路径和文件类型检查、流式解压、取消及临时目录清理 |
| `electron/capsules/capsuleTypes.ts` | 线协议、种子、挂载、启动尝试与持久化类型 |
| `electron/capsules/capsuleManager.ts` | 合并检查与下载、串行提交、分配和释放挂载 |
| `electron/capsules/capsulePolicy.ts` | 防回放、兼容性、撤销、强制准入和回退选择，保持为纯判定 |
| `electron/capsules/capsuleVerifier.ts` | 公钥验签、哈希、入口复核和按需验证读取 |
| `electron/capsules/capsuleInstaller.ts` | 下载、清单比对、同卷原子安装，报告进度 |
| `electron/capsules/capsuleStore.ts` | 通过 LocalDB 管理策略、制品、引用及延迟回收 |
| `electron/capsules/capsuleHealth.ts` | 启动观察、归因、隔离、有限重试和回滚 |
| `electron/capsules/sources/lecDocCapsuleSource.ts` | 固定环境与域名、请求路径、ETag 和超时，不接受策略下发的 URL |

### 2.2 发布与回滚

```mermaid
flowchart TD
    V["同一次 Vite 构建的原始 dist"] --> Web["Web 镜像"]
    V --> Zip["ZIP 与 files.json"]
    Zip --> R["RustFS 不可变制品"]
    Web --> Deploy["Devtron / K3s 完成滚动部署"]
    R --> Read["从正式分发路径回读并核验摘要"]
    Old["回滚选取历史 artifactId，保留 revision"] --> Read
    Read --> Gate["核对部署身份、API 契约与目标可用性"]
    Deploy --> Gate
    Gate --> Sign["受保护发布环境分配新 policySeq 并签名"]
    Key["独立 Ed25519 私钥"] --> Sign
    Sign --> Commit{"策略唯一提交点"}
    Commit -->|条件写已验证| CAS["RustFS 条件更新 policy.json"]
    Commit -->|否则| DB["PG 事务追加发布记录"]
    CAS --> Serve["所有 LecDoc 副本读取同一已提交策略"]
    DB --> Serve
    Serve --> Client["Orbit 客户端及安装包构建任务"]
```

同一个环境、渠道只使用一个权威策略源。对象前缀为 `capsules/<environment>/<channel>/`，下设 `artifacts/<artifactId>.zip`、`artifacts/<artifactId>.files.json`。由服务端生成对象键。线上域名 `https://doc.lecspace.top` 只提供下列读取操作，无须用户 Cookie，不向客户端暴露桶凭据、目录列表或发布能力。

| 端点 | 响应约束 |
| --- | --- |
| `GET /api/lec/capsule/v1/policy.json` | 已提交签名信封，`Cache-Control: no-cache, must-revalidate` 和 ETag。304 仅复用对应的已验证缓存。 |
| `GET /api/lec/capsule/v1/artifacts/:artifactId.zip` | 原始 ZIP，按摘要寻址，`public, max-age=31536000, immutable` |
| `GET /api/lec/capsule/v1/artifacts/:artifactId.files.json` | 原始清单字节，与 ZIP 同缓存策略。缺失对象返回 404，禁止回落到 SPA HTML。 |

1. **首次启用**先让所有接流量副本支持三个端点。上传只写一次的 ZIP 和清单，从公开路径回读并核对字节。后续发布要等目标镜像完成 rollout，核对 Deployment、镜像摘要和 API 支持范围，单次健康请求不足以证明全量部署。
2. **日常发布**按环境和渠道互斥，验证现行策略与预期前序，分配 `policySeq + 1`。制品首次正式发布的序号即 `revision`，相同摘要始终复用原清单、兼容元数据和 revision。仅受保护的发布脚本持有私钥，运行副本只读。成功后归档签名策略及操作者、镜像身份，保留制品与审计备份。归档缺失先从当前已提交策略补齐，再允许下一次发布。
3. **紧急回滚**回读历史制品，确认当前后端仍兼容，重新签发 `action: 'rollback'`，按需同时撤销坏包。例，A 首发 100，B 首发 101，回滚 A 用 102，A 的 revision 仍为 100。回滚后端镜像不会自动回滚策略，历史制品不随副本更换而删除。
4. **并发提交**先在同版本 RustFS 隔离前缀实测首次 `If-None-Match: *`、更新 `PutObject + If-Match: ETag`、旧 ETag 失败和并发写入后跨副本一致读取。只允许一个胜者。冲突即中止，重新判断发布意图，禁止重试覆盖或公开失败的签名候选。当前策略对象保护删除，历史保存在 `policies/<policySeq>.json`，不另维护序号文件。
5. **PG 备选**若条件写不支持或不能确认，改用 LecDoc PostgreSQL 的 `lec_capsule_releases`。按渠道事务加锁，重读前序、验证期望值后追加，读最大已提交序号，直接返回原信封。RustFS 仍保存制品，不双写当前策略。附件驱动默认 `local`，现有 S3 上传使用 `Upload`，两者均不足以证明生产条件写能力，单独配置胶囊只读凭据。

```sql
-- PostgreSQL 备选草案。首次发布时也须按环境和渠道串行化。
CREATE TABLE lec_capsule_releases (
  environment text NOT NULL, channel text NOT NULL,
  policy_seq bigint NOT NULL CHECK (policy_seq > 0),
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND policy_seq),
  artifact_id char(64) NOT NULL, signed_policy text NOT NULL,
  action text NOT NULL CHECK (action IN ('publish', 'rollback')),
  git_sha text NOT NULL, published_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (environment, channel, policy_seq)
);
CREATE INDEX lec_capsule_releases_artifact
  ON lec_capsule_releases (environment, channel, artifact_id, policy_seq);
```

## 3. 数据契约与四状态模型

### 3.1 线协议与种子

以下为 V1.0 拟实现契约。协议前缀、清单序列化细节在 Phase 1 和 Phase 3 分别通过固定样本确认，跨仓共用同一组字节和预期摘要。

```ts
interface SignedCapsulePolicy {
  keyId: string
  algorithm: 'Ed25519'
  payload: string       // Base64URL 编码的原始签名字节，包含协议域前缀
  signature: string     // Base64URL 编码的签名
}

interface CapsulePolicy {
  schemaVersion: 1
  environment: 'production' | 'staging'
  channel: string       // 首期只接受 lec-doc
  policySeq: number
  issuedAt: string      // UTC 时间，仅用于审计
  action: 'publish' | 'rollback'
  mode: 'background' | 'force'
  target: CapsuleArtifact
  revokedArtifactIds: string[]
  minAllowedRevision?: number
  remoteAllowed: boolean
}

interface CapsuleArtifact {
  revision: number      // 首次正式发布的 policySeq
  artifactId: string    // 完整 ZIP 的 SHA256
  gitSha: string
  zipBytes: number
  filesSha256: string   // 原始 files.json 的 SHA256
  fileCount: number
  uncompressedBytes: number
  minOrbitVersion: string
  maxOrbitVersion?: string
  bridgeProtocol: number
  apiContract: number
}

interface CapsuleFileManifest {
  schemaVersion: 1
  channel: string
  files: Array<{ path: string, size: number, sha256: string }>
}

type LecDocSeed =
  | {
      schemaVersion: 1
      kind: 'signed'
      policy: SignedCapsulePolicy
      filesManifest: CapsuleFileManifest
    }
  | {
      schemaVersion: 1
      kind: 'development'
      channel: 'lec-doc'
      builtAt: string
      gitSha?: string
    }
```

- **字节约定**　建议签名输入为 UTF-8 编码的 `Orbit Capsule/v1`、一个零字节及原始策略 JSON 字节。先验原字节再去前缀解析，禁止重排字段后验签。所有 SHA256 统一为 64 位小写十六进制。序号和计数须为安全整数，序号为正，`revision ≤ policySeq`。
- **确定性制品**　ZIP 根为原始 `dist` 内容，清单在包外。相对路径用正斜线和 NFC，按路径 UTF-8 字节升序，字段依上方声明顺序，紧凑 JSON、UTF-8、无 BOM 和尾换行。固定 ZIP 时间、权限、条目顺序与压缩参数。种子内的 `filesManifest` 按同一规则恢复原字节复核，清单不含尚未分配的 revision。
- **兼容性**　宿主版本按 SemVer 闭区间判定，缺上界表示不限。宿主须支持目标 `bridgeProtocol`，LecDoc 发布端确认在役后端支持 `apiContract`，Orbit 按已知可支持的契约集合校验。后端滚动升级须覆盖仍放行的历史资源，破坏性升级前先收紧策略并评估离线旧端。

### 3.2 四种状态各自回答一个问题

| 状态 | 字段 | 写入时机 |
| --- | --- | --- |
| 线上允许安装什么 | `acceptedPolicy.target` | 验签、防回放、结构与策略一致性检查通过即持久化，下载失败仍保留撤销和准入约束 |
| 哪份制品已经就绪 | `stagedArtifactId` | 完整校验、目录提交、复查当前策略后写入。过时或已撤销即清除。 |
| 视图实际运行什么 | `activeArtifactId` | 绑定当前挂载后写入并清除已消费的暂存指针，销毁后清空。重启时不把残留值当成运行中的视图。 |
| 哪份制品经过验证 | `lastKnownGoodId`、`previousGoodId` | 仅 H3 成功后滚动更新，重复启动同摘要不挤掉上一健康版本 |

例如 A 正在编辑，B 下载完成时，目标与待激活均为 B，运行与健康均为 A。切换后运行变为 B，健康仍为 A。B 观察期崩溃时可恢复 A，客户端不会因此自行改写线上目标。

### 3.3 本地 SQLite 草案

按环境和渠道隔离应用代码，账号数据继续使用现有业务作用域。草案在 `LocalDB.initSchema()` 的下一次迁移中创建，保留已有 1～5 迁移。每次写入校验指针指向同一环境、渠道的可用记录。签名种子可登记为只读制品，目录由受信根和摘要推导。

```sql
CREATE TABLE capsule_channels (
  environment TEXT NOT NULL, channel TEXT NOT NULL,
  highest_policy_seq INTEGER NOT NULL DEFAULT 0,
  accepted_policy TEXT, payload_sha256 TEXT, etag TEXT,
  staged_artifact_id TEXT, active_artifact_id TEXT,
  last_known_good_id TEXT, previous_good_id TEXT,
  pending_boot TEXT,  -- 含 attemptId、mountId、artifactId、启动时间和阶段
  last_successful_check_at INTEGER, last_policy_changed_at INTEGER,
  last_check_error TEXT,
  PRIMARY KEY (environment, channel)
);

CREATE TABLE capsule_artifacts (
  environment TEXT NOT NULL, channel TEXT NOT NULL,
  artifact_id TEXT NOT NULL, revision INTEGER NOT NULL,
  signed_policy TEXT NOT NULL, files_sha256 TEXT NOT NULL,
  installed_at INTEGER NOT NULL, healthy_at INTEGER,
  failed_versions TEXT,  -- 按宿主版本、桥协议记录失败原因、次数、时间窗和隔离状态
  gc_pending INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (environment, channel, artifact_id),
  UNIQUE (environment, channel, revision)
);
```

`accepted_policy` 保存完整签名信封，制品行另存绑定该制品的历史信封，支持离线回退复核。每次启动重新验证签名和清单。历史信封用来证明内容，当前策略决定是否允许使用。运行引用计数只在进程内维护。数据库不可用或防回放记录异常时停止自动推进，不能把内存回退当成持久化成功，无法确定准入时进入恢复页。

### 3.4 策略优先级

1. 按环境、渠道验证签名种子和持久化策略。以 `max(seedPolicySeq, persistedPolicySeq)` 为下限，取可信的最高序号策略。种子下限取自签名策略，禁止用资源 revision 替代。低序号拒绝，同序号同载荷摘要幂等，同序号异摘要拒绝并告警。更高序号仅显式 `rollback` 可降低目标 revision。目标自身不得落入撤销列表或低于下限。
2. 按最新可信策略，对所有候选统一检查 `revokedArtifactIds`、`minAllowedRevision`、兼容性、完整性和隔离记录。新策略不再允许的下载或暂存立即失效。目标不兼容仍须执行该策略的撤销限制。宿主过旧引导 `OrbitUpdater`，过新或协议不支持则保留允许的兼容版本或显示恢复页，停止重复下载。
3. 优先复用已在本地且允许的目标。新版 Orbit 带来的更新种子优先于旧缓存，更新的已知策略也可要求保留较新健康包或退回旧制品。`background` 目标未就绪时先用允许的本地健康版本或种子，首次离线安装可直接启动签名种子。
4. `force` 独立于下载状态持久生效。下一次新建或安全切换须满足强制目标，未就绪时显示进度、重试和获准的浏览器入口。现有编辑会话提示先同步，禁止强杀。目标故障时若当前策略仍强制该目标，则进入恢复流程。只有新的可信策略放行其他版本，才能恢复本地启动。撤销和版本下限对种子、健康包、重试一律有效。
5. V1.0 不设硬性 `expiresAt`。`issuedAt` 不参与准入。请求失败保留已验证决策，分别记录成功检查时间、策略改变时间和最后错误。签名和序号可以拒绝已知旧策略，无法发现持续返回的合法旧策略背后是否已有新撤销。

## 4. 调度、零白屏切换与编辑保护

### 4.1 状态机

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Checking
    Checking --> Idle: 无变化或暂时离线
    Checking --> Rejected: 签名或序号异常
    Checking --> Incompatible: 宿主或协议不兼容
    Incompatible --> Idle: 保留允许版本或引导升级
    Checking --> Downloading: 需要新制品
    Checking --> Staged: 已有可用目标
    Downloading --> Verifying
    Downloading --> Idle: 网络失败或取消
    Verifying --> Extracting: 摘要正确
    Verifying --> Rejected: 摘要错误
    Extracting --> Rejected: 路径或清单异常
    Rejected --> Idle
    Extracting --> Staged: 完整安装且目标仍有效
    Staged --> Staged: 编辑未确认
    Staged --> Booting: 首开或安全重建
    Booting --> Observing: H2 有效就绪
    Observing --> Healthy: H3 观察通过
    Healthy --> Idle
    Booting --> Booting: 受限重试
    Booting --> Quarantined: 确定损坏或达到阈值
    Observing --> Quarantined: 确定故障或达到阈值
    Quarantined --> Rollback
    Rollback --> Booting: 仍允许的健康包或种子
    Rollback --> Recovery: 缺少合格候选
    Recovery --> Checking: 用户重试
```

图示单次更新流程，准入约束和策略检查独立运行。建议启动后 3～5 秒异步检查，首次打开异步检查，后台每 30 分钟加 ±20% 抖动，唤醒等待 5 秒，网络恢复防抖，切回文档节流 5～10 分钟。手动检查跳过时间节流。同渠道检查合并，同摘要下载共用任务。下载中、待激活时仍可收到撤销，新策略取消过时任务。安装提交、激活、回退和 GC 按渠道串行，提交前复查序号及摘要，旧任务不得覆盖新决策。

### 4.2 固定挂载与呈现

```ts
interface ActiveDocMount {
  mountId: string
  artifactId: string
  rootDir: string
  activeRequests: number
  draining: boolean
}
```

1. `LocalDocHost` 在进程内只启动一次。每个 Doc View 固定一个不可变挂载。静态请求在首次异步等待前捕获挂载并加引用，响应结束、异常或中止时只释放一次。后台安装不能修改正在服务的根目录。动态导入 Mermaid、Excalidraw 时仍命中旧制品。
2. 切换标签、SPA 路由、hash 变化、隐藏浮层或下载结束都不触发重建。工作区显示「云文档已更新，刷新后生效」与「立即刷新」。提示条占用宿主布局空间，同步缩小原生视图 bounds，避免被遮盖。
3. 首开、休眠后重建、用户安全刷新时复核目标和入口。已有视图先完成握手，再保存规范 URL，显示宿主骨架，隐藏并关闭旧视图。旧挂载进入 `draining`，拒绝新静态请求，等待旧视图销毁并排空已有请求，再绑定新挂载。释放超时保留引用并进入可重试恢复态，禁止把旧请求改投新目录。
4. 保持同一端口、同一共享 Session、同一 Origin，不清理 IndexedDB。启动前写 `pendingBoot`，注入新的 `attemptId` 并按规范 URL 恢复本地路由。新视图在 H2 前隐藏，H2 后满足激活、尺寸与浮层条件才显示。失败留在宿主骨架或恢复页，SSO 交互须单独可见。原生工作区持续提供反馈，避免白屏。
5. `activateDoc` 仍可同步返回 `DocViewState` 的准备状态，通过现有 `stateChanged` 推送进展。所有异步回调校验当前视图代次。切走、重新激活、账号重置或关闭窗口时作废过时操作。登出优先执行原有销毁与 Cookie 排空，不能让旧身份因等待编辑响应而继续访问新会话。

### 4.3 orbitDocBridge 安全握手

拟在现有桥接上增加以下最小接口。LecDoc 对旧 Preload 进行能力检测，普通浏览器不依赖桥接。

```ts
interface OrbitDocBridgeV1 {
  readonly protocolVersion: 1
  reportReady(payload: { attemptId: string }): void
  reportEditorState(state: {
    dirty: boolean, pendingChanges: number, pendingUploads: number,
    composing: boolean, pendingForm: boolean, drawing: boolean
  }): void
  onPrepareForReload(handler: (requestId: string) => void): () => void
  confirmReload(reply: { requestId: string, safe: boolean, reason?: string }): void
}
```

- **准备**　主动刷新、普通重载和定时休眠共用 `prepareForReload`。主进程生成一次性 `requestId`，绑定视图、挂载及触发原因。`reportEditorState` 仅用于提示，不能代替本次确认。
- **判定**　LecDoc 汇总所有编辑器、标题防抖、表单、上传、输入法组合、绘图弹窗。协作编辑器确认已同步、无待确认操作且 `provider.hasUnsyncedChanges === false`。对断连且无法确认的变更保守延后。纯只读且无待处理操作的页面无需等待不存在的 Provider。
- **提交**　短暂冻结输入后复查，回传当次 `safe`。主进程再次核对挂载、策略、请求和视图状态，休眠还须确认仍未激活。否决、无响应、旧桥、超时或状态变化均取消销毁，解除冻结并稍后重试。页面端设自动解冻期限，主进程丢弃过期确认。旧视图迟到的 `ready` 和确认不能作用于新视图。
- **身份**　新旧 Doc IPC 统一校验 `event.sender` 为当前 Doc WebContents、`senderFrame` 为活跃主框架、解析后的 `URL.origin` 精确等于允许源，并绑定主进程记录的挂载代次和本次启动。SSO、子框架和远端恢复页不得报告本地胶囊健康。宿主操作 IPC 仅接受主窗口。禁止把令牌、签名能力、文件路径或通用 IPC 暴露给页面。

## 5. 信任链、Health Gate 与磁盘生命周期

### 5.1 V1.0 安全底线

| 关口 | 必须满足的条件 |
| --- | --- |
| 来源与签名 | 固定 HTTPS 主机和路径，禁止跨源重定向和任意 URL。预置当前、下一把 Ed25519 公钥，按 `keyId` 选取，拒绝未知密钥、算法或环境。先随宿主分发新公钥，再切签名，确认旧端覆盖后退役旧钥。私钥不进镜像、桌面包或日志。 |
| 安装前 | 限制响应实际字节。校验策略信封、协议域和业务结构。先核对 `filesSha256` 再解析清单，核对渠道、路径、文件数、总大小。ZIP 流式写入临时文件，核对 `zipBytes` 和 `artifactId`，中断不提交。 |
| 解压与发布 | 检查中央目录和本地头一致性。拒绝绝对路径、穿越、空段、NUL、盘符、Windows 设备名及路径别名、大小写或 Unicode 折叠冲突、链接、特殊文件、加密和不支持的压缩。限制声明值和实际输出。逐文件比对大小、摘要与完整集合，额外文件也拒绝。 |
| 挂载与读取 | 每次挂载复核签名、清单、非空入口、占位符和本地 JS、CSS、modulepreload，拒绝未授权远端入口。仅在验证后的 HTML 上注入主题、白名单配置和启动参数。动态 chunk、Worker、WASM、字体等首次读取须校验并返回**同一份 Buffer**。按挂载代次限量缓存，淘汰后重读重验。禁止只缓存校验标记再按路径开流。 |
| 本机 HTTP / WS | 仅监听 IPv4 回环，精确检查 Host 和端口。在读取 Cookie 前校验 Origin、请求上下文和方法，拒绝跨站敏感请求，保留明确的 SSO 回调。代理限定 `/api`、`/socket.io`、`/collab` 路径边界。静态只允许 GET、HEAD，规范化后查清单，SPA 回退仅限前端导航。胶囊响应采用 `no-store`，杜绝同源旧缓存跨代复用。 |
| 视图隔离 | 保留 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false` 和专用 Preload。桥接适用第 4.3 节全部检查，拒绝仅凭 URL 前缀或页面声称的身份放行。 |

建议初始上限为策略 64 KiB、清单 2 MiB、ZIP 32 MiB、单文件 32 MiB、展开合计 128 MiB、3,000 个文件、20 层路径。以真实构建样本复核后再调整，策略不得抬高宿主上限。

### 5.2 签名种子与首次上线

1. 先部署分发能力，生产发布首份包含握手代码的签名制品并回读验证。旧 Orbit 沿用已有内置资源。首份签名制品未就绪时不发布启用胶囊的新版 Orbit。
2. 生产 CI 和本地 `pack:dir`、`package:mac`、`package:win` 均执行拟增的 `bundle:doc:seed` 与 `bundle:doc:verify`。同一次发布固定策略快照和制品摘要，两个平台共用。可复用已固定且重新验签的离线制品。`electron-builder.yml` 同时复制 `resources/lec-doc-dist/` 和 `resources/lec-doc-seed.json`。
3. `app.isPackaged` 为真时只信任 `kind: 'signed'`。禁用 `ORBIT_DOC_DEV_URL`、`ORBIT_DOC_DIST_DIR`、相邻仓库、任意路径或环境覆写，打包前禁止跳过校验或容许缺失。运行中缺损只尝试其他合格签名制品或恢复页，不静默回退未经验证的目录或线上页面。
4. 未打包开发态保留 Vite HMR、`bundle:doc` 与 `kind: 'development'`。开发数据与正式策略序号、目录、失败记录隔离。

### 5.3 Health Gate 与自动回滚

| 关口 | 成功信号 | 失败与取消 |
| --- | --- | --- |
| H0 制品完整 | 安装完成、入口即时复核通过 | 安装前拒绝异常数据，已安装文件确定损坏立即隔离 |
| H1 本地加载 | 主框架入口与关键资源加载成功，建议时限 10 秒 | 监听 Doc 自身加载失败和渲染进程退出，排除主动取消与正常导航 |
| H2 应用就绪 | Router、Provider 初始化，正常应用壳首绘后由当前尝试报告 `ready`，建议时限 20 秒，允许展示 | 禁止在 `root.render()` 后直接报告。根 ErrorBoundary 兜底不报就绪。登录、离线或无权限提供对应界面，不据此判坏包 |
| H3 稳定运行 | H2 后观察 15 秒无致命故障才晋升健康 | 观察期崩溃不晋升。系统睡眠、实际切到后台、SSO 与授权停留暂停计时，启动骨架遮挡不暂停 |

- **启动事务**　创建视图前写 `pendingBoot`，以 `attemptId + mountId + artifactId` 关联事件。H3 在一次同步事务内滚动健康指针、确认运行版本、清理待激活及本次临时失败和启动记录。主动退出或销毁取消对应尝试。重启发现未完成记录，优先恢复允许的健康版本，单次异常退出不永久隔离。
- **故障归因**　入口或懒加载资源确定损坏立即隔离。可归因的启动超时、致命渲染错误或崩溃在 10 分钟内累计 2 次进入 `failedVersions`，记录摘要、宿主版本、桥协议、策略序号、原因与时间窗。单次打开最多自动恢复 2 次。签名拒绝、断网、磁盘不足、OOM、401/403、API 500、Yjs 故障及 SSO 重定向分别诊断，避免误封。仍有可交互编辑器时，恢复重建也须经过握手。
- **回退顺序**　排除故障摘要，依次选允许的最近健康版本、上一健康版本、兼容且未撤销的签名种子。若均无效，只有 `remoteAllowed=true` 且用户明确选择时才进入独立远端模式或打开浏览器，否则呈现 Orbit 原生恢复页，提供重试或升级。远端运行不写本地健康记录。
- **防循环**　同摘要同宿主被隔离后，轮询和单纯提高策略序号均不解除。新摘要独立判定。协议或宿主发生变化时仅对相关兼容故障允许一次复测，手工恢复仍须满足最新准入规则。

### 5.4 原子安装与 Windows 延迟 GC

`userData/capsules/<environment>/<channel>/` 下分 `staging/`、`artifacts/<artifactId>/` 和 `trash/`。每份制品目录保存 `dist/` 与原始 `files.json`。同卷临时目录完成全量验证后关闭文件句柄，原子改名到未占用的目标路径，再提交数据库指针。同摘要已存在则复核复用，禁止就地覆盖。启动时清理半包，复核无记录目录或不存在的引用，绝不凭目录存在自动激活。

稳态保留当前健康、上一健康、待激活最多三个热更目录，按样本约 50 MiB，随包种子单独只读。建议渠道软上限 150 MiB。运行视图、启动尝试、排空中的请求及安装任务持有引用，暂时超限时先推迟下载或清理。回收前串行复查所有指针和引用，先移至 `trash/` 再异步删除。Windows 遇 `EBUSY`、`EPERM`，若改名失败则原地标记 `gc_pending`，删除失败则保留回收目录。启动或空闲时退避重试，不阻塞新包安装。

## 6. 分期路线图与风险边界

| 版本 | 交付与退出条件 |
| --- | --- |
| V1.0 | LecDoc 自主发布、共享不可变制品与签名策略，Orbit 通用底座、签名种子、整包更新、安全切换与休眠、自动回退和延迟 GC。完成第 7 节全部验收。 |
| V1.1 | 通过 `webRequest` 对 HTTP / WS 注入凭据并绑定请求身份，统一 Cookie 权威源、取消镜像。Doc 独立 nonce CSP 先用报告模式覆盖主题、编辑器、Mermaid、Excalidraw、Draw.io、Worker、附件和 SSO。接入 Orbit Server `RealtimeHub` 的 `capsule.updated`，仅触发重新拉取。 |
| V2 | 多应用接入后建设 Orbit Server 统一 Capsule Registry，支持 LecDrive 等渠道、设备灰度、集中健康监控和自动止损。多版本平均压缩下载节省达到 60% 才引入 CAS 文件级增量，同卷硬链接组装，不支持时复制，保留整包回退。 |

V1.0 记录序号、摘要、结果、检查时间、下载字节与耗时、激活耗时、隔离和回滚原因，避免采集页面内容、URL 或凭据。构建侧按相邻版本统计相同摘要文件数、复用字节、变更文件压缩体积，按 `1 − 预计增量下载字节 / 整包 ZIP 字节` 估算收益。

**需评审确认的边界**　Host 和 Origin 无法证明请求一定来自指定视图。若首版必须抵御不受信任的本机进程调用代理，需将请求身份绑定提前。另需接受策略冻结风险及跨进程未同步草稿恢复限制。RustFS 实测结果决定唯一策略存储，阶段 0 未访问生产环境。

## 7. V1.0 验收矩阵

以下是实施后的验收目标。阶段列指首次可验证关键行为的阶段，Phase 7 统一回归全表。

| 编号 | 场景 | 必须观察到的结果 | 阶段 |
| --- | --- | --- | --- |
| 01 | 首装且断网 | 签名种子可打开本地应用壳并呈现离线提示，不等待网络检查 | 7 |
| 02 | Orbit 升级，残留较旧热更包 | 签名种子策略更新且允许时选种子，旧缓存不覆盖下限 | 4 |
| 03 | 本地健康热更包比种子新 | 已知策略仍允许时继续使用较新热更包 | 4 |
| 04 | 服务端从 revision 10 回滚到 9 | 更高序号的签名回滚生效，9 的原摘要和 revision 不变 | 3、4 |
| 05 | 回滚后重放旧策略 | 拒绝低序号及同序号不同载荷，同序号同载荷幂等 | 4 |
| 06 | 编辑中下载完成 | 光标、页面、协作连接保持，只有更新提示 | 6 |
| 07 | 暂存完成后首次打开 Excalidraw | 旧挂载读取并校验旧 chunk，切换后仅使用新挂载 | 6 |
| 08 | 切走标签且有未同步编辑 | 休眠和刷新都被否决，输入法、表单、上传及绘图同样受保护 | 2、6 |
| 09 | 解压或目录改名后、事务前强退 | 重启不运行半包，清理残留或复核复用，健康版本可启动 | 5 |
| 10 | ZIP、策略或清单被篡改 | 在相应验证关口拒绝，不提升策略或制品到未经验证的状态 | 4、5 |
| 11 | 安装后修改入口 JS 或懒加载资源 | 挂载前或首次读取拒绝，绝不返回被改字节，转入恢复 | 6 |
| 12 | 新版 React 启动失败或观察期崩溃 | 不晋升健康，按阈值隔离并回退到允许版本 | 7 |
| 13 | 新版无法完成 SSO | 呈现鉴权恢复，可继续交互，不误记为制品损坏 | 7 |
| 14 | 强制更新且下载失败 | 旧编辑会话受保护，新开阻塞，撤销版本不可重启 | 5、7 |
| 15 | 目标要求更高 Orbit 版本 | 停止无效下载，保留允许版本或引导升级宿主 | 4 |
| 16 | Windows 锁住旧文件 | 新包仍能提交，解锁后启动或空闲 GC 清理成功 | 5 |
| 17 | 下载中收到撤销或新策略 | 旧任务取消或提交被拒绝，不覆盖新暂存状态 | 5 |
| 18 | K3s 新旧副本混合或并发发布 | 任一副本可读取同一策略对应制品，旧流水线不能覆盖新目标 | 3 |
| 19 | 切换账号时代理请求尚未结束 | 旧视图失效，等待已发出的 Cookie 写入，迟到响应不污染新账号 | 6 |
| 20 | 多次检查命中同一坏版本 | 相同摘要不反复下载、启动和崩溃，超限显示恢复页 | 7 |

## 8. V1.0 渐进实施

以下是后续拟改文件清单，均相对各阶段所属仓库根目录。命令在对应仓库根执行，新增脚本和测试随所在阶段交付。每阶段单独汇报改动、测试结果、失败样本和待决项。Phase 1～6 保持现有生产 Orbit 启动路径，Phase 7 统一启用。当前阶段不执行下列实施操作。

### Phase 1 · 从原始 dist 生成可复验制品

**仓库与前置**　`lec-doc`，阶段 0 评审通过即可。推荐先做这一阶段，直接验证普通 Web 构建能否承担两端交付，后续签名、安装和桥接都可使用真实输入。

- 新增 `services/lec-doc/scripts/capsule/build.mjs`、`services/lec-doc/scripts/capsule/build.test.mjs`。
- 修改 `deploy/lec-doc/Dockerfile`，复用已有 `build` 阶段和服务端依赖 `jszip`，增加可导出的 `capsule-export` 阶段，保留最终 Web 运行镜像为默认目标。
- 交付 ZIP、清单和构建摘要，输出到 `dist` 之外，不触碰运行时 HTML、生产凭据、上传或策略。固定输入打包两次字节一致，拒绝被注入配置的入口、路径冲突、缺失入口依赖。比较同一构建的 Web 目录与解包目录文件集合和摘要。
- **门槛**　`node --test services/lec-doc/scripts/capsule/build.test.mjs`、`pnpm build`、`docker build --target capsule-export --output type=local,dest=/tmp/lec-capsule -f deploy/lec-doc/Dockerfile .` 和 `docker build -f deploy/lec-doc/Dockerfile -t lec-doc:capsule-local .` 均成功。汇报文件数量、压缩前后字节数与两份 SHA256。

### Phase 2 · 让同一份前端安全响应宿主

**仓库与前置**　`lec-doc`，依赖 Phase 1 的普通 Web 构建样本。以模拟桥接验证，不依赖新版 Orbit 或线上策略。

- 新增 `apps/lec-doc/src/lib/orbit-lifecycle.ts`、`apps/lec-doc/src/lib/orbit-lifecycle.test.ts`、`apps/lec-doc/src/components/shell/OrbitBootReporter.tsx`、`apps/lec-doc/src/components/shell/OrbitBootReporter.test.tsx`。
- 修改 `apps/lec-doc/src/lib/orbit-bridge.ts`、`apps/lec-doc/src/main.tsx`、`apps/lec-doc/src/App.tsx`、`apps/lec-doc/src/components/shell/WorkspaceShell.tsx`、`apps/lec-doc/src/pages/auth/login.tsx`。
- 修改 `apps/lec-doc/src/features/editor/page-editor.tsx`、`apps/lec-doc/src/features/editor/title-editor.tsx`、`apps/lec-doc/src/features/attachments/services/attachment-service.ts`、`apps/lec-doc/src/features/editor/components/excalidraw/excalidraw-menu.tsx`、`apps/lec-doc/src/features/editor/components/excalidraw/excalidraw-view.tsx`、`apps/lec-doc/src/features/editor/components/drawio/drawio-menu.tsx`、`apps/lec-doc/src/features/editor/components/drawio/drawio-view.tsx`。
- 交付应用壳探针、表单和编辑状态汇总、冻结复查与超时解冻。覆盖无桥、旧桥、首屏异常、协作未确认、输入法、标题、上传、绘图和迟到请求。普通 Web 和旧 Orbit 均保持可用。
- **门槛**　`pnpm --dir deploy/lec-doc --filter client test`、`pnpm --dir deploy/lec-doc --filter client build`，并用 Phase 1 脚本复验新产物。覆盖 08 的页面侧条件。

### Phase 3 · 只读分发、受保护发布与回滚

**仓库与前置**　`lec-doc`，依赖 Phase 1 和 2。先用临时密钥与隔离存储验证，实际发布前确认 RustFS 条件写、发布环境和部署身份来源。

- 修改 `services/lec-doc/src/core/core.module.ts`、`services/lec-doc/src/main.ts`、`deploy/lec-doc/.env.example`。注册模块，仅为三个公开 GET 路由处理工作区检查例外，保持其他路由原有鉴权。环境样例只列配置名称。
- 新增 `services/lec-doc/src/core/lec/capsule/capsule.module.ts`、`services/lec-doc/src/core/lec/capsule/capsule.controller.ts`、`services/lec-doc/src/core/lec/capsule/capsule.service.ts`、`services/lec-doc/src/core/lec/capsule/capsule.spec.ts`。
- 新增 `services/lec-doc/scripts/capsule/probe-storage.mjs`、`services/lec-doc/scripts/capsule/release.mjs`、`services/lec-doc/scripts/capsule/release.test.mjs`、`services/lec-doc/scripts/capsule/policy-vector.json`。由受保护环境调用同一脚本执行上传、发布或回滚，导出仅含测试公钥的跨仓验签样本。
- 仅 PG 分支新增 `services/lec-doc/src/database/migrations/20261214T120000-lec-capsule-releases.ts`、`services/lec-doc/src/core/lec/capsule/capsule-release.repo.ts`，由 `pnpm --dir deploy/lec-doc --filter server migration:codegen` 更新 `services/lec-doc/src/database/types/db.d.ts`。迁移文件时间戳为拟用值，实施时校验排序。
- **门槛**　`node --test services/lec-doc/scripts/capsule/release.test.mjs`、`pnpm --dir deploy/lec-doc --filter server exec jest --runInBand --testPathPatterns=/src/core/lec/capsule/`、`pnpm --dir deploy/lec-doc --filter server build` 及 Phase 1 默认镜像构建。隔离环境执行 `node services/lec-doc/scripts/capsule/probe-storage.mjs`，保留条件写结果。两副本验证 ETag、非法 ID、404、并发单胜、A→B→A 和旧任务拒绝。PG 分支另验空库迁移、事务竞争与回退。覆盖 04、18。

### Phase 4 · 验签、选择策略与安全解压

**仓库与前置**　`lec-orbit`，依赖 Phase 1 制品格式和 Phase 3 签名样本。只接入纯逻辑与小程序适配器，不注册下载任务。

- 新增 `electron/archive/secureZipExtractor.ts`、`electron/capsules/capsuleTypes.ts`、`electron/capsules/capsulePolicy.ts`、`electron/capsules/capsuleVerifier.ts`。修改 `electron/miniapp/zipExtractor.ts`，保留同步、异步导出和小程序 manifest、前缀与备份恢复语义。
- 新增 `test/fixtures/capsule/policy-vector.json`、`test/secureZipExtractor.test.ts`、`test/capsulePolicy.test.ts`、`test/capsuleVerifier.test.ts`。固定样本与 Phase 3 逐字节对齐，覆盖密钥轮换、错误环境、同序冲突、种子优先级、撤销、版本区间、路径别名与真实输出超限。
- **门槛**　`bun test --isolate test/secureZipExtractor.test.ts test/capsulePolicy.test.ts test/capsuleVerifier.test.ts test/miniappZip.test.ts test/zipExtractorAsync.test.ts` 和 `bun run typecheck`。覆盖 02～05、10、15。

### Phase 5 · 安装、持久化与延迟回收

**仓库与前置**　`lec-orbit`，依赖 Phase 4。使用可控时钟、临时 SQLite 和 HTTP 测试源，不替换运行中的视图。

- 新增 `electron/capsules/sources/lecDocCapsuleSource.ts`、`electron/capsules/capsuleInstaller.ts`、`electron/capsules/capsuleStore.ts`、`electron/capsules/capsuleManager.ts`。修改 `electron/storage/localDb.ts`。
- 新增 `test/lecDocCapsuleSource.test.ts`、`test/capsuleInstaller.test.ts`、`test/capsuleStore.test.ts`、`test/capsuleManager.test.ts`，修改 `test/localDb.test.ts`。
- 交付节流与请求合并、流式限额下载、原子安装、四状态读写、断点清理和引用保护。验证旧数据库升级、内存回退、改名后断电、撤销竞态、下载失败后强制约束仍有效、Windows 锁文件退避。
- **门槛**　`bun test --isolate test/lecDocCapsuleSource.test.ts test/capsuleInstaller.test.ts test/capsuleStore.test.ts test/capsuleManager.test.ts test/localDb.test.ts` 和 `bun run typecheck`。在 Windows 实机或 CI 复测占用、解锁和回收。覆盖 09、10、14、16、17。

### Phase 6 · 固定挂载、安全刷新与休眠

**仓库与前置**　`lec-orbit`，依赖 Phase 2、4、5。通过测试注入签名挂载和模拟编辑器，保留旧启动入口，待 Phase 7 成套切换。

- 修改 `electron/doc/localDocHost.ts`、`electron/doc/docRoute.ts`、`electron/doc/docPreload.ts`、`electron/windows/windowManager.ts`、`electron/main.ts`、`electron/preload.ts`、`src/shared/ipc.ts`、`src/services/orbitClient.ts`、`src/stores/useOrbitStore.ts`、`src/pages/doc-workspace/index.tsx`、`src/pages/doc-workspace/DocWorkspace.module.css`。
- 新增 `test/docCapsuleMount.test.ts`、`test/docCapsuleBridge.test.ts`、`test/docCapsuleWorkspace.test.tsx`。修改 `test/localDocHost.test.ts`、`test/docRoute.test.ts`。
- 交付按读验证、排空、请求来源校验、桥接握手、骨架与提示。验证相同端口切换、延迟 chunk、错误 frame、过期确认、休眠中重新激活、登录跳转、账号切换、HTTP / WS Cookie 和浮层避让。未启用新版协议的生产路径不得等待不存在的 ready。
- **门槛**　`bun test --isolate test/docCapsuleMount.test.ts test/docCapsuleBridge.test.ts test/docCapsuleWorkspace.test.tsx test/localDocHost.test.ts test/docRoute.test.ts`、`bun run typecheck`、`bun run build`。覆盖 06～08、11、19。

### Phase 7 · 健康自愈、正式种子与生产启用

**仓库与前置**　`lec-orbit`，依赖 Phase 3 已提供可回读的正式签名胶囊，Phase 4～6 通过。先完成故障注入和双平台打包校验，再启用生产启动路径。

- 新增 `electron/capsules/capsuleHealth.ts`，修改 `electron/capsules/capsuleManager.ts`、`electron/capsules/capsuleStore.ts`、`electron/main.ts`、`electron/windows/windowManager.ts`、`electron/doc/localDocHost.ts`、`src/pages/doc-workspace/index.tsx`、`src/pages/doc-workspace/DocWorkspace.module.css`。
- 新增 `scripts/prepare-lec-doc-seed.ts`、`scripts/verify-lec-doc-seed.ts`。修改 `scripts/bundle-lec-doc.mjs`、`package.json`、`electron-builder.yml`、`.github/workflows/release.yml`、`.gitignore`。构建生成 `resources/lec-doc-seed.json` 和 `resources/lec-doc-dist/`，不手工提交产物。
- 新增 `test/capsuleHealth.test.ts`、`test/capsuleSeed.test.ts`、`test/capsuleRecovery.test.ts`，修改 `test/bundleLecDoc.test.ts`。验证未完成启动、H2 与 H3 分离、SSO 暂停、崩溃隔离、强制准入、离线首开、生产拒绝开发种子与环境覆写。
- **门槛**　`bun test --isolate test/capsuleHealth.test.ts test/capsuleSeed.test.ts test/capsuleRecovery.test.ts test/bundleLecDoc.test.ts`、`bun run bundle:doc:seed`、`bun run bundle:doc:verify`、`bun run typecheck`、`bun run test`、`bun run build`。分别在 macOS 和 Windows 执行 `bun run package:mac`、`bun run package:win`，解包复核两个资源路径、策略和摘要，安装后走完 01～20，重点验证 01、12～14、20。发布与回滚演练通过后再放行。

**共同门槛**　各阶段执行 `git diff --check`。Orbit 各阶段另执行 `node scripts/check-nested-ternaries.mjs`，目标为 0 处。独立报告基线问题，不通过缩小扫描范围、跳过测试或降低签名要求放行。
