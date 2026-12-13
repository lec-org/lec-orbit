---
name: orbit-push-bot
description: 向你的 Orbit 桌面端推送实时消息并驱动桌宠冒泡播报。当用户说“任务完成后通知我”“推一条消息到 Orbit”“发 Orbit 提醒”或在长任务/构建/训练结束需要桌面端主动提醒时使用。
---

# Orbit 个人消息推送 Bot Skill

本 Skill 允许 AI Agent 或本地脚本通过 Orbit 官方个人 Bot Webhook，向**你自己的 Orbit 桌面端**发送实时推送消息。
消息会同时：
1. 持久化落入你的 Orbit「收件箱 → 推送 Bot」频道（离线不丢）；
2. 在线时毫秒级弹出原生系统通知 / 应用内 Toast；
3. 如果你开启了 Orbit **推送桌宠**，桌宠会切换对应表情并在头顶冒出打字机气泡播报。

## 前置配置（仅需一次）

1. 打开 Orbit 桌面端 → **设置** → **推送 Bot 与桌宠** → 点击 **新建 Bot**，复制生成的 `obot_...` Token。
2. 将 Token 写入环境变量（切勿提交到 Git 仓库）：

```bash
# macOS / Linux
export ORBIT_BOT_TOKEN="obot_你的个人令牌"
# 可选：默认为 https://orbit.lecspace.top
export ORBIT_API_BASE="https://orbit.lecspace.top"
```

```powershell
# Windows PowerShell（永久写入用户环境变量）
[Environment]::SetEnvironmentVariable("ORBIT_BOT_TOKEN", "obot_你的个人令牌", "User")
```

## 推送命令（零依赖 Node / Bun 脚本）

直接运行随 Skill 附带的 `scripts/orbit-push.mjs`：

```bash
node scripts/orbit-push.mjs \
  --title "单测与构建完成" \
  --body "525/525 全部通过，耗时 18 秒。" \
  --level success \
  --mood happy \
  --bubble "单测全绿啦！快来看看~" \
  --url "https://github.com/lec-org/lec-orbit"
```

### 参数说明

| 参数 | 必填 | 默认值 | 说明 |
|---|---|---|---|
| `--title` | 是 | — | 通知标题（1～100 字） |
| `--body` | 否 | `""` | 详细正文（最多 2000 字，纯文本） |
| `--level` | 否 | `info` | 级别：`info` \| `success` \| `warning` \| `error` |
| `--mood` | 否 | 随 `level` 自动映射 | 桌宠表情：`idle` \| `talking` \| `happy` \| `excited` \| `alert` \| `sleep` \| `celebrate` |
| `--bubble` | 否 | 自动取标题 | 桌宠头顶气泡短句（最多 120 字） |
| `--url` | 否 | — | 可选跳转链接（**仅允许 `https://`**） |
| `--silent` | 否 | `false` | 传入该标志时静默入收件箱，不弹系统窗/桌宠打扰 |

## 直接 HTTP 调用（适合 Python / CI / curl）

```bash
curl -X POST "${ORBIT_API_BASE:-https://orbit.lecspace.top}/api/v1/bot/push" \
  -H "Authorization: Bearer ${ORBIT_BOT_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "训练任务完成",
    "body": "Epoch 50 val_acc=94.2%",
    "level": "success",
    "bubbleText": "模型训完啦，准确率 94.2%！"
  }'
```

## 安全与限流说明

- 每个个人 Bot Token 服务端严格绑定创建者本人，**无法向他人发送消息**。
- 单个 Token 限流 **20 次/分钟**；如需静默归档日志请加 `--silent`。
- 若 Token 泄露，直接在 Orbit 设置页一键吊销即可立即失效。
