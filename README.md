# Kimi Quota Card · 额度仪表

> A quota gauge session card for the Kimi Code desktop app — window remaining, session tokens, live output speed, model and estimated cost, with low-quota alerts.

在 Kimi Code 桌面版右侧「会话信息」面板里加一张额度仪表卡：随时看到账号额度还剩多少、本会话烧了多少 token、模型输出多快，快见底时提前提醒，避免任务跑一半额度耗尽。

![screenshot](docs/screenshot.png)

英文版 / English:

![screenshot-en](docs/screenshot-en.png)

## 功能

- **额度耗尽/低额桌面通知**：任一窗口额度耗尽或低于阈值时发送系统桌面通知（macOS），每个状态只通知一次、重置后恢复，不会刷屏；通知文案中英双语。
- **中英双语**：卡片全部文案、单位、倒计时、告警与通知支持中文/英文，可跟随宿主语言或在设置里手动指定，切换即时生效。
- **多账号切换**：自动枚举本机所有登录凭据，多账号时卡片顶部显示切换下拉框，选择会被记住；每个账号标注区域（国内/国际）。
- **额度窗口剩余**：动态渲染官方返回的所有窗口（5 小时 / 7 天 / 月度总额 / 月度代码等），带剩余比例条与重置倒计时。
- **额度趋势图**：每次取数把各窗口已用比例记入本地历史，卡片用最紧张的窗口画一条剩余比例迷你曲线，一眼看出额度消耗走势。
- **耗尽预测**：按历史燃烧速率推算各窗口"预计可用多久"，并判断是否会在重置前耗尽；样本不足时显示采样中，避免误导（粗估）。
- **用量报表**：按天 / 按模型 / 按会话聚合最近 N 天 token 与估算花费（本机全部会话汇总；wire 遥测不含账号字段，无法按账号过滤）。稳定版用 `/kimi-quota-card:report` 命令出表；含图形宿主时出柱状图面板。
- **预算守卫**：低额时给 agent 注入"请收尾"提示（warn），额度耗尽时可拦截下一次提交（block）；fail-open，异常不阻断输入。不强制切换模型。
- **本会话已用 token**：精确计数，分开显示输入 / 输出 / 缓存读取（来自本地会话遥测 `wire.jsonl`）。
- **实时输出速度**：订阅会话流式输出估算 tok/s，模型正在生成时实时跳动。
- **模型标记**：显示当前模型，highspeed 模型标注 `⚡2x`（双倍额度消耗）。
- **估算花费**：按官方公示价估算（输入 20 / 缓存 2 / 输出 100 元/百万 token），仅供参考。
- **低额提醒**：任一窗口剩余低于阈值（默认 15%，可配置）时卡片变警告色并提示收尾或切回常速模型。

## 环境要求

- Kimi Code 桌面版，且支持 **UI 扩展**（`ui_plugins`）。
  - 该图形插件平台目前处于实验阶段：稳定版尚未包含图形宿主，需切换到 **Canary** 通道并在「设置 > 实验室」开启 UI Extensions（或在 `config.toml` 的 `[experimental.desktop]` 设 `ui_plugins = true`）。平台进入稳定版后这两步将不再需要。
- `node` 在 PATH 中（取数助手为零依赖 Node 脚本）。
- 已登录 Kimi Code 账号。

## 安装

在 Kimi Code 中：

```
/plugins install https://github.com/shidesheng0218/kimi-quota-card
```

或在「设置 > 插件 > 安装自定义插件」粘贴仓库地址 / 本地目录。

安装时：

1. 在权限弹窗确认 **local-process** 信任级别（取数助手需读取本地登录凭据调用官方额度接口）。
2. 确保已开启 UI Extensions（见环境要求）。
3. 打开右侧「会话信息」面板，额度卡出现在「上下文」下方。

> 稳定版（无图形宿主）安装后只会运行后台取数服务，卡片不会显示；需 Canary 或等待平台进入稳定版。

## 用法

**稳定版即可用（不依赖图形宿主）：**

- **聊天里查额度**：输入 `/kimi-quota-card:quota`，Agent 调用取数服务并在对话中展示完整额度报告（窗口剩余 / 本会话 token / 模型 / 估算花费 / 低额提醒）。
- **用量报表**：输入 `/kimi-quota-card:report [天数]`，出按天 / 按模型 / Top 会话的 token 与花费表。
- **桌面通知**：额度耗尽或低于阈值时自动发送系统通知（macOS），无需任何操作。
- **预算守卫**：低额时自动给 agent 注入收尾提示（默认 warn），可在设置改 block/off。

**需要图形宿主（Canary 或含该功能的稳定版）：**

- 右侧「会话信息」面板里的常驻额度卡（趋势图、耗尽预测、账号切换、实时速度）。
- 「用量报表」侧栏面板（按天柱状图 + 模型 / Top 会话明细）。

## 工作原理

```
取数助手 (stdio MCP, 本地进程)
  ├─ 枚举 ~/.kimi-code/credentials 全部凭据 → 多账号列表
  ├─ 读所选账号 OAuth token → GET 官方 /usages（额度窗口）
  ├─ 解析当前会话 wire.jsonl 的 usage.record → 精确 token 总量与模型
  ├─ 把各窗口已用比例追加进 plugin-data 历史（趋势图数据源）
  ├─ get_usage_report：跨会话聚合按天/模型/会话用量（rollup 缓存）
  └─ get_prediction：历史斜率 → 耗尽 ETA（共享额度缓存 TTL 60s）
        ↓ ctx.mcp.callTool
会话卡 (沙箱 iframe, activate(ctx))
  ├─ 账号切换器 / 额度条 / 趋势曲线 / 预计可用 / token / 模型 / 估算花费 / 低额提醒
  ├─ ctx.session.onEvent 订阅流式输出 → 实时 tok/s
  └─ 把通知/守卫配置写入 plugin-data

用量报表面板 (沙箱 iframe)：按天柱状图 + 模型 / Top 会话明细

通知守卫 (SessionHeartbeat hook, 每 60s, 本地进程)
  └─ 读 notify-config.json → 查各账号额度 → 耗尽/低额时 osascript 桌面通知（按状态去重）

预算守卫 (UserPromptSubmit hook, 本地进程)
  └─ 读 guard-config.json → 低额注入收尾提示(warn) / 耗尽拦截(block)，fail-open
```

卡片 UI 跑在隔离沙箱里，无法直接读取宿主凭据；取数由本地进程助手完成，二者通过插件自带的 MCP 服务通信。这是官方推荐的混合扩展模式。

## 隐私与安全

- 取数助手在**本机**读取登录凭据，仅用于向官方 `api.kimi.com` / `api.kimi.ai` 的 `/usages` 接口发起只读请求；token 不会发往任何第三方。
- **无遥测、无上报**：不收集、不上传任何使用数据。额度历史只存在本机 `~/.kimi-code/plugin-data/kimi-quota-card/`，用于画趋势图。
- 额度接口为官方内部接口（与 `/usage` 同源），未公开承诺稳定性。
- 凭据过期时卡片会提示重新登录，不会尝试自行刷新或存储凭据。

## 设置

| 设置项 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `warnThreshold` | number | 15 | 低额提醒阈值：任一窗口剩余低于该百分比时告警 |
| `showCost` | boolean | true | 是否显示估算花费 |
| `notifyEnabled` | boolean | true | 是否发送额度耗尽/低额桌面通知（macOS） |
| `reportDays` | number | 7 | 用量报表统计天数 |
| `guardMode` | select | warn | 预算守卫：`off` 关闭 / `warn` 注入收尾提示 / `block` 耗尽时拦截 |
| `guardThreshold` | number | 15 | 预算守卫触发阈值（剩余 %） |
| `language` | select | auto | 语言：`auto` 跟随宿主 / `zh` 中文 / `en` English |

## 本地开发 / 预览

预览页直接运行真实的 `dist/index.js`，无需图形宿主即可查看渲染效果：

```bash
# 生成真实数据快照（可选；缺省时预览用合成示例数据）
node server/quota-mcp.mjs   # 经 MCP 协议调用 get_quota，输出写入 snapshot.json

python3 -m http.server 8765
# 打开 http://127.0.0.1:8765/preview.html        （本地真实数据）
# 打开 http://127.0.0.1:8765/preview.html?sample （合成示例数据）
```

修改 `dist/index.js` 后，在支持 UI 扩展的客户端用 `/plugin-dev` 模式可热重载。

## 状态说明

图形插件平台（`apiVersion: 1` + `activate(ctx)` + 会话卡槽位）尚未公开文档化，正式发布前契约可能微调；`apiVersion` 机制用于兼容升级。本插件按当前 main 分支契约实现。

## License

[MIT](LICENSE) © Mike Shi
