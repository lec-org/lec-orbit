# 扩展模型与工具发布

Orbit 工坊当前采用 **B 方案边界**：以 `orbit.manifest.json` v1 为唯一清单格式，在宿主内部通过扩展描述符与能力策略统一收敛工具、小游戏与扩展。**不存在官方扩展、官方注册表或预装扩展**：所有扩展都是工坊中可按需安装、审核并由用户授权的普通作品。本文说明当前实际生效的模型、发布与审核矩阵、本地开发、扩展授权管理以及 Capsule Local-first 行为。

## 一、扩展描述符与来源信任

`orbit.manifest.json` 继续保持 `schemaVersion: 1`，**不新增 `kind` / `trust` 字段，也不允许 manifest 自报分类或信任等级**。客户端与服务端会在内部把来源元数据归一化为 `ExtensionDescriptor`，由它派生以下信息：

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| `kind` | `tool` / `game` / `extension` | `window.defaultMode` 为 `overlay`（或 `supportedModes` 仅含 `overlay`）→ `extension`；`type: minigame` 或非 `web` 引擎 → `game`；其余 → `tool` |
| `trust` | `local` / `team` / `public` | 由扩展来源派生，manifest 不能声明；不存在 `official` 信任等级 |
| `distribution` | `local` / `workshop` | 由扩展来源派生 |
| `surfaces` | `sidepanel` / `workspace` / `standalone` / `overlay` | 来自 manifest 的窗口承载面声明 |
| `scopes` | manifest `permissions.scopes` | 声明后仍需通过能力策略与当前账号授权裁决 |

来源与信任等级的对应关系：

| 来源 | `trust` | `distribution` |
| --- | --- | --- |
| 本地目录（`local-dir`） | `local` | `local` |
| 本机开发服务器（`dev-url`） | `local` | `local` |
| 工坊 `unlisted` 作品 | `team` | `workshop` |
| 工坊公开作品 | `public` | `workshop` |

客户端与服务端的描述符规则保持一致（`src/shared/extension.ts`、`server/src/modules/miniapps/extensionPolicy.ts`）。通用运行时、主进程、容器与前端业务代码只按描述符与能力策略裁决，不写入业务 `appId`，也不存在官方扩展身份或官方注册表。

## 二、能力策略与敏感权限

通用运行时只通过 descriptor + capability 策略裁决权限。`orbit.manifest.json` 中的普通 scope 在声明后即可使用，但以下敏感能力受到额外限制：

- `window.overlay`
- `attendance.punch`
- `events.bot`
- `pet.feed`
- `reminders.schedule`

敏感能力必须同时满足三层约束：

1. **描述符策略**：扩展必须派生为 `extension` 类型、具备 `overlay` 承载面，且来源不能是 `local`。普通工具、小游戏与本地开发扩展即使在清单中声明了敏感 scope，也会在清单校验或挂载前被拒绝。
2. **发布审核**：扩展需通过工坊审核上架（见第三节）。
3. **当前账号授权**：首次安装/打开前展示敏感能力清单，当前账号明确同意后按账号记录授权；未授权时挂载或敏感调用会被拦截。

任何扩展只要通过审核并取得当前账号授权，都可以在描述符允许的范围内使用这些能力，不再按具体 `appId` 白名单区分。本地开发（`local-dir` / `dev-url`）属于 `local` 信任，不能申请或调用任何敏感能力；热刷新读到包含敏感 scope 的新清单会拒绝应用并保留旧清单。

### 悬浮与伴随能力（overlay / companion）

扩展支持 `overlay` 承载面与伴随式宿主能力：

- 悬浮窗口运行时统一走 `electron/extensions/runtime.ts` 与 `electron/miniapp/overlaySurface.ts`，通过 `orbitSDK.overlay` 控制拖动、贴边、点击穿透与尺寸。
- 桌宠 `orbit-pet://` 协议、`frame-src orbit-pet://pack` CSP 与 `pet.feed` / `events.bot` 业务处理位于宿主能力适配层（`electron/extensions/petHost.ts`）；仅对描述符满足 `overlay + pet.feed` 且当前账号已授权的扩展实例开放，不依赖固定 `appId`。
- `pet.feed`、`attendance.punch` 等高风险能力仍由宿主原生确认框确认，并保留请求幂等键、窗口/账号归属校验与导航校验；扩展授权不会绕过这些宿主确认。

### 安装授权与启停生命周期

- 首次打开或安装带敏感能力的扩展前会展示能力清单；确认后先写入当前账号授权，再安装/启动，未同意前不会继续执行。
- 授权与启停状态按账号（scopeKey）隔离，保存在本机 `LocalDB` 的 `mini_app_prefs` 中；主进程通过 `orbit:hub:getExtensionState`、`grantExtensionScopes`、`revokeExtensionScopes`、`setExtensionEnabled` IPC 读写，并在挂载前与每次敏感调用时强制校验。
- 安装后可在工坊扩展卡片或设置页「扩展管理」中启用、禁用、打开、查看/授权/撤销权限、卸载。普通 scope 随 manifest 声明提供，无需额外确认。禁用会关闭运行中的实例并取消进行中的安装/校验；撤销 `window.overlay` 授权会立即关闭悬浮实例，撤销 `reminders.schedule` 会刷新提醒投递资格。
- 卸载会移除本机安装包，并清理本机该应用的偏好与本地缓存（包括授权与启停状态）；若扩展可能使用 `reminders.schedule`，会使本机旧提醒失效。重新安装后需重新授权。

## 三、工坊分区、发布审核矩阵与可见性

Hub 按描述符将作品分为 **工具（`tool`）/ 小游戏（`game`）/ 扩展（`extension`）** 三类分区；扩展分区支持按已出现的敏感能力筛选。设置页的「扩展管理」面板由已安装扩展动态驱动，支持启用/禁用、打开、权限配置与卸载；未安装扩展时显示空状态，不再渲染固定的桌宠/悬浮球卡片。

上传/发布时的默认可见性：工具默认 `unlisted`；小游戏与扩展默认 `public`。

### 审核矩阵

| 作品类型 | `public` | `unlisted` |
| --- | --- | --- |
| 工具（`tool`，Web `miniapp`） | 人工审核 | 满足条件时 `team_direct` 团队直发 |
| 小游戏（`game`） | 人工审核 | 人工审核 |
| 扩展（`extension`） | 人工审核 | 人工审核 |

`unlisted` 团队直发仅适用于同时满足以下条件的作品：

- 作品所有者本人操作，且不是测试账号；
- 作品为 `web` 引擎的 `miniapp`，且描述符 `kind` 为 `tool`（小游戏、非 Web 引擎与任何 `extension` 都不能借团队直发跳过审核）；
- manifest 未声明任何敏感 scope；
- 请求的可见性为 `unlisted`。

`unlisted` 作品的行为边界：

- 不进入公开目录、搜索、排行榜与在线列表；
- 内部成员可以凭作品 ID 或分享链接（`#hub-app/<appId>`）查看详情并打开；
- 待审的 `unlisted` 扩展对审核员可见，批准后仍保持 `unlisted`；
- 公开作品审核通过后进入公开目录、搜索与排行榜。

### 待审期间 visibility 延迟生效

已上架作品提交新版本并同时修改可见性时，待审期间保留当前生效的可见性与版本：

- 请求的可见性记录在待审版本的 `requestedVisibility` 上，不会在审核前提前公开或隐藏；
- 审核通过后才切换为请求的可见性；
- 驳回或作者撤回时保持原有可见性与已上架版本不变。

服务端 `overlay-release` 接口对任意已发布、已审核且清单声明 `window.defaultMode: "overlay"` 的扩展返回当前生效版本的 SHA-256，不按 `appId` 白名单区分。

## 四、本地开发与热刷新

Orbit 提供两种本地调试方式：

1. **静态构建目录（`local-dir`）**：选择本地目录后挂载运行。容器会递归监听目录变化并做约 200ms 防抖，文件改动后自动热刷新，无需每次手动点击刷新；监听会忽略 `node_modules`、`.git`、`dist`、`build`、缓存目录以及临时文件。热刷新时会重新读取并校验 `orbit.manifest.json`，如果新清单申请敏感能力会被拒绝并保留旧清单。
2. **Localhost 开发服务器（`dev-url`）**：连接 `localhost` / `127.0.0.1` 上的 `vite dev` 等开发服务器，直接使用开发服务器自带的热更新（HMR）。

两种本地来源都属于 `local` 信任等级，不能获得任何敏感能力。普通工具、小游戏可以使用 `user.profile`、`storage.cloud`、`clipboard`、`cloud.functions`、`realtime.room` 等非敏感能力；需要验证悬浮/伴随能力时，请按正常流程发布到工坊审核后安装授权。

## 五、示例扩展（example-extensions）

仓库中的 `example-extensions/` 提供桌宠与悬浮球两个普通示例扩展包：

- `python example-extensions/build.py desktop-pet` → `example-extensions/dist/orbit-desktop-pet.lecapp`
- `python example-extensions/build.py floating-ball` → `example-extensions/dist/orbit-floating-ball.lecapp`

示例扩展不是官方扩展、不是预装组件，也没有特殊身份；它们与第三方扩展走相同的上传、审核、安装与按账号授权流程。悬浮扩展使用独占的 `overlay` 窗口模式：manifest 必须同时声明 `window.defaultMode: "overlay"`、`window.supportedModes: ["overlay"]` 与 `permissions.scopes` 中的 `window.overlay`，宽高为 48–640 的整数。开发 URL、本地目录、旧版本及普通窗口切换不能进入该模式；启动时需要联网核对当前已上架正式版本的 SHA-256，且宿主版本必须满足清单中的 `runtime.minOrbitVersion`。

桌宠的旧版脚本包、皮肤导入、投喂与 Bot 消息仍保留宿主原生确认、请求幂等键、窗口/账号归属校验与导航校验；宿主只为满足 `overlay + pet.feed` 且当前账号已授权的扩展分区开放 `orbit-pet://` 协议和对应 CSP。悬浮球示例扩展需要 `reminders.schedule` 授权后才能设置本地提醒。

## 六、Capsule Local-first（云文档）

LecDoc 云文档使用 Capsule 包分发。当前实现为 **Local-first**：

- 已安装的 Capsule 在启动时预热本地缓存，打开云文档时优先直接从本地校验并挂载，不等待远端检查；
- 后台在启动、周期、网络恢复、休眠恢复或窗口聚焦等时机检查签名策略，并在后台下载、校验、暂存新版本；
- 更新不会打断当前文档视图，界面不再显示「正在准备云文档…」或「云文档已更新，刷新后生效 / 立即刷新」之类的准备与刷新提示；
- 安全边界与回滚继续保留：签名策略校验、内容完整性校验、宿主兼容性检查、历史版本回退、故障记录与恢复页仍然生效；不可用、强制更新或校验失败时才会进入恢复流程；
- Capsule 当前仍只有既有单一渠道的胶囊分发，未启用多渠道 Capsule 或独立 Broker。密钥轮换与发布交接见 [Capsule 密钥轮换与交接 SOP](/guide/capsule-key-rotation)。

## 七、当前边界与未来演进

为避免把规划误当成现状，以下能力当前 **尚未实现**：

- manifest v2、`schemaVersion` 新版本或 manifest 自报 `kind` / `trust`；
- `assets.pack` 等新的资源打包协议；
- 多渠道 Capsule 分发、独立 Registry / Broker 或完整 Capsule 商店模型；
- 跨设备的扩展授权同步（当前授权保存在本机账号下）。

当前架构不再有官方扩展、官方注册表或预装扩展概念；`ExtensionDescriptor`、`OverlaySurface` 悬浮抽象、能力策略以及 Capsule Manager 保留为清晰的升级接口，后续 C 方案可以在此基础上演进为完整的 Registry / Broker / Capsule 多渠道模型，但当前不提前实现。

> 兼容说明：`electron/officialOverlay.ts`、`electron/officialPet.ts`、`electron/officialFloating.ts`、`src/services/officialOverlay.ts`、`src/pages/settings/OfficialOverlayControl.tsx` 仅为旧差分快照与历史导入路径保留的薄兼容层，不代表官方扩展或官方身份；新代码请使用 `electron/extensions/*`、`src/services/overlayExtension.ts` 与 `ExtensionManagementPanel`。
