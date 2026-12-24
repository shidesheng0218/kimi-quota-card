# 额度管理三功能 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 kimi-quota-card 从"看额度"升级为"管额度"：用量报表、耗尽预测、预算守卫。

**Architecture:** 复用现有零依赖 Node 取数层（`server/quota-core.mjs`）。新增三个纯函数模块（定价/聚合/预测）+ 一个守卫 hook；MCP 暴露报表与预测工具；命令在稳定版聊天里出报表，面板/卡片在含图形宿主的客户端出图表。所有 hook fail-open。

**Tech Stack:** Node ≥24（ESM，零第三方依赖）、Kimi Code 插件契约（apiVersion 1）、macOS osascript（通知）。

**Spec:** 本文件即设计依据；现有实现见 `server/quota-core.mjs`、`dist/index.js`、`kimi.plugin.json`。

## Global Constraints

- 零第三方依赖；Node ≥24.16；ESM。
- 所有文案中英双语（`{zh,en}` 对象），随宿主语言/`language` 设置切换。
- hook 一律 fail-open：异常/超时不得阻断会话。
- 凭据只在本机读取，仅调官方 `api.kimi.com`/`api.kimi.ai` 的 `/usages`；无遥测。
- 区分两层能力：**稳定版可用** = MCP 工具 + 静态命令 + hook；**需图形宿主** = sessionCard/panel/page 图表。
- 花费为估算（官方公示价：输入 20 / 缓存读取 2 / 输出 100 元/百万 token），不同模型有差异，须标注。
- 守卫不强制切换模型（平台无 `setModel` API）；只做注入提醒与可选拦截。

## Review Focus

- 历史样本不足（新装/刚重置）时预测必须返回低置信度或 null，不得输出误导性 ETA。
- 用量聚合遇到损坏/缺失的 wire.jsonl 行须跳过而非崩溃。
- 守卫在额度接口失败/凭据过期时必须放行（fail-open），不得卡住用户输入。
- 燃烧速率为 0 或负（额度未消耗/重置回升）时不得给出负 ETA 或除零。
- 多账号下报表/预测/守卫须作用于所选账号，不得串号。

---

## 功能设计

### 功能 1：用量报表
- **数据**：遍历 `~/.kimi-code/sessions/**/agents/main/wire.jsonl` 的 `usage.record`（含 `model`、`time` epoch ms、`usage.{inputOther,output,inputCacheRead,inputCacheCreation}`）。
- **计算**：按天（本地时区日期）、按模型、按会话聚合 token 与估算花费；会话标题取会话目录元数据（缺省用 sessionId 短码）。
- **缓存**：rollup 写 `plugin-data/usage-rollup.json`，按 wire 文件 mtime 失效，避免每次全量扫描。
- **UI**：稳定版 `/kimi-quota-card:report` 命令出 Markdown 表（按天/按模型/Top 会话）；含宿主时 `registerPanel({id:'usage-report'})` 出 SVG 柱状图 + 明细。
- **设置**：`reportDays`（number，默认 7）。

### 功能 2：耗尽预测
- **数据**：`plugin-data/history.json`（已有，`{t, limit_*usedRatio}`）+ `/usages` 的 `reset_time`。
- **计算**：对最近 24h 样本做最小二乘线性拟合得 `usedRatio/小时` 斜率；`etaHours = remainingRatio / slope`；`slope<=0` → 不消耗，eta=null；若 `reset_time < now+eta` → 本窗口重置前不会耗尽。置信度由样本数与时间跨度决定（<3 点或跨度<10 分钟 → low/null）。
- **UI**：卡片最紧张窗口加"预计可用 X"行（宿主）；命令/通知附预测；样本不足显示"采样中"。
- **限制**：用量是突发性的，预测为粗略估计，须标注。

### 功能 3：预算守卫
- **机制**：`UserPromptSubmit` hook `server/guard-check.mjs`。读共享额度缓存（TTL 60s，避免每 prompt 打接口）；最紧张窗口剩余 ≤ `guardThreshold` 时：
  - `warn`：stdout 输出 `{hookSpecificOutput:{additionalContext:<双语收尾提示>}}`，exit 0。
  - `block` 且已耗尽（剩余≤0）：exit 2 + stderr 原因（fail-open，异常仍放行）。
- **设置**：`guardMode`（select off/warn/block，默认 warn）、`guardThreshold`（number，默认 15）。配置写 `plugin-data/guard-config.json`（卡片挂载时写；缺省回退 warn@15）。
- **不做**：强制切模型（无 API）。

---

## File Structure

- Create `server/pricing.mjs` — 模型定价表 + `estimateCost(usage, model)`。
- Create `server/usage.mjs` — `aggregateUsage({days, account})` + rollup 缓存。
- Create `server/predict.mjs` — `predictExhaustion(windows, history)`。
- Create `server/guard-check.mjs` — UserPromptSubmit 守卫 hook。
- Create `commands/report.md` — 稳定版报表命令。
- Modify `server/quota-core.mjs` — 加 `getCachedQuota(maxAgeMs)` 共享缓存；导出复用。
- Modify `server/quota-mcp.mjs` — 注册 `get_usage_report`、`get_prediction` 工具。
- Modify `dist/index.js` — 卡片预测行 + `usage-report` 面板（宿主）。
- Modify `kimi.plugin.json` — hooks 加 UserPromptSubmit；panels 加 usage-report；settings 加 reportDays/guardMode/guardThreshold。
- Modify `locales/{zh-CN,en-US}.json`、`README.md`。
- Test `tests/*.test.mjs`（node:test，零依赖）。

## Interfaces

- `pricing.estimateCost(usage:{input,output,cacheRead,cacheCreation}, model:string) -> number`（元）。
- `usage.aggregateUsage({days?:number, account?:string}) -> {daily:[{date,tokens,cost,turns}], byModel:[{model,tokens,cost}], bySession:[{sessionId,tokens,cost,turns}], totals:{tokens,cost}}`。
- `predict.predictExhaustion(windows:Window[], history:Sample[]) -> [{key,label,remainingRatio,etaHours:number|null,resetsBeforeExhaust:boolean,confidence:'high'|'low'}]`。
- `core.getCachedQuota(maxAgeMs?:number) -> QuotaResult`（TTL 缓存，回退现取）。

---

## Tasks

### Task 1: 定价模块
**Files:** Create `server/pricing.mjs`, `tests/pricing.test.mjs`
**Interfaces:** Produces `estimateCost(usage, model)`。
- [ ] 写失败测试：`estimateCost({input:1e6,output:0,cacheRead:0,cacheCreation:0},'k3.1-pro')===20`；`output:1e6→100`；`cacheRead:1e6→2`；未知模型回退参考价。
- [ ] 运行 `node --test tests/pricing.test.mjs` 确认 FAIL。
- [ ] 实现定价表 + `estimateCost`（参考价 输入20/缓存2/输出100，缓存创建按输入价）。
- [ ] 运行确认 PASS。
- [ ] Commit `feat: pricing module`。

### Task 2: 用量聚合
**Files:** Create `server/usage.mjs`, `tests/usage.test.mjs`
**Interfaces:** Consumes `pricing.estimateCost`；Produces `aggregateUsage`。
- [ ] 写失败测试：用临时 wire 夹具（2 会话、跨 2 天、2 模型）断言 daily/byModel/bySession/totals 正确；损坏行被跳过。
- [ ] 运行确认 FAIL。
- [ ] 实现扫描+聚合+rollup 缓存（mtime 失效）。
- [ ] 运行确认 PASS。
- [ ] Commit `feat: usage aggregation`。

### Task 3: 耗尽预测
**Files:** Create `server/predict.mjs`, `tests/predict.test.mjs`
**Interfaces:** Produces `predictExhaustion`。
- [ ] 写失败测试：匀速下降样本→正确 eta；slope≤0→null；样本<3→confidence low/null；reset 早于 eta→resetsBeforeExhaust true。
- [ ] 运行确认 FAIL。
- [ ] 实现最小二乘斜率 + eta + 置信度。
- [ ] 运行确认 PASS。
- [ ] Commit `feat: exhaustion prediction`。

### Task 4: 共享缓存 + MCP 工具 + 报表命令
**Files:** Modify `server/quota-core.mjs`、`server/quota-mcp.mjs`；Create `commands/report.md`、`tests/cache.test.mjs`
**Interfaces:** Consumes Task 2/3；Produces `getCachedQuota`、工具 `get_usage_report`/`get_prediction`。
- [ ] 写失败测试：`getCachedQuota` TTL 内返回缓存、过期重取。
- [ ] 运行确认 FAIL → 实现缓存 → PASS。
- [ ] MCP 注册两工具（tools/list 含其名；tools/call 返回 JSON）。
- [ ] 写 `commands/report.md`（指示调用 get_usage_report 出按天/模型/Top 会话表，双语）。
- [ ] 握手实测两工具返回真实数据。
- [ ] Commit `feat: report/prediction tools + command`。

### Task 5: 预算守卫 hook
**Files:** Create `server/guard-check.mjs`、`tests/guard.test.mjs`
**Interfaces:** Consumes `core.getCachedQuota`。
- [ ] 写失败测试：低额 warn→stdout additionalContext；耗尽 block→exit 2；接口失败→exit 0（fail-open）；off→无输出。
- [ ] 运行确认 FAIL → 实现 → PASS。
- [ ] Commit `feat: budget guard hook`。

### Task 6: 卡片预测行 + 报表面板（需宿主）
**Files:** Modify `dist/index.js`
**Interfaces:** Consumes Task 3/4 工具。
- [ ] 卡片最紧张窗口加"预计可用"行（双语，样本不足显示采样中）。
- [ ] `registerPanel({id:'usage-report'})`：SVG 按天柱状图 + 模型/Top 会话明细。
- [ ] 预览页 `?sample` 验证渲染（合成数据）。
- [ ] Commit `feat: prediction row + report panel`。

### Task 7: 清单/设置/locales/README + 推送
**Files:** Modify `kimi.plugin.json`、`locales/*`、`README.md`
- [ ] hooks 加 UserPromptSubmit→guard-check；panels 加 usage-report；settings 加 reportDays/guardMode/guardThreshold。
- [ ] locales 补全新设置与面板标题；README 增三功能说明（区分稳定版/宿主）。
- [ ] 全量 `node --test` + 语法检查 + JSON 校验。
- [ ] 更新示例快照（含预测/报表字段）+ 中英预览截图。
- [ ] Commit + push `feat: quota management (report/prediction/guard)`。

## Self-Review

- 覆盖：功能1→Task2/4/6/7；功能2→Task3/4/6；功能3→Task5/7。无遗漏。
- 类型一致：`estimateCost`/`aggregateUsage`/`predictExhaustion`/`getCachedQuota` 签名跨任务一致。
- Review Focus 五条均有对应测试（Task2 损坏行、Task3 样本不足/零斜率、Task5 fail-open、Task4/5 多账号作用于所选账号）。
- 比例：以签名+测试断言为主，未转录完整函数体。
