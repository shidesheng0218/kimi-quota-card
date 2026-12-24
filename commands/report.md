---
description: 用量报表——按天/按模型/按会话统计最近 N 天 token 与估算花费
---

调用 `quota` MCP 服务的 `get_usage_report` 工具，`days` 取用户传入的天数（`$ARGUMENTS`，缺省 7）。把结果整理成简洁报表：

- **按天**：日期 / token / 估算花费 / 轮次
- **按模型**：模型 / token / 估算花费（标注 highspeed 双倍额度消耗）
- **Top 会话**：token 最多的前 5 个会话（sessionId 短码 / token / 花费）
- **合计**：总 token 与总估算花费

花费按官方公示价估算（输入 20 / 缓存 2 / 输出 100 元/百万 token），注明为估算、不同模型有差异。用用户所用语言回复，表格清晰、不冗长。
