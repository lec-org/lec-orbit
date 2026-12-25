# 差分测试（Differential Testing）

God File 拆分期间用于保证「拆分前后行为完全一致」的安全网。

## 原理

- **基准 commit**：`24707b1`（`release/v0.2.11` 合并进 `main` 后的提交）
- **legacy oracle**：`legacy/*.legacy.ts` 是基准 commit 上旧实现的快照（由 `scripts/materialize-legacy.mjs` 自动生成，相对 import 已修正到当前源码路径）
- **当前实现**：`server/src/modules/punch/*.ts`
- 每一条差分用例把同一份输入同时喂给旧实现与新实现，逐步骤比较返回值、抛错（名称 + message）和完整状态快照
- 随机性使用可注入的确定性 PRNG（`makeSeededRng`），fast-check 失败时可通过 seed 复现
- 生成器自带覆盖自检（关键动作/成功路径/错误路径/周状态/事件桶必须命中），避免随机样例空转

## 运行

```sh
# 在 apps/lec-orbit 根目录
bun run test:diff             # 差分测试
bun run coverage:check        # 覆盖率门禁（棘轮：只降不升、未覆盖行不新增）
bun run mutation:check        # 变异测试（所有变异必须被杀死）
bun run legacy:check          # 校验 legacy 快照与基准 commit 一致（禁止手改）
bun run filesize:check        # 单文件体积门禁（>500 警告 / >800 阻断，棘轮基线）

# 或在 server 目录
bun test specs/differential/
```

基线文件：
- `scripts/coverage-baseline.json`（覆盖率基线与允许的未覆盖行）
- `scripts/mutation-baseline.json`（变异测试结果）

## 重新生成 legacy 快照

```sh
# apps/lec-orbit 根目录
node scripts/materialize-legacy.mjs            # 默认 24707b1
node scripts/materialize-legacy.mjs <git-ref>
node scripts/materialize-legacy.mjs --check    # 只校验不写入
```

> 不要手工编辑 `legacy/` 下的文件；CI 会用 `--check` 校验。

## 当前覆盖

| 文件 | 覆盖内容 |
| --- | --- |
| `punch-card-engine.diff.spec.ts` | 导出契约；导出工具函数（编号/目标模式/权重/保底/复制/随机回退）；固定场景（连续抽卡、乐币不足、SR/SSR 保底边界、27 张卡 × 目标 use、fuse/split 及 boostTier、fuse-batch、跨周胶囊、加速结算、各类周状态、同年级多目标、防御/免疫/锁定/兵粮、确定性随机序列、团队光环同周/跨周、非法参数）；200 组 fast-check 随机场景 + 生成器覆盖自检 |
| `punch-title-engine.diff.spec.ts` | 导出契约；固定场景（空输入/完整场景/18000s 会话边界/回执解析全分支/周日起始与重叠课表/异常课表/全称号进度变体）；时间工具（固定样本 + 随机）；streak/release 工具；回执解析器随机输入；`projectMemberTitleDisplay`；100 组 fast-check 随机团队评估场景 + 生成器覆盖自检 |
| `test/differential/localDb.diff.test.ts`（根目录） | LocalDB 旧实现 vs 新实现：完整 API 固定序列（缓存/草稿/文档访问/小程序/胶囊/多课表/课程/西柚与分享导入/日历分类/事件/任务/订阅/导入/清理）；`:memory:` 与打开失败内存回退；v6 doc_recents 迁移 fixture；25 组 fast-check 随机操作序列；每步结果 + SQLite schema/rows 全量对比 + 生成器覆盖自检 |
| `test/differential/windowManager.diff.test.ts`（根目录） | WindowManager 旧实现 vs 新实现：mock Electron 环境下的主窗/主题/文档状态与事件桥/授权浮窗/桌宠/悬浮球/文档视图生命周期固定序列；对比每步返回值、文档状态事件、配置写入与 Electron/依赖调用轨迹 |
| `test/differential/authService.diff.test.ts`（根目录） | AuthService 旧实现 vs 新实现：脚本化 fetch/electron/secrets/deviceStore，覆盖状态与令牌刷新、审批、头像/改密、社交连接、工作室成员与邀请码、登出流程；对比每步结果、网络请求、调用轨迹与状态事件 |
| `test/differential/containerManager.diff.test.ts`（根目录） | MiniAppContainerManager 旧实现 vs 新实现：mock Electron + 假 packageManager/localDb，覆盖运行时快照/主题布局、launchDevUrl/launchLocalDir/launch installed/overlay、模式切换、SDK IPC handlers、导航隔离、悬浮窗与关闭清理；对比每步结果、调用轨迹与运行时快照 |
| `test/differential/main.diff.test.ts`（根目录） | Electron main.ts 旧实现 vs 新实现：mock Electron 与本地依赖模块，校验启动注册 IPC 通道集合、关键 IPC handler 调用结果与抛错、doc-bridge 事件、app 生命周期事件、auth 状态监听与退出清理调用轨迹 |
| `test/differential/useOrbitStore.diff.test.ts`（根目录） | Zustand `useOrbitStore` 旧实现 vs 新实现：mock window.orbit/外部 API/toast/launchHubApp，覆盖 session nav、bootstrap 与账号切换、导航/弹窗/文档/博客/工坊/系统设置、考勤刷新与签到签退/浮窗提交/心跳、称号通知、Orbit 实时事件与房间邀请、权限补齐/恢复登录/登出；对比每步结果、Store 快照与外部调用轨迹 |
| `test/differential/settingsPage.diff.test.tsx`（根目录） | 设置页 `SettingsPage` 旧实现 vs 新实现：happy-dom 中挂载真实页面与子组件，mock window.orbit/toast，覆盖账号/外观/提醒/桌宠/存储分组切换、桌面偏好的保存与恢复默认、更新检查与下载、头像/改密弹窗校验、未登录入口及 Windows 自启同步；对比每步 DOM、Store 快照与外部调用轨迹 |
| `test/differential/homeWidgets.diff.test.ts`（根目录） | 首页自由小组件看板引擎 `homeWidgets` 旧实现 vs 新实现：覆盖全部导出 API、预设布局投影、恶意/损坏存档清洗、拖拽缩放添加删除边界，以及固定种子随机编辑序列；对比逐项输出 |
| `test/differential/punchGrowthPage.diff.test.tsx`（根目录） | 成长与记录页 `PunchGrowthPage` 旧实现 vs 新实现：happy-dom 挂载页面，覆盖打卡明细/称号图鉴/历史考核侧栏、规则折叠、佩戴/显隐/恢复自动、周报防抖保存与提交、成长分段外部跳转；对比 DOM、Store、草稿与调用轨迹 |
| `test/differential/punchStudioPage.diff.test.tsx`（根目录） | 工作室动态页 `PunchStudioPage` 旧实现 vs 新实现：happy-dom 挂载页面，覆盖排行榜筛选、成员搜索、成员卡片与社交标签、刷新名录、我的称号及管理工作区跳转；对比 DOM、Store 与调用轨迹 |
| `test/differential/punchShared.diff.test.ts`（根目录） | LecPunch 共享契约与纯函数 `shared/punch` 旧实现 vs 新实现：覆盖称号升阶与文案、ISO 周/上海考勤周、时长与状态汇总、人工调时格式化、CSV 导出与旧版成员列补齐；对比逐项输出 |
| `test/differential/scheduleShared.diff.test.ts`（根目录） | 课程表共享领域 `shared/schedule` 旧实现 vs 新实现：覆盖日期/周次/时间工具、作息表扩展、周次位图与文本、西柚排课解析、ICS 导出、分享包与课前提醒；对比逐项输出 |
| `test/differential/mailTemplates.diff.test.ts`（根目录） | 邮件模板共享引擎 `shared/mailTemplates` 旧实现 vs 新实现：覆盖链接校验、横幅渐变与主题解析、系统模板、富文本/纯文本预览、主题编辑器互转与批量变量合并；对比逐项输出 |

覆盖率现状（`bun test specs/ --coverage`）：

| 文件 | 行覆盖率 | 函数覆盖率 |
| --- | ---: | ---: |
| `punch-card-engine.ts` | 98.95% | 98.98% |
| `punch-title-engine.ts` | 99.68% | 100% |

剩余未覆盖行清单被锁定在 `scripts/coverage-baseline.json` 中，只允许减少。

## 拆分完成后

1. 对应文件拆分验收通过（全量单测 + e2e + 差分测试全绿）后，**删除该文件的 legacy 快照**与 `legacy:check` 对应条目；
2. 把差分测试中仍有长期价值的部分（属性测试、固定回归场景）保留，去掉 `legacy` 引用；
3. 同步下调/清理覆盖率基线（`node scripts/check-coverage.mjs --update`）、移除不再适用的变异项；
4. 后续拆 `localDb`、`windowManager`、`authService`、`containerManager`、`useOrbitStore` 等模块时，按同一模式扩展本目录。
