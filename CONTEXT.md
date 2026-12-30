# Orbit（伴程）

Orbit 是 LEC（乐程）软件工作室的统一桌面工作台与 LecSSO 原生桌面认证阵地。

## 定位与边界

- **首期聚焦**：
  1. **LecPunch 原生桌面重构**：完整对齐现网 `LecPunch` API（打卡、网络白名单校验、在岗状态、记录热力图、周考核、积分卡牌、周报本地防丢草稿、团队动态与通知流），不复用 Web 端套壳。
  2. **LecDoc 内嵌工作区**：通过 Electron `WebContentsView` 内嵌 `doc.lecspace.top`，与 Orbit 原生登录共享 `persist:lec-orbit` 会话，零二次登录；支持闲置 15 分钟自动休眠与模态弹窗自动避让。
- **LecSSO 原生登录阵地**：
  - **Stage 1**：Orbit 内部直接通过 `apps/lec-sso` 内置的 Logto RFC 0004 Experience API 实现 Liquid Glass 原生弹窗登录（Handle + 密码 + TOTP），不跳外部浏览器，并同步 `sso.lecspace.top` 会话 Cookie 到共享分区。
  - **Stage 2**：注册 `lec-orbit://` 自定义协议，配合 `apps/lec-sso` 的 `LEC_ORBIT_AUTH_ENABLED` 特性开关，在外部浏览器触发登录时弹出独立预热确认窗（高敏应用可叠加 Touch ID / Windows Hello）。
- **分发与部署边界**：Orbit 属于桌面端应用，与 `LecPunch Desktop` 一致，**不触发校园 PVE K3s 自动部署**；由独立仓库 GitHub Actions 打包并发布至 Releases。

## 架构约定

- **交互体系**：以 Apple HIG + `@lec-space/ui` 为主轴，表单状态清晰显式；macOS 使用原生 `hiddenInset` 左侧红绿灯，Windows 使用原生 `titleBarOverlay` 右侧窗口按钮。v0.2.9 全量迁移分析、关键架构决策、改造明细与维护红线见 [design/ui-migration-v0.2.9.md](design/ui-migration-v0.2.9.md)。
- **三层存储**：
  1. `SecretStore`：Electron `safeStorage`（Keychain / DPAPI）加密保存 Refresh Token；
  2. `ConfigStore`：原子写入 JSON + Zod 校验（窗口位置、主题、提醒、环境）；
  3. `LocalDB`：内置 `node:sqlite`（WAL 模式 + 同步事务封装），保存 SWR 缓存、周报草稿、通知历史与 `LecDoc` 最近访问记录。
- **服务端数据访问规范（NestJS + TypeORM，对齐 <https://docs.nestjs.com/data/typeorm>）**：
  1. **Repository 模式与显式注册**：每个功能模块在 `*.module.ts` 中通过 `TypeOrmModule.forFeature([Entity...])` 显式注册所需实体，在 Service / Guard 中使用 `@InjectRepository(Entity)` 注入强类型 `Repository<Entity>`；跨表读写须注册对应实体 Repository，严禁借用其他表的 `repo.query('UPDATE ...')` 手写裸 SQL 绕过类型检查。
  2. **强类型查询优先**：常规 CRUD、条件更新、统计与联表优先使用 `repo.find*` / `repo.findOneBy` / `repo.count` / `repo.existsBy` / `repo.upsert` / `repo.softDelete` 与 `repo.createQueryBuilder(alias)`，确保表名、字段名、枚举值在编译期受 TypeScript 与 Entity 元数据静态校验。
  3. **事务管理**：多步原子写入通过注入 `DataSource` 并调用 `this.dataSource.transaction(async (manager) => { ... })`（自动提交/回滚），事务内所有数据库操作必须通过回调传入的事务作用域 `manager` 执行，不可混用外部全局 Repository。
  4. **生产迁移与原始 SQL 边界**：生产环境严禁开启 `synchronize: true`，表结构变更统一走幂等 Migration；仅限 PostgreSQL 专有高并发/高级语法（如 `CTE + FOR UPDATE SKIP LOCKED`、`pg_try_advisory_xact_lock`、`LEFT JOIN LATERAL`、带条件状态保留的 `ON CONFLICT DO UPDATE`）允许使用 `.query()`，且必须受 `server/specs/schema-sql-integrity.spec.ts` 实体物理列名门禁与严格行为单测覆盖。

## 扩展、工具与 Capsule 边界（B 方案）

- **通用扩展模型（无官方扩展）**：`orbit.manifest.json` 继续保持 v1（`schemaVersion: 1`），不新增 `kind` / `trust` 字段；manifest 不自报分类或信任等级。客户端与服务端统一通过 `ExtensionDescriptor` 从来源元数据派生 `kind`（`tool / game / extension`）与 `trust`（`local / team / public`）：`local-dir` / `dev-url` → `local`，工坊 `unlisted` → `team`，工坊公开作品 → `public`。不存在 `official` 信任、`system` 类型、官方扩展注册表或预装扩展；所有扩展都是工坊中可选的普通作品。`window.defaultMode` 为 `overlay`（或 `supportedModes` 仅含 `overlay`）派生为 `extension`，小游戏或非 Web 引擎派生为 `game`，其余为 `tool`。
- **能力策略、扩展授权与运行时强制**：通用运行时只走 descriptor + capability 策略，不直接写死业务 appId；`src/shared/extension.ts` 与 `server/src/modules/miniapps/extensionPolicy.ts` 规则一致。`window.overlay`、`attendance.punch`、`events.bot`、`pet.feed`、`reminders.schedule` 为敏感能力，要求 `kind === 'extension'` + `overlay` 承载面 + 非 `local` 信任，并且当前账号显式授权；本地开发不能获得敏感能力。授权与启停状态按账号（scopeKey）存于 LocalDB `mini_app_prefs`，通过 `orbit:hub:getExtensionState / grantExtensionScopes / revokeExtensionScopes / setExtensionEnabled` IPC 读写；主进程挂载前与每次敏感调用时通过 `hasInstanceCapability` / `hasExtensionCapability` 强制校验。撤销 `window.overlay` 立即关闭悬浮实例，禁用会关闭运行实例并取消安装，卸载清理本机安装包、账号偏好与本地缓存（含授权状态）并使可能存在的提醒失效。扩展支持 `overlay` 承载面与伴随式宿主能力；桌宠 `orbit-pet://` 协议、CSP 与 `pet.feed` / `events.bot` 业务处理只存在于宿主能力适配层（`electron/extensions/petHost.ts`），按 `overlay + pet.feed` 描述符与当前授权开放，不依赖固定 appId；`pet.feed` / `attendance.punch` 等高风险能力仍保留宿主原生确认、请求幂等键与窗口/账号归属校验。
- **服务端审核矩阵与 Hub 分区**：Hub 按 descriptor 分为 `tool / game / extension` 三类分区，扩展分区可按能力筛选；设置页「扩展管理」由已安装扩展动态驱动（启停、打开、权限、卸载，无扩展时为空态），不渲染固定桌宠/悬浮球卡片。服务端发布审核：工具类 `miniapp` 在 `unlisted` 下仅当所有者本人、非测试账号、Web 引擎、无敏感 scope 且 descriptor 为 `tool` 时可走 `publish_mode = team_direct` 团队直发；`game` / `extension` 无论 `public` 还是 `unlisted` 都需人工审核。待审版本修改可见性时，`requestedVisibility` 记录在版本上，审核通过后才生效，驳回/撤回保持原可见性；公开作品审核通过后进入公开目录、搜索与排行榜，`unlisted` 不进入公开目录/搜索/排行榜/在线列表，内部成员可凭作品 ID 或 `#hub-app/<appId>` 链接访问。`overlay-release` 对任意已发布、已审核的 overlay 扩展按 SHA-256 校验，不按 appId 白名单区分。本地调试的 `local-dir` 扩展支持目录递归监听与防抖自动热刷新（忽略 `node_modules`、`.git`、`dist` 等构建/依赖目录），热更新清单同样经过能力策略校验，敏感清单不会热应用。
- **示例扩展**：`example-extensions/` 中的桌宠与悬浮球是普通示例扩展包（`python example-extensions/build.py desktop-pet|floating-ball`），不是官方扩展、预装组件或特殊身份；仍需按正常流程审核上架并由用户按需安装、授权。
- **Capsule Local-first**：LecDoc 的 Capsule 已安装包优先本地直接挂载打开，启动时预热本地校验缓存，后台按策略重新检查并静默暂存更新，不打断当前文档视图；界面不再显示“正在准备云文档…”或“云文档已更新，刷新后生效 / 立即刷新”等准备与刷新提示。签名策略校验、内容完整性校验、兼容性准入、历史版本回退与故障恢复页等安全边界继续保留；Capsule 当前仍只有既有单一渠道，不扩多渠道。
- **兼容层与演进边界（未来 C）**：`electron/officialOverlay.ts`、`electron/officialPet.ts`、`electron/officialFloating.ts`、`src/services/officialOverlay.ts`、`src/pages/settings/OfficialOverlayControl.tsx` 仅为旧差分快照与历史导入路径保留的 legacy 兼容 shim，不代表官方扩展或官方身份；新代码使用统一命名（`electron/extensions/*`、`src/services/overlayExtension.ts`、`ExtensionManagementPanel`）。当前的 `ExtensionDescriptor`、`OverlaySurface` 悬浮抽象、能力策略以及 Capsule Manager 保留为可升级接口，未来可演进为完整 Registry / Broker / Capsule 多渠道模型；当前不提前实现 manifest v2、`assets.pack`、Capsule 多渠道或独立 Broker。

## 进程与状态边界

- 服务端默认 `ORBIT_SERVER_ROLE=all` 兼容单进程；拆分部署时可分别启动 `core`（认证/打卡/胶囊/通知等）与 `workshop`（工坊/云函数/经济 HTTP/Nakama）。两进程共享无 HTTP 控制器的平台与领域内核（Auth/Storage/Realtime/EconomyCore/RosterCore/NotificationsCore），跨进程实时推送依赖共享 `REDIS_URL`，新需求不得把 Workshop 模块重新引回 Core 进程。
- 前端状态按 `session`（会话/导航/UI/文档桌面）、`punch`、`hub` 三个独立 Zustand 域 Store 管理；业务代码禁止使用兼容聚合 `useOrbitStore`（`structuralSplitGuards` 已检查），统一使用 `useSessionStore` / `usePunchStore` / `useHubStore` 及其静态 `getState/setState/subscribe`；`useOrbitStore` 仅留给旧测试与差分快照。
