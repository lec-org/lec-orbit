# 三态窗口与无损切换

Orbit 工坊最核心的体验设计是 **「应用声明默认形态 + 用户自由无损互切」**。无论小程序还是小游戏，都可以在以下三种形态之间无缝流转：

| 形态 | 典型尺寸 | 最佳适用场景 | 生命周期特点 |
| --- | --- | --- | --- |
| **右侧伴随栏（`sidepanel`）** | 宽 `320~640px`（默认 `400px`），高随主窗 | 手机比例小程序、番茄钟、翻译、研发工具箱、竖屏休闲小游戏 | 固定在 Orbit 主窗最右侧，切换左侧「今日专注 / 团队文档 / 通知中心」时**持续存活不中断** |
| **主区全幅（`workspace`）** | 占满主窗内容区 | 算法可视化、复杂表单、调试面板、团队协作看板 | 类似内嵌 LecDoc 的沉浸体验，适合大视野交互 |
| **独立窗口（`standalone`）** | 按 `window.width × height` 初始化，可全屏 | 横屏 / 3D 小游戏（Cocos / Unity / Godot）、需拖到副屏多开的工具 | 独立 `BrowserWindow` + 38px 液态玻璃顶栏，支持全屏与同时多开多个独立窗口 |

> 除以上三态外，扩展还可使用独占的 `overlay` 悬浮窗形态（详见下文「悬浮扩展（overlay）」）；普通小程序与小游戏只能在三态间切换。

## 无损切换是如何实现的？

在 Electron 40 底层，同一应用在 `sidepanel`、`workspace` 和 `standalone` 下使用的是**同一个 `WebContentsView` 实例**。当用户点击顶栏「弹出独立窗」或「贴回右侧」时：

1. 主进程把该 `WebContentsView` 从旧窗口的 `contentView` 摘下，直接挂入新宿主的 `contentView`；
2. 仅触发标准的 `window.resize` 事件，并向应用推送 `orbitSDK.env.onModeChange(nextMode)`；
3. **不刷新页面、不重新加载 WASM / 纹理、不丢失当前关卡进度或表单输入**；
4. 自动按 `appId` 记住用户的个人形态偏好与右侧栏拖拽宽度。

## 开发者适配最佳实践

### 1. 监听形态变化微调布局

如果你的小程序同时支持 `sidepanel`（窄屏）和 `workspace`（宽屏），建议同时利用 **CSS 响应式断点** 和 **`onModeChange`** 回调：

```ts
import { getOrbitSDK } from './orbit-sdk';

const sdk = getOrbitSDK();

function applyLayout(mode: 'sidepanel' | 'workspace' | 'standalone') {
  document.documentElement.dataset.orbitMode = mode;
}

sdk.env.getInfo().then((info) => applyLayout(info.mode));
sdk.env.onModeChange(applyLayout);
```

### 2. 游戏画布必须响应 `resize`

小游戏从 `1280×720` 独立窗口切到 `420px` 右侧栏（或进入全屏）时，视口宽高会瞬间变化：
- **Canvas / Three.js**：监听 `window.addEventListener('resize', ...)` 重算 `canvas.width/height` 与 `devicePixelRatio`。
- **Cocos / Unity / Godot**：确保工程启用了自适应缩放策略（例如 Godot 的 `Stretch Mode: canvas_items` + `Aspect: keep`，Cocos 的 `Fit Width / Fit Height` 或 `Show All`）。

### 3. 限制不支持的形态

如果一款重型横屏 3D FPS 游戏在 `400px` 窄侧栏里完全没法操作，可在 `orbit.manifest.json` 中显式收窄 `supportedModes`：

```json
"window": {
  "defaultMode": "standalone",
  "supportedModes": ["standalone", "workspace"],
  "width": 1280,
  "height": 720
}
```

配置后，Orbit 界面上将自动隐藏该应用的「贴回右侧」入口。

### 4. 处理最小化暂停（省电护航）

当用户最小化独立游戏窗口时，Orbit 会自动触发 `lifecycle.onPause`，恢复时触发 `lifecycle.onResume`。建议在游戏主循环中接入暂停逻辑与静音：

```ts
sdk.lifecycle.onPause(() => {
  gameLoop.pause();
  audioEngine.muteAll();
});

sdk.lifecycle.onResume(() => {
  gameLoop.resume();
  audioEngine.unmuteAll();
});
```

## 悬浮扩展（overlay）

`overlay` 是扩展独占的窗口形态：任何通过审核上架、由用户按需安装并授权的扩展都可以使用，不再按固定 `appId` 或官方身份区分。清单必须同时声明 `window.defaultMode: "overlay"`、`window.supportedModes: ["overlay"]` 和 `permissions.scopes` 中的 `window.overlay`。宽高均为 48 至 640 的整数。

启动时需要联网核对当前已上架正式版本的 SHA-256。开发 URL、本地目录、旧版本及普通窗口切换不能进入此模式。首次接入 overlay 时，先部署支持此模式的服务端，并使用兼容宿主验收；不支持 overlay 的旧客户端不能启动这类扩展。宿主版本还需满足清单中的 `runtime.minOrbitVersion`。

通过 `orbitSDK.overlay` 调用 `startDrag()`、`endDrag()`、`snapToEdge()`、`setClickThrough(boolean)` 和 `resize(width, height)`。指针取消时也要结束拖动。应用应提供键盘可用的关闭入口。扩展能力边界、审核与按账号授权见 [扩展模型与工具发布](/guide/extensions)。

## 安装和管理扩展

登录后，可从工坊的「扩展」分区打开扩展，或在设置页「扩展管理」统一管理已安装扩展；未安装扩展时该页面显示空状态，不渲染固定的桌宠/悬浮球卡片。首次打开或安装带敏感能力的扩展前会展示能力清单，当前账号确认授权后才会继续安装/启动。管理入口只选择已上架、通过审核的正式版本；检测到新版本后，需要先停止运行中的应用，再更新启动。关闭窗口不会卸载扩展。扩展管理支持启用、禁用、查看/授权/撤销权限与卸载：禁用会关闭运行实例并取消进行中的安装；卸载会移除本机安装包并清理本机该应用的偏好与本地缓存（含授权与启停状态），若扩展支持提醒能力则相关提醒失效。

扩展包由这台设备的账号共享，卸载前需要确认。离线时可以停止和卸载，启动仍需联网核验。管理员需要回滚时，在工坊将当前版本切回已审核且与宿主兼容的正式版本；设置页按版本和 SHA-256 判断是否需要更新，版本号降低也能切回。新包安装提交前验证实际清单、最低宿主版本和上架摘要。校验失败保留原安装文件，旧版若已下架则无法启动。

## 旧版内置组件的迁移说明

旧版客户端曾内置桌宠、悬浮球及健康提醒计时器；新版已移除内置实现。请从工坊「扩展」分区按需安装对应的桌宠/悬浮球示例扩展（由 `example-extensions/` 构建并审核上架）。旧版健康偏好只能手动导入，保存偏好不会启动提醒。请在悬浮球扩展中分别设置喝水和活动提醒。取消提醒或卸载扩展后没有内置回退。

## 桌宠示例扩展

在仓库根目录运行 `python example-extensions/build.py desktop-pet`，产物为 `example-extensions/dist/orbit-desktop-pet.lecapp`。这是一份普通示例扩展包，需经审核发布后从工坊安装并授权，不是预装或官方扩展。拖动标题移动，点击贴边或收起，按 Esc 关闭。关闭后不会启动旧版桌宠。

此包复用精灵动画，支持读取档案、刷新余额与投喂。只有满足 `overlay + pet.feed` 描述符条件、经审核上架且当前账号已授权 `pet.feed` 的扩展才能使用投喂能力；每次消费仍经宿主原生确认并提交给原有金币服务。同一会话内，未确认结果的投喂按账号和食物复用请求键。重启后请先核对余额。

在「皮肤」中可导入单张图片、宠物包 ZIP 或包含 `pet.json` 的文件夹。优先读取根目录清单；若清单在多个并列子目录中，请单独选择一个宠物包。导入脚本包时，桌宠扩展只保存状态图片和台词等展示数据，不保存或运行 HTML、脚本和 SVG。已安装在本机的旧版脚本包可通过「选择旧版皮肤」导入图片，再选择「本次启用旧版交互脚本」并确认。宿主只提供当前选中包的内存快照。隔离子帧仅接收动画状态，不提供 Orbit SDK。重载、切号或更换皮肤后需重新授权。

皮肤和当前选择按账号保存在本机。点击「选择旧版皮肤」，从本机已安装的包中选择并确认。升级前使用默认精灵也可以逐个导入。复制会保留原始文件，且不会覆盖当前账号下的同 ID 皮肤。

扩展声明 `events.bot` 并经审核、当前账号授权后，用户点击「气泡」并通过原生确认，才会在本次运行期间收到非静默机器人消息摘要。消息只含标题、最多 120 字的摘要、级别和情绪。重新加载或切换账号后需要再次授权。收起时显示未读标记，展开后按顺序显示，点击气泡跳到下一条。

## 悬浮球示例扩展

运行 `python example-extensions/build.py floating-ball` 生成 `example-extensions/dist/orbit-floating-ball.lecapp`。这同样是一份普通示例扩展包，审核上架后从工坊安装并授权。收到考勤摘要后可确认签到或签退，沿用主窗口的考勤校验。按 Esc 关闭窗口，已设置的提醒仍可通过系统通知送达。

喝水和活动提醒需要手动设置，扩展需具备 `overlay` 描述符并获当前账号 `reminders.schedule` 授权。收起或关闭悬浮球后由系统通知接替，停止提醒请先选择「取消」再点击对应项目。取消或卸载后不会恢复内置提醒。选择「外观」切换明暗主题和贴边自动隐藏。贴边并收起后移开鼠标，保留边缘把手。选择「健康记录」记录饮水或起身、撤销上次操作或调整目标。首次记录前可在「调整目标与间隔」中读取本机旧版偏好，核对后保存。旧统计没有账号信息，保留在原位置。记录按本地日期重置，更改间隔后需重新设置对应提醒。

喝水和活动提醒需要手动设置。收起或关闭悬浮球后由系统通知接替，停止提醒请先选择「取消」再点击对应项目。取消或卸载后不会恢复内置提醒。选择「外观」切换明暗主题和贴边自动隐藏。贴边并收起后移开鼠标，保留边缘把手。选择「健康记录」记录饮水或起身、撤销上次操作或调整目标。首次记录前可在「调整目标与间隔」中读取本机旧版偏好，核对后保存。旧统计没有账号信息，保留在原位置。记录按本地日期重置，更改间隔后需重新设置对应提醒。
