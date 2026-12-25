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

- **扩展描述符与信任派生**：`orbit.manifest.json` 继续保持 v1（`schemaVersion: 1`），不新增 `kind` / `trust` 字段；manifest 不自报信任等级。客户端与服务端统一通过 `ExtensionDescriptor` 从来源元数据派生 `kind`（`tool / game / system`）与 `trust`（`local / team / public / official`）：`local-dir` / `dev-url` → `local`，工坊 `unlisted` → `team`，工坊公开作品 → `public`，官方注册表登记且来自官方渠道的扩展 → `official`；官方 `overlay` 默认窗口派生为 `system`，小游戏或非 Web 引擎派生为 `game`，其余为 `tool`。
- **能力策略与官方注册表**：通用运行时只走 descriptor + capability 策略，不直接写死业务 appId。官方扩展注册表（`src/shared/officialExtensions.ts`、`server/src/modules/miniapps/officialExtensions.ts`）是业务 appId 的唯一合法位置，两端字段保持一致。`window.overlay`、`attendance.punch`、`events.bot`、`pet.feed`、`reminders.schedule` 为敏感能力，只授予官方注册表登记且满足 `official + system + overlay` 的系统扩展，并继续受注册表 scope 白名单约束；本地、团队、公开扩展不得申请或调用。桌宠 `orbit-pet://` 协议、CSP 与 `pet.feed` / `events.bot` 业务处理只存在于宿主能力适配层（`electron/extensions/petHost.ts`），通用容器与运行时通过能力接口调用；悬浮窗口统一走 `electron/extensions/runtime.ts` 与 `electron/miniapp/overlaySurface.ts`。
- **工具快路径**：Hub 将非官方、非 overlay 的扩展按规则归入 `tool / game` 分区，工具类 `miniapp` 默认采用 `unlisted` 团队直发。`unlisted` 作品仅允许作品所有者本人、非测试账号、非官方扩展、无敏感 scope 的 `miniapp` 免人工审核（`publish_mode = team_direct`）；它不进入公开目录、搜索、排行榜与在线列表，但内部成员可凭作品 ID 或分享链接（`#hub-app/<appId>`）查看详情并打开。公开作品仍走审核；小游戏与非 Web 引擎默认公开。本地调试的 `local-dir` 扩展支持目录递归监听与防抖自动热刷新（忽略 `node_modules`、`.git`、`dist` 等构建/依赖目录），热更新清单同样经过能力策略校验，敏感清单不会热应用。
- **Capsule Local-first**：LecDoc 的 Capsule 已安装包优先本地直接挂载打开，启动时预热本地校验缓存，后台按策略重新检查并静默暂存更新，不打断当前文档视图；界面不再显示“正在准备云文档…”或“云文档已更新，刷新后生效 / 立即刷新”等准备与刷新提示。签名策略校验、内容完整性校验、兼容性准入、历史版本回退与故障恢复页等安全边界继续保留。
- **演进边界（未来 C）**：当前的 `ExtensionDescriptor` / 官方注册表、`OverlaySurface` 与能力策略保留为可升级接口，未来可演进为完整 Registry / Broker / Capsule 多渠道模型；当前不提前实现 manifest v2、`assets.pack`、第三方 overlay、Capsule 多渠道或独立 Broker。

## 进程与状态边界

- 服务端默认 `ORBIT_SERVER_ROLE=all` 兼容单进程；拆分部署时可分别启动 `core`（认证/打卡/胶囊/通知等）与 `workshop`（工坊/云函数/经济 HTTP/Nakama）。两进程共享无 HTTP 控制器的平台与领域内核（Auth/Storage/Realtime/EconomyCore/RosterCore/NotificationsCore），跨进程实时推送依赖共享 `REDIS_URL`，新需求不得把 Workshop 模块重新引回 Core 进程。
- 前端状态按 `session`（会话/导航/UI/文档桌面）、`punch`、`hub` 三个独立 Zustand 域 Store 管理；业务代码禁止使用兼容聚合 `useOrbitStore`（`structuralSplitGuards` 已检查），统一使用 `useSessionStore` / `usePunchStore` / `useHubStore` 及其静态 `getState/setState/subscribe`；`useOrbitStore` 仅留给旧测试与差分快照。
