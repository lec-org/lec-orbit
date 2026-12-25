# 扩展模型与工具发布

Orbit 工坊当前采用 **B 方案边界**：以 `orbit.manifest.json` v1 为唯一清单格式，在宿主内部通过扩展描述符、能力策略与官方注册表收敛小程序、小游戏、工具和官方系统扩展；同时保留面向未来 C 方案的演进接口。本文说明当前实际生效的模型、发布快路径、本地开发、官方系统扩展以及 Capsule Local-first 行为。

## 一、扩展描述符与信任等级

`orbit.manifest.json` 继续保持 `schemaVersion: 1`，**不新增 `kind` / `trust` 字段，也不允许 manifest 自报信任等级**。客户端与服务端会在内部把来源元数据归一化为 `ExtensionDescriptor`，由它派生以下信息：

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| `kind` | `tool` / `game` / `system` | 官方且默认窗口为 `overlay` → `system`；`type: minigame` 或非 `web` 引擎 → `game`；其余 → `tool` |
| `trust` | `local` / `team` / `public` / `official` | 由扩展来源派生，manifest 不能声明 |
| `distribution` | `local` / `workshop` / `official` | 由扩展来源派生 |
| `surfaces` | `sidepanel` / `workspace` / `standalone` / `overlay` | 来自 manifest 的窗口承载面声明 |
| `scopes` | manifest `permissions.scopes` | 声明后仍需通过能力策略裁决 |

来源与信任等级的对应关系：

| 来源 | `trust` | `distribution` |
| --- | --- | --- |
| 本地目录（`local-dir`） | `local` | `local` |
| 本机开发服务器（`dev-url`） | `local` | `local` |
| 工坊 `unlisted` 作品 | `team` | `workshop` |
| 工坊公开作品 | `public` | `workshop` |
| 官方注册表登记并从官方渠道安装的扩展 | `official` | `official` |

## 二、能力策略与敏感权限

通用运行时只通过 descriptor + capability 策略裁决权限，不直接写死业务 `appId`。`orbit.manifest.json` 中的普通 scope 在声明后即可使用，但以下敏感能力受到额外限制：

- `window.overlay`
- `attendance.punch`
- `events.bot`
- `pet.feed`
- `reminders.schedule`

敏感能力只授予 **官方扩展注册表登记** 且同时满足 `official` 信任、`system` 类型与 `overlay` 承载面的系统扩展，并且每个官方扩展只能使用注册表中登记在其名下的敏感 scope。本地、团队（`unlisted`）与公开扩展即使在清单中声明了敏感 scope，也会在挂载前被拒绝或在调用时被拦截；`local-dir` / `dev-url` 本地开发扩展不允许热应用或启动包含敏感 scope 的清单。

官方扩展身份只存放在单一注册表中：

- 客户端 / 共享侧：`src/shared/officialExtensions.ts`
- 服务端：`server/src/modules/miniapps/officialExtensions.ts`

通用运行时、主进程、容器与前端业务代码不直接写入官方业务 `appId`，而是查询注册表、descriptor 或 capability。桌宠的 `orbit-pet://` 协议、`frame-src orbit-pet://pack` CSP 以及 `pet.feed` / `events.bot` 业务处理都位于宿主能力适配层（`electron/extensions/petHost.ts`）；悬浮窗口运行时统一走 `electron/extensions/runtime.ts` 与 `electron/miniapp/overlaySurface.ts`。

## 三、Hub 工具分区与 `unlisted` 团队直发

Hub 会按扩展描述符规则区分工具与小游戏：官方扩展与 `overlay` 扩展不进入工具分区，其余按 `type` / `engine` 归类为 `tool` 或 `game`。工具类小程序在发布时默认选择 `unlisted` 团队可见。

### `unlisted` 团队直发规则

`unlisted` 作品在满足以下条件时由所有者本人直接发布，跳过人工审核并标记为 `team_direct`：

- 作品所有者本人操作，且不是测试账号；
- 作品类型为 `miniapp` 且使用 `web` 引擎（非 Web 引擎的引擎类作品仍归为游戏，不能借团队直发跳过审核）；
- 不是官方注册表中的官方扩展；
- manifest 未声明任何敏感 scope。

`unlisted` 作品的行为边界：

- 不进入公开目录、搜索、排行榜与在线列表；
- 内部成员可以凭作品 ID 或分享链接（`#hub-app/<appId>`）查看详情并打开；
- 公开作品仍需审核；小游戏与非 Web 引擎作品默认使用 `public` 可见性并走审核，不能团队直发；
- 已发布作品更新版本时沿用当前可见性，`unlisted` 团队直发资格仍按上述规则重新判断。

## 四、本地开发与热刷新

Orbit 提供两种本地调试方式：

1. **静态构建目录（`local-dir`）**：选择本地目录后挂载运行。容器会递归监听目录变化并做约 200ms 防抖，文件改动后自动热刷新，无需每次手动点击刷新；监听会忽略 `node_modules`、`.git`、`dist`、`build`、缓存目录以及临时文件。热刷新时会重新读取并校验 `orbit.manifest.json`，如果新清单申请敏感能力会被拒绝并保留旧清单。
2. **Localhost 开发服务器（`dev-url`）**：连接 `localhost` / `127.0.0.1` 上的 `vite dev` 等开发服务器，直接使用开发服务器自带的热更新（HMR）。

两种本地来源都属于 `local` 信任等级，不能获得任何敏感能力。普通工具与小程序可以使用 `user.profile`、`storage.cloud`、`clipboard`、`cloud.functions`、`realtime.room` 等非敏感能力。

## 五、官方系统扩展

当前官方系统扩展只有两款，均通过官方注册表登记并从工坊安装：

| appId | manifest 声明的敏感能力 | 说明 |
| --- | --- | --- |
| `orbit-desktop-pet` | `window.overlay`、`pet.feed`、`events.bot` | 官方桌宠：悬浮窗、投喂与机器人消息气泡 |
| `orbit-floating-ball` | `window.overlay`、`attendance.punch`、`reminders.schedule` | 官方悬浮球：快捷打卡、提醒与健康记录 |

官方扩展使用独占的 `overlay` 窗口模式：manifest 必须同时声明 `window.defaultMode: "overlay"`、`window.supportedModes: ["overlay"]` 与 `window.overlay`，宽高为 48–640 的整数。开发 URL、本地目录、旧版本及普通窗口切换不能进入该模式；启动时需要联网核对当前已上架正式版本的 SHA-256，且宿主版本必须满足清单中的 `runtime.minOrbitVersion`。

安装与更新由设置页的官方扩展管理入口完成：首次「安装并启动」才下载程序，只选择已上架、通过审核的正式版本；运行中需要更新时先停止应用，再点击「更新并启动」。应用包由这台设备的账号共享；卸载保留账号分区中的个人数据（桌宠皮肤、悬浮球健康记录等），悬浮球的小程序提醒会取消。管理员回滚时在工坊切回已审核且兼容的正式版本即可，设置页按版本与 SHA-256 判断更新，版本号降低也能回退。

桌宠的旧版脚本包、皮肤导入、投喂与 Bot 消息仍保留宿主原生确认、请求幂等键、窗口/账号归属校验与导航校验；宿主只为满足 `overlay + pet.feed` 的官方桌宠分区开放 `orbit-pet://` 协议和对应 CSP。

## 六、Capsule Local-first（云文档）

LecDoc 云文档使用 Capsule 包分发。当前实现为 **Local-first**：

- 已安装的 Capsule 在启动时预热本地缓存，打开云文档时优先直接从本地校验并挂载，不等待远端检查；
- 后台在启动、周期、网络恢复、休眠恢复或窗口聚焦等时机检查签名策略，并在后台下载、校验、暂存新版本；
- 更新不会打断当前文档视图，界面不再显示「正在准备云文档…」或「云文档已更新，刷新后生效 / 立即刷新」之类的准备与刷新提示；
- 安全边界与回滚继续保留：签名策略校验、内容完整性校验、宿主兼容性检查、历史版本回退、故障记录与恢复页仍然生效；不可用、强制更新或校验失败时才会进入恢复流程；
- 当前仍为既有单一渠道的胶囊分发，未启用多渠道 Capsule 或独立 Broker。密钥轮换与发布交接见 [Capsule 密钥轮换与交接 SOP](/guide/capsule-key-rotation)。

## 七、当前边界与未来演进

为避免把规划误当成现状，以下能力当前 **尚未实现**：

- manifest v2、`schemaVersion` 新版本或 manifest 自报 `kind` / `trust`；
- `assets.pack` 等新的资源打包协议；
- 第三方或普通开发者提交的 `overlay` 悬浮扩展；
- 多渠道 Capsule 分发、独立 Registry / Broker 或完整 Capsule 商店模型。

当前的 `ExtensionDescriptor` 与官方注册表、`OverlaySurface` 悬浮抽象、能力策略以及 Capsule Manager 已预留清晰的升级接口，后续 C 方案可以在此基础上演进为完整的 Registry / Broker / Capsule 多渠道模型，但当前不提前实现。
