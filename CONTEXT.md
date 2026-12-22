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

## 进程与状态边界

- 服务端默认 `ORBIT_SERVER_ROLE=all` 兼容单进程；拆分部署时可分别启动 `core`（认证/打卡/胶囊/通知等）与 `workshop`（工坊/云函数/经济 HTTP/Nakama）。两进程共享无 HTTP 控制器的平台与领域内核（Auth/Storage/Realtime/EconomyCore/RosterCore/NotificationsCore），跨进程实时推送依赖共享 `REDIS_URL`，新需求不得把 Workshop 模块重新引回 Core 进程。
- 前端状态按 `session`（会话/导航/UI/文档桌面）、`punch`、`hub` 三个独立 Zustand 域 Store 管理；业务代码禁止使用兼容聚合 `useOrbitStore`（`structuralSplitGuards` 已检查），统一使用 `useSessionStore` / `usePunchStore` / `useHubStore` 及其静态 `getState/setState/subscribe`；`useOrbitStore` 仅留给旧测试与差分快照。
