# Orbit 开放桌宠形象包规范（`pet.json` v1）

任何同学都可以通过一个包含 `pet.json` 和若干图片的文件夹（或 `.zip` 压缩包），为自己的 Orbit 推送桌宠换上喜欢的形象、气泡配色与乐币投喂台词。

## 1. 目录结构

```text
my-pet-pack/
├── pet.json
└── assets/
    ├── idle.webp        # 必填：待机状态（支持 PNG / JPG / GIF / WebP）
    ├── talking.webp     # 可选：收到推送说话时
    ├── eating.webp      # 可选：投喂乐币吃东西时
    ├── happy.webp       # 可选：开心 / 成功推送 / 零食投喂
    ├── excited.gif      # 可选：兴奋 / 便当投喂
    ├── dizzy.webp       # 可选：摔晕
    ├── celebrate.webp   # 可选：大餐投喂 / 升级庆祝
    ├── alert.gif        # 可选：告警 / 报错推送
    └── sleep.webp       # 可选：安静休息态
```

> 缺省容错：你只需要提供 **`idle`** 一张图即可导入使用；未提供的状态会自动回退到 `idle`。

## 2. `pet.json` 清单字段

```json
{
  "manifestVersion": 1,
  "id": "my-custom-pet",
  "name": "我的专属桌宠",
  "author": "你的昵称",
  "version": "1.0.0",
  "description": "简短介绍",
  "type": "sprite",
  "size": { "width": 120, "height": 120 },
  "anchor": { "bubbleOffsetY": -10 },
  "states": {
    "idle": "assets/idle.webp",
    "talking": "assets/talking.webp",
    "eating": "assets/eating.webp",
    "happy": "assets/happy.webp",
    "excited": "assets/excited.gif",
    "dizzy": "assets/dizzy.webp",
    "celebrate": "assets/celebrate.webp",
    "alert": "assets/alert.gif",
    "sleep": "assets/sleep.webp"
  },
  "bubbleTheme": {
    "light": { "bg": "#ffffff", "text": "#1f2328", "border": "#d0d7de" },
    "dark": { "bg": "#1b2029", "text": "#f0f6fc", "border": "#384152" }
  },
  "dialogues": {
    "greeting": ["上线啦，有新消息我第一时间提醒你~"],
    "idle": ["点我可以喂乐币小零食哦~"],
    "feed": {
      "snack": ["咔嚓咔嚓，能量小饼干真好吃！"],
      "bento": ["哇塞，豪华便当！亲密度大涨~"],
      "feast": ["满汉全席！！你是最棒的饲养员 ✨"]
    },
    "levelUp": ["叮咚！升级成功，继续陪你冲刺 ✨"]
  }
}
```

## 3. 导入与安全限制

- 在 Orbit **设置 → 推送 Bot 与桌宠 → 桌宠外观** 点击「导入形象包」，选择 `.zip` 压缩包或 `pet.json` 文件即可安装。
- 安全边界：单包压缩体积 ≤ 20 MB、解压总大小 ≤ 40 MB、文件数 ≤ 120、单张位图 ≤ 3 MB、单个文本或代码文件 ≤ 1 MB；自动拦截路径穿越（`..`）、符号链接与伪造图片扩展名；`orbit-default` 为系统保留 ID。

## 4. 动态沙箱与帧消息

在清单中设置 `"type": "sandbox"` 和 `"entry": "index.html"`。入口相对包根目录，必须是存在的 HTML 文件。保留 `states.idle` 位图作为设置页预览。省略入口时使用精灵图片，有入口但路径无效时拒绝导入。

可随包提供 HTML、JS、MJS、CSS、JSON、SVG 和 PNG、JPG、JPEG、GIF、WebP。SVG 按文本限额处理。请将 Canvas、Spine 或 Live2D 所需运行库与模型数据打包为这些受支持的格式。不能直接加载单独的 WASM 或二进制模型文件。

入口运行在 `<iframe sandbox="allow-scripts">` 内，地址为 `orbit-pet://pack/<id>/<entry>`。文档来源不透明，不能访问父页面 DOM、Node 或 Electron。使用相对路径加载同包资源，例如 `fetch('./model.json')`。若要读取 Canvas 像素，在设置图片 src 前指定 `image.crossOrigin = 'anonymous'`。协议返回 `Access-Control-Allow-Origin: *`。不支持外部 HTTP、HTTPS 请求或 CDN。宿主负责点击、拖动、气泡和喂食，动画只负责绘制。

窗口可见时，宿主通过 `postMessage` 推送以下对象，目标速率为每秒 60 帧。按时间戳差值推进动画，隐藏或卡顿后可能跳帧。

```ts
interface DesktopPetSandboxFrame {
  type: 'orbit:pet:frame';
  mood: 'idle' | 'talking' | 'eating' | 'happy' | 'excited' | 'alert' | 'sleep' | 'celebrate' | 'dizzy';
  action: 'none' | 'nibble' | 'jump' | 'spin' | 'walk' | 'run' | 'sit' | 'wave' | 'pet' | 'dizzy' | 'drag' | 'land';
  facing: 1 | -1;       // 右、左
  walkPhase: number;    // 弧度，散步每秒增加 9.2，小跑每秒增加 12.5
  velocityX: number;    // CSS px/s，向右为正
  velocityY: number;    // CSS px/s，向上为正
  dragging: boolean;
  gazeX: number;        // -1 到 1，向右为正
  gazeY: number;        // -1 到 1，向下为正
  theme: 'light' | 'dark';
  speaking: boolean;    // 气泡正在显示
  timestamp: number;    // 宿主页面单调时钟，毫秒
}
```

以下示例可以直接保存为 `index.html`。动作会连续多帧出现，单次播放的动画应在动作变化时启动。宿主已移动角色，包内只需要绘制局部姿态。

```html
<style>body { margin: 0; overflow: hidden } canvas { width: 100vw; height: 100vh }</style>
<canvas width="240" height="240"></canvas>
<script>
const ctx = document.querySelector('canvas').getContext('2d')
window.addEventListener('message', ({ source, data: f }) => {
  if (source !== parent || f?.type !== 'orbit:pet:frame') return
  const dark = f.theme === 'dark'
  ctx.clearRect(0, 0, 240, 240)
  ctx.fillStyle = dark ? 'white' : 'black'
  ctx.beginPath()
  ctx.arc(120, 126, 102, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = dark ? 'black' : 'white'
  for (const x of [80, 144]) ctx.fillRect(x + f.gazeX * 16, 98 + f.gazeY * 12, 16, 30)
  if (f.speaking) ctx.fillRect(104, 156, 32, 8 + 5 * Math.sin(f.timestamp / 70))
})
</script>
```
