# 安全沙箱与权限边界

Orbit 客户端保存着工作室成员的 **LecSSO 刷新令牌、全机免密授权能力与本地密钥库**。为了既让成员自由创作、又守住平台安全底线，工坊容器对所有小程序与小游戏强制实施多层隔离。

## 五层安全防线

### 1. 独立存储分区（Session Partition）
- Orbit 主工作台与 LecDoc 使用共享分区 `persist:lec-orbit`。
- **每个工坊应用强制运行在独占分区 `persist:orbit-app-<appId>`**。
- 应用内的 `localStorage`、`IndexedDB`、Cache Storage 与 Cookie 相互完全隔离，且**永远无法读取** Orbit / LecSSO / LecDoc / LecPunch 的任何会话 Cookie。

### 2. 最小权限沙箱 Preload
- 所有容器视图固定开启：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true`。
- 仅注入极简 `miniAppPreload.js`，只暴露白名单 `window.orbitSDK`。
- 主进程在响应所有 `orbit:sdk:*` IPC 时，**不信任渲染层传参**，而是直接通过 `event.sender.id` 反查真实绑定的 `appId`，彻底杜绝跨应用伪造身份读写他人云存档。

### 3. 声明式权限校验
- 敏感能力必须在 `orbit.manifest.json` 的 `permissions.scopes` 中显式声明：
  - `user.profile`：读取当前成员脱敏档案（仅 `userId / username / displayName / avatar / isAdmin`，绝不下发任何主 Access Token）。
  - `storage.cloud`：读写当前应用专属的云端 KV 存档。
  - `clipboard`：写入系统剪贴板。
  - `economy.*`：查询乐币/打卡时长余额（`economy.read`）、发起受控对赌（`economy.wager.coin` / `economy.wager.punch`）、打赏（`economy.tip`）或应用内乐币消费销毁（`economy.spend`），敏感扣款均由主进程弹出原生二次确认框。
- **内置 Nakama 多人联机安全隔离**：`multiplayer.getNakamaSession()` 由 Orbit 服务端使用集群内网私有 `Server Key` 代签短期 Nakama JWT，小游戏前端永远无法触碰主认证 Token 或 Nakama 服务端密钥。
- **敏感能力需扩展描述符与当前账号授权**：`window.overlay`、`attendance.punch`、`events.bot`、`pet.feed`、`reminders.schedule` 仅允许满足 `extension` 描述符（独占 `overlay` 窗口模式且非 `local` 信任）、经审核上架并由当前账号明确授权的扩展使用；普通工具、小游戏与本地开发扩展即使声明也会在清单校验或挂载前被拒绝，未授权调用会被拦截。授权按账号隔离，撤销、禁用或卸载立即生效。详见 [扩展模型与工具发布](/guide/extensions)。
- 浏览器硬件权限默认只放行游戏必需的 `pointerLock` 与 `fullscreen`，默认拒绝摄像头、麦克风与精确地理位置请求。

### 4. 内容安全策略（CSP）与外域拦截
`orbit-app://<appId>/` 文档默认注入以下引擎友好的严格 CSP：

```http
default-src 'self' data: blob:;
script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:;
worker-src 'self' blob:;
style-src 'self' 'unsafe-inline' blob:;
img-src 'self' data: blob: https:;
media-src 'self' data: blob:;
font-src 'self' data: blob:;
connect-src 'self' data: blob: <manifest.permissions.networkDomains>;
object-src 'none';
base-uri 'self';
```

::: warning 注意外部网络请求与 Nakama 联机
如果你的小程序或小游戏需要通过 `fetch` 或 `WebSocket` 请求外部接口，必须把目标域名登记在 `permissions.networkDomains` 中（容器会自动同时放行该域名的 `https://` 与 `wss://` 连接），否则会被浏览器 CSP 拦截！
- 使用内置 **Nakama 多人联机 BaaS** 时，请添加 `"orbit.lecspace.top"`；
- 审核上架时队长会核对声明的外域清单。
:::

### 5. 导航与外链安全
- 容器内禁止顶层导航跳出 `orbit-app://<appId>` 源（防止恶意重定向钓鱼页）。
- 点击 `<a target="_blank">` 或调用 `window.open()` 时，Orbit 会拦截并统一交由系统默认浏览器打开。

## 云函数（FaaS）运行时边界

- 云函数 User Worker 运行在独立 V8 Isolate 中，内存上限 64 MB；平台能力只能通过 `ctx` 访问。
- 运行时 Pod 不再注入长效 `ORBIT_INTERNAL_TOKEN`：服务端为每次调用签发绑定 `appId / versionId / fnName` 的 20s/70s 短期上下文令牌，运行时凭该令牌向服务端校验调用、拉取函数包，User Worker 也凭同一短期令牌回连桥接接口。
- 普通请求与流式请求使用独立并发池并限制单应用上限（普通全局 16 / 单应用 4，流式全局 8 / 单应用 2），流式响应结束、取消或出错时立即释放配额；运行时 Deployment 保持 2 副本、单副本 1.5 GiB 内存上限（覆盖 16 个 64 MiB Isolate 并发与运行时开销）并设置 70s 优雅退出时间。
- 云函数目录中的 `.wasm` 仅作为纯计算模块加载；上传期静态扫描仍会拦截危险系统调用，运行时封锁 User Worker 的全局 `fetch` / `WebSocket`，外网请求只能通过声明了 `permissions.networkDomains` 白名单的 `ctx.fetch` 发出；生产环境须通过 `server/k8s/verify-network-policy.sh` 验证 `orbit-fn-runtime-isolation` 的内核级出网隔离实际生效。
- 客户端工坊已安装构建目录默认执行 2 GiB 磁盘配额与基于 `lastOpenedAt` 的自动 LRU 淘汰，正在运行或安装中的应用不会被清理，崩溃遗留的孤儿构建目录也会在安装后自动回收。

## 跨源隔离（COOP / COEP）与 `SharedArrayBuffer`

Godot 4 多线程 Web 导出与 Unity WebAssembly Threads 强依赖浏览器的 `SharedArrayBuffer`。根据 Chromium 安全规范，只有满足 `window.crossOriginIsolated === true` 才允许使用。

在 `orbit.manifest.json` 中开启：

```json
"runtime": {
  "crossOriginIsolated": true,
  "isolationPolicy": "credentialless"
}
```

Orbit 协议层会自动附加以下响应头：
- `Cross-Origin-Opener-Policy: same-origin`
- `Cross-Origin-Embedder-Policy: credentialless`（或你指定的 `require-corp`）
- `Cross-Origin-Resource-Policy: same-origin`

::: tip 为什么推荐 `credentialless` 而非 `require-corp`？
`require-corp` 要求页面加载的**每一张外部图片**（例如成员的 LecSSO 头像 URL）都带有 `Cross-Origin-Resource-Policy: cross-origin` 响应头，否则图片会加载失败；而 Chromium 96+ 原生支持的 `credentialless` 在**同样完整开启 `SharedArrayBuffer`** 的前提下，能自动以无凭据模式放行第三方头像与静态图，兼容性好得多。
:::
