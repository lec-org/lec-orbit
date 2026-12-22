# Orbit 扩展平台架构设计 · 提案

> 状态：设计讨论稿（分支 `design/orbit-extension-platform`）
> 目标：统一回答「Orbit 对外开放什么扩展能力」「大家开发的工具/小程序怎么托管」「悬浮球、桌宠这类系统能力如何不写进 Core」。

## 1. 背景与现状

### 1.1 工坊目前只适合游戏，不适合工具

当前工坊复用了一整套为小游戏设计的生命周期：

- `orbit.manifest.json` 里 `type: miniapp | minigame`、`engine: web | cocos | unity | godot`，窗口、审核、上架、游玩统计、排行榜、乐币/时长经济都围绕「作品」建模；
- 上传走 ZIP（默认 100 MB，GitHub Releases 兜底 500 MB）→ 服务端人工审核 → 发布 `activeVersion` → 客户端下载/校验/解压/缓存（2 GiB 配额）；
- 工坊页面首页、卡片、详情、评论、在线人数、排行榜都按游戏/作品组织；
- 工坊确实承载了 `lec-dev-toolbox` 这类工具示例，但工具开发者要的是：本地秒开、热刷新、无需走游戏审核、能快速发给工作室同事用、不需要声明 engine/游玩记录/排行榜。

结果是小游戏供给很强，工具类小程序供给越来越弱，工坊的定位也在事实上收窄成了「游戏中心」。

### 1.2 系统悬浮能力被写进了 Core

桌宠和悬浮球并不是普通工坊小程序，而是被 Core 特判的「官方悬浮应用」。目前至少散落在这些位置：

| 位置 | 现状 |
| --- | --- |
| `src/shared/miniapp.ts` | manifest 的 refine 直接按 `id === 'orbit-desktop-pet'` / `'orbit-floating-ball'` 限制 `attendance.punch`、`events.bot`、`pet.feed`、`reminders.schedule`、`window.overlay` |
| `electron/miniapp/containerManager/launch.ts` | 按 appId 特判 `persist:orbit-overlay-*`、注册 `orbit-pet://` 特殊协议、注入专用 CSP、按 appId 刷新 reminders |
| `electron/miniapp/containerManager/mount.ts` | 按 `orbit-desktop-pet` 特判 overlay 挂载行为 |
| `electron/miniapp/containerManager/runtime.ts` / `containerManager.ts` | 按 appId 向桌宠/悬浮球派发专用事件、刷新悬浮球、投喂钱包通知 |
| `electron/officialPet.ts`、`electron/officialFloating.ts` | 桌宠投喂、悬浮球考勤摘要/刷新/签到逻辑直接写在 Electron 主进程 |
| `electron/pet/petPackManager.ts`、`electron/pet/petProtocol.ts` | 桌宠皮肤包格式、来源协议、图片/脚本校验属于 Core 的专用领域 |
| `electron/miniapp/miniAppPreload.ts` | SDK 暴露 `pet.*` / `floating.*` 专用模块 |
| `electron/officialOverlay.ts` | 允许启动的官方悬浮应用白名单硬编码两个 appId |
| `src/pages/settings/OfficialOverlayControl.tsx`、`PushBotPetCard.tsx` | 设置页针对桌宠/悬浮球做了专用入口和投喂卡片 |

这带来三个问题：

1. **新官方能力无法复用**：每增加一个悬浮组件（例如新的桌面小工具），就要继续往 `containerManager`、manifest refine、设置页、服务端 overlay-release 接口里加 appId 特判；
2. **边界失真**：Core 知道了「桌宠」「悬浮球」「考勤」「投喂」等具体业务，违背了刚拆完的 Core / Workshop 进程边界；
3. **发布链路碎片化**：工坊应用走 Workshop 审核发布，桌宠/悬浮球走 `overlay-release` + 客户端白名单校验，`lec-doc` 走 Capsule 签名分发，三套机制各自成长。

### 1.3 已有的可复用基础

- **通用容器已存在**：任意 `orbit.manifest.json` 应用都运行在 `persist:orbit-app-<appId>` 分区、沙箱 preload、`orbit-app://` 协议、`window.orbitSDK` 下，已具备 sidepanel / workspace / standalone 三态和 `event.sender.id` 应用身份绑定；
- **Capsule 已具备受信任分发所需的完整机制**：确定性 ZIP、Ed25519 验签、策略序号、不可变制品、种子、健康观察与回滚（`electron/capsules/*`、`server/src/modules/capsules/*`）；
- **服务端已经拆出 Core / Workshop**：Workshop 侧有 `MiniAppsModule` / `FunctionsModule` / `NakamaModule` / `EconomyModule`，适合继续承载工坊供给；
- **前端 Store 已完成域拆分**：`session` / `punch` / `hub` 三个域 Store，业务代码不再依赖聚合 facade，为后续按域提供 SDK 数据打底。

## 2. 目标与非目标

### 目标

1. **工具类扩展拥有「快路径」**：本地开发到可分享不需要走游戏审核和游戏发布流程；
2. **统一扩展模型**：用一套 manifest + surfaces + capabilities 描述工具、小游戏和官方悬浮组件，Core 只认「扩展」，不认 appId；
3. **能力而不是业务进 Core**：Core 提供通用的 surface、权限、事件、存储、更新能力；桌宠/悬浮球等降级为官方扩展包；
4. **托管分层清晰**：本地开发、工坊团队/社区、Capsule 官方渠道各自职责明确，互相不抢占；
5. **可迁移**：不要求现有工坊作品一次性重写，v1 manifest 可以通过适配器继续运行。

### 非目标

- 不开放任意 Node/原生代码扩展；所有 UI 扩展继续运行在沙箱 WebContentsView；
- 不在本期开放第三方悬浮窗/系统能力（`kind: system` 仅限签名官方扩展）；
- 不重写现有工坊游戏审核、排行榜、经济账本、云函数 FaaS；
- 不把 `lec-doc` 迁移出 Capsule，只把 Capsule 的渠道注册泛化供官方扩展复用。

## 3. 目标分层架构

```mermaid
flowchart TB
    subgraph Host["Orbit Host（Core，通用能力）"]
        Surface["Surface Manager\nworkspace / sidepanel / standalone / overlay"]
        Broker["Capability Broker\n声明校验 + 信任等级 + 用户授权"]
        Events["Event Bus\n按 capability 过滤的宿主事件"]
        Storage["Storage / Assets\n本地 KV + 受控资源协议"]
        Update["Package & Update\nWorkshop 版本 / Capsule 验签策略"]
    end

    subgraph Runtime["Extension Runtime（通用容器）"]
        Container["孤立 partition + 沙箱 Preload\nwindow.orbitSDK"]
        Registry["Extension Registry\nmanifest v2 + v1 适配器"]
    end

    subgraph Packages["扩展包"]
        Tool["tool：轻量桌面工具"]
        Game["game：小游戏"]
        System["system：官方悬浮扩展\n桌宠 / 悬浮球 / …"]
    end

    subgraph Delivery["托管与交付渠道"]
        Local["Local Dev\n目录 / dev URL / HMR"]
        Workshop["Workshop\nPostgres + RustFS + 审核/团队直发"]
        Capsule["Capsule\n签名策略 + 回滚 + 健康检查"]
    end

    Tool --> Registry
    Game --> Registry
    System --> Registry
    Registry --> Container
    Container --> Surface
    Container --> Broker
    Container --> Events
    Container --> Storage
    Local --> Registry
    Workshop --> Registry
    Capsule --> Registry
    Update --> Registry
```

核心原则：

- **Core 不出现具体扩展 appId 或业务名**：`containerManager` 里不允许再出现 `if (appId === 'orbit-desktop-pet')` / `'orbit-floating-ball'`；
- **所有特权按 capability 声明和信任等级授予**：同一个能力是否可用，由 `extension.kind + publisher trust + manifest.capabilities + 用户授权` 决定，不由 appId 决定；
- **系统扩展也是扩展包**：桌宠/悬浮球有自己的 manifest、版本、资源、非交互设置页和更新链路，只是走受信任的 Capsule 渠道。

## 4. 扩展模型

### 4.1 三类扩展包

| kind | 典型例子 | 运行形态 | 默认渠道 | 包体/流程 |
| --- | --- | --- | --- | --- |
| `tool` | JSON 格式化、时间戳转换、剪贴板历史、内部查询台、研发工具箱 | Web；默认 sidepanel，可切 workspace/standalone | 本地 / 工坊团队直发（可选公开审核） | 单 HTML 或小 ZIP；本地秒开、热更新；无 engine/排行榜/游玩记录 |
| `game` | 现有小游戏、Cocos/Unity/Godot 作品 | Web/游戏引擎；三态窗口 | 工坊公开市场（审核发布） | 现有 100 MB ZIP / GitHub Releases、云函数、Nakama、经济能力 |
| `system` | 桌宠、悬浮球、未来的桌面小部件 | 系统 overlay surface（可带非交互设置面板） | Capsule 签名渠道（仅官方/受信任签名者） | 签名制品、策略序号、回滚、健康观察；禁止从公开工坊上架 |

服务端数据表可以继续复用 `mini_apps` / `mini_app_versions`，增加 `kind`、`visibility`（`private` / `unlisted` / `public`）、`distribution`（`workshop` / `capsule`）字段；这样不引入第二套应用目录，同时能对 `system` 和公开审核做硬隔离。

### 4.2 Manifest v2 提案（向后兼容 v1）

保留 `orbit.manifest.json` 文件名与现有共享 Zod 校验入口，新增 v2 字段；v1 由适配器映射：

```jsonc
{
  "schemaVersion": 2,
  "id": "lec-json-tool",
  "name": "JSON 工具",
  "version": "0.3.0",
  "kind": "tool",
  "surfaces": ["sidepanel", "workspace", "standalone"],
  "entry": "index.html",
  "capabilities": ["user.profile", "storage.cloud", "clipboard"],
  "networkDomains": [],
  "runtime": { "crossOriginIsolated": false }
}
```

映射规则：

- v1 `type: minigame` / 非 `web` engine → `kind: game`；
- v1 `type: miniapp` → `kind: tool`（仍保留原 `type` 字段到兼容层，逐步清理）；
- v1 `window.supportedModes/defaultMode` → `surfaces`；
- v1 `permissions.scopes` → `capabilities`；
- 只有 `kind: system` 且通过签名信任校验的扩展可以声明 `overlay` 与敏感 capabilities；manifest schema 本身不再写死任何 appId。

### 4.3 Surfaces（宿主提供的界面挂载点）

| Surface | 说明 | 谁可用 |
| --- | --- | --- |
| `workspace` | 现有主区全幅容器 | tool / game |
| `sidepanel` | 右侧伴随栏，可无损弹独立窗 | tool / game |
| `standalone` | 独立窗口 | tool / game |
| `overlay` | 通用悬浮窗：尺寸/位置/拖拽/置顶/可选点击穿透/单实例策略；每个系统扩展一个独立 overlay 实例 | system |
| `settings` | 扩展自己的设置面板（由宿主设置导航按 manifest 自动挂载，不再写死 `PushBotPetCard` / `OfficialOverlayControl`） | system（phase 2 可开放 tool） |
| `commands`（规划） | 向命令面板贡献动作，无需额外窗口 | 后续 |

### 4.4 Capabilities（按声明授权，而非按 appId 硬编码）

沿用现有 `MiniAppPermissionScopeSchema` 的命名，减少客户端/服务端迁移成本，但移除按 appId 的 refine：

- 通用：`user.profile`、`storage.cloud`、`clipboard`、`cloud.functions`、`realtime.room`、`networkDomains`；
- 工具/游戏：`economy.*`；
- 系统（`system` + 受信任签名）：`window.overlay`、`attendance.punch`、`events.bot`、`pet.feed`、`reminders.schedule`；
- 新增规划：`assets.pack`（通用资源包：皮肤、图标、静态数据；桌宠皮肤不再使用专用协议）、`storage.local`（受控本地文件/缓存，落 Extension 专属目录）。

**Host 侧实现边界**：

- `CapabilityBroker` 统一校验 `manifest.capabilities` 与当前扩展的信任等级；
- 具体能力实现放 `electron/capabilities/*`（例如 `attendance.ts`、`bot.ts`、`pet.ts`），由 `CapabilityBroker` 注册和路由，不再把业务判断塞进 `containerManager`；
- SDK 统一暴露 `window.orbitSDK.overlay`、`events.on(...)`、`capabilities.invoke(name, input)` / 分域 `orbitSDK.attendance.*`，但权限检查与事件过滤都在 broker。

### 4.5 Host Events

将现在 `containerManager` 中按 appId 手写的 `send` 替换为按 capability 订阅的通用事件总线：

| 事件 | 需要 capability | 说明 |
| --- | --- | --- |
| `theme.changed` / `mode.changed` / `locale.changed` | 无 | 所有扩展可订阅 |
| `wallet.changed` | `pet.feed` 或 `economy.read` | 钱包/乐币变动；桌宠投喂后刷新余额 |
| `attendance.changed` | `attendance.punch` | 签到/签退/网络状态变化；悬浮球更新摘要 |
| `bot.message` | `events.bot` | 推送 Bot 事件 |
| `extension.surface.changed` | 无 | 宿主窗口/前台状态变化 |

## 5. 托管与交付分层

### 5.1 三条渠道的职责

| 渠道 | 存储 | 发布流程 | 更新/回滚 | 适用对象 |
| --- | --- | --- | --- | --- |
| **Local Dev** | 本地目录 / localhost dev URL | 无审核；manifest 本地校验；`orbit dev` 监听文件变更并热刷新容器 | 直接重载 | 开发者个人调试快速迭代 |
| **Workshop 团队直发** | `lec-orbit-server` PostgreSQL + RustFS（可复用 GitHub Releases） | `kind: tool` 默认 `private/unlisted`：签名包校验 + 静态扫描 + SHA256，直接生成可用版本；不经过队长人工审核 | 可选择新版本，客户端重验 SHA | 工作室内部工具、原型、非游戏应用 |
| **Workshop 公开市场** | 同上 | 现有上传/审核/上架流程；公开作品进入目录、排行、游戏统计 | 审核发布 `activeVersion` | 公开小游戏、公开工具 |
| **Capsule 官方渠道** | 服务端 Capsule 模块 + 不可变制品桶 | 离线签名策略 + 种子；按渠道独立验签、策略序号、回滚、健康观察 | 后台轮询策略，健康失败自动回退 | 官方 system 扩展、现有 `lec-doc` |

### 5.2 「工具要快」的具体路径

1. **0 配置起步**：`orbit dev ./my-tool`（或从模板初始化）识别目录下 `orbit.manifest.json`，缺失时根据 `index.html` 生成最小 `tool` manifest；
2. **本地即改即生效**：复用现有 `local-dir` / `dev-url` 容器挂载和 watch 机制，文件变化只刷新该扩展 partition，不动主窗口；开发工具不需要打 ZIP、不需要上传 RustFS；
3. **团队分享**：`orbit publish --team` 上传小包（可复用 GitHub Releases 或 RustFS），服务端按 `kind: tool` 执行静态校验并直接返回 install URL / appId；同事在工坊「工具」标签或命令面板粘贴/搜索即可打开；
4. **需要公开时再走审核**：同一版本从 unlisted 提交 public review，不要求重传或改造包；
5. **工坊 UI 分层**：目录增加「工具」视图，卡片不展示 engine/在线人数/排行榜等游戏字段，避免工具被游戏化包装淹没。

### 5.3 Capsule 泛化为官方扩展渠道

现有 `electron/capsules/*` 是按固定渠道配置实例化的，不需要重写验证/安装/回滚逻辑，只需把「渠道」抽象成注册表：

- `CapsuleChannelConfig` 增加扩展元数据：`kind: 'system'`、`entry`、`manifestPath`、`surface`、`bridge` 类型、是否允许 seed/远程策略；
- 一个新官方扩展 = 一个 Capsule channel + 发布密钥策略 + 客户端 channel 注册项（可放在 `resources/` 种子或构建配置），不再新增 Core appId 分支；
- `lec-doc` 继续作为 `bundle` 型 capsule 渠道运行；桌宠/悬浮球作为 `extension` 型 capsule 渠道运行；
- 旧的 `officialOverlay.ts` 白名单和 `overlay-release` 接口在过渡期保留，迁移完成后由 Capsule 验签替代。

## 6. 案例：桌宠（Desktop Pet）如何变成普通系统扩展

### 6.1 目标形态

桌宠不再是 Core 里的 `OfficialPet` + `petPackManager` + `orbit-pet://` 特判，而是一个通过 Capsule 分发的 `kind: system` 扩展包：

```jsonc
{
  "schemaVersion": 2,
  "id": "orbit-desktop-pet",
  "name": "Orbit 桌宠",
  "version": "2.0.0",
  "kind": "system",
  "distribution": "capsule",
  "surfaces": ["overlay", "settings"],
  "capabilities": [
    "user.profile",
    "window.overlay",
    "events.bot",
    "pet.feed",
    "assets.pack"
  ],
  "overlay": {
    "defaultWidth": 180,
    "defaultHeight": 180,
    "draggable": true,
    "clickThrough": false,
    "rememberPosition": true
  }
}
```

### 6.2 能力映射

| 现有逻辑 | 迁移后归属 |
| --- | --- |
| overlay 窗口创建、尺寸、拖拽、位置记忆、透明背景 | 通用 `Surface Manager` 的 `overlay` surface，不再认 appId |
| `orbit-pet://` 皮肤脚本协议、`petPackManager` 皮肤包解析 | 扩展自己的资源通过通用 `assets.pack` / 扩展包内资源加载；或作为扩展内可切换的内容由扩展自己管理，Core 不解析 pet.json |
| 桌宠投喂 `getPetProfile` / `feedPet`、确认弹窗、钱包事件 | 桌宠扩展 UI 负责交互；受信任的能力实现放 `electron/capabilities/pet.ts`（或直接走服务端 `/api/v1/bot/pet/*` 的能力路由），通过 `CapabilityBroker` 校验 `pet.feed`，不再写进 `containerManager` |
| Bot 消息 | `Event Bus` 的 `bot.message` 事件，按 `events.bot` capability 订阅 |
| 设置入口、投喂卡片、皮肤切换 | 扩展自己的 `settings` surface；宿主设置页只按 manifest 挂载扩展卡片，不再写死 `PushBotPetCard` / `OfficialOverlayControl` 的桌宠分支 |
| 版本升级、启动失败回退、皮肤/脚本完整性 | Capsule 渠道验签 + 策略序号 + 健康检查回滚；发布走 Capsule 签名流程，不再走 `overlay-release` appId 白名单 |
| `miniAppPreload` 的 `pet.*` SDK | 保留为通用 SDK 的 `capabilities.pet.*` 模块或扩展专用 client，由 broker 检查 capability；不再在预加载里按 appId 分支 |

### 6.3 悬浮球同理

悬浮球是同一模型更简单的验证对象：

- 使用通用 `overlay` surface + `attendance.punch` / `reminders.schedule` / `window.overlay` capabilities；
- 考勤摘要/刷新/签到签退放 `electron/capabilities/attendance.ts` 能力提供者，悬浮球扩展只负责展示和调用；
- 不再需要 `OfficialFloating` 业务类和 `containerManager` 里的 `orbit-floating-ball` 刷新分支；
- 可先迁移悬浮球作为 `system` 扩展的试点，再迁移逻辑更复杂的桌宠。

## 7. 迁移路线

### Phase 0：契约与守卫（本设计分支）

- 固化 manifest v2 字段、capability 列表、信任等级矩阵；
- 在 `structuralSplitGuards` / 架构守卫中增加红线：`electron/miniapp/containerManager`、`src/shared/miniapp.ts` 不得新增具体官方 appId 业务特判；
- 盘点现有两个官方悬浮应用依赖的 SDK 方法与服务端接口。

### Phase 1：通用 overlay + 能力代理

- 实现通用 `overlay` surface、overlay 几何/拖拽/点击穿透/位置持久化；
- 引入 `ExtensionRegistry`（v2 manifest + v1 adapter）和 `CapabilityBroker`；
- 新增 `electron/capabilities/*` 能力提供者与通用事件总线；
- 保持现有桌宠/悬浮球可运行，但新代码不再依赖 appId 特判。

### Phase 2：悬浮球 / 桌宠迁移到 system 扩展

- 先把悬浮球改造成 Capsule `system` 扩展并走通签名发布/回滚；
- 再把桌宠的 UI、皮肤、投喂迁移到扩展与 `pet` capability；移除 `officialPet.ts`、`officialFloating.ts`、`petPackManager.ts`、`orbit-pet://` 在 Core 的专用分支；
- 设置页改为按扩展 manifest 渲染通用系统扩展卡片；
- 服务端统一 overlay 发布到 Capsule 策略（旧 `overlay-release` 仅在灰度期兼容）。

### Phase 3：工具快路径与托管

- 服务端 `mini_apps` 增加 `kind/visibility/distribution`，支持 `tool` 的团队 unlisted 直发与可选公开审核；
- 客户端工坊增加「工具」分区和轻量发布/安装流；
- 补充本地 `orbit dev` 的 watch/热刷新与模板脚手架；
- 观察指标：工具从本地改动到同事可打开的步骤数、安装耗时、工具目录占比；不以游戏审核标准处理内部工具。

### Phase 4：收口

- 清理 manifest v1 适配器中不再需要的字段；
- 评估是否开放第三方经过审核的 `overlay` capability（默认仍拒绝）；
- 将 `lec-doc` 之外的官方能力逐步统一到 Capsule 渠道注册表。

## 8. 需要确认的设计决策

1. **`tool` 是否独立成 `kind`**：建议独立，服务端复用表但不复用游戏审核/展示字段；如果希望最小改动，也可以先用 `miniapp` + `visibility=unlisted` 过渡。
2. **团队直发是否需要审核**：建议 `private/unlisted` 只做静态安全校验 + 包摘要，不走人工审核；进入公开目录才需要审核（但 `system` 永远不走公开工坊审核）。
3. **系统扩展是否允许第三方**：建议一期只允许签名官方扩展使用 `overlay` 与敏感 capability；之后若要开放，必须单独做权限审批/签名/用户显式授权设计。
4. **桌宠的皮肤/脚本资源是否继续独立打包**：建议优先做通用 `assets.pack` 能力，不再为 pet 保留专用协议；若短期需要保留，也应作为 system 扩展包内部数据结构，不进入 Core 窗口管理分支。

## 9. 验收标准（建议）

- `electron/miniapp/containerManager*` 与 `src/shared/miniapp.ts` 中不再出现 `orbit-desktop-pet` / `orbit-floating-ball` 业务分支；
- 新增一个官方悬浮扩展只需新增一个 Capsule channel 配置和签名制品，不改 Core 代码；
- 一个工具能在本地目录启动，修改文件后自动刷新，并可在不经过人工审核的情况下发给同事打开；
- `system` 扩展无法通过公开工坊上传/启动；所有 capability 调用都能在测试中验证被拒绝/授权的路径；
- 前端、服务端、文档对同一份 manifest v2/capability 定义保持唯一来源。
