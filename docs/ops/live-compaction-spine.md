# Lynn Live Compact

V0.87.8 默认启用。桌面版点击输入框旁的上下文用量。终端使用 `/live-compact status`，也可输入 `/live-compact preset latest`、`/live-compact preset paper-v1`、`/live-compact preset experimental`、`/live-compact freeze` 或 `/live-compact unfreeze`。

## 一次长任务会发生什么

1. 文件、终端或 MCP 返回大段纯文本时，Lynn 先保存原文，校验成功后才在发往模型的请求里放入预览。直接读文件使用 12,000 token 下限。其他工具会估算预览、重读和缓存改写的成本。JSON 和 NDJSON 有结构预览。
2. 本地小切把较早的工具结果换成带原文入口的摘录。默认保留最近三轮。下一任务开始时，Pi 规划器可以清理上一任务的剩余结果。轮中还要满足前缀保护、改写预算和冷却条件。不会拆散工具调用和返回值。
3. Penro Loop 根据实测用量、剩余窗口和复用估计选取完成的工作。在出现授权提示后，模型可单独调用 `live_compact_context` 折叠区段。摘要可以再次合并，`text: null` 会留下可查询的归档标记。授权不等于模型一定执行，检查折叠计数和后续请求才能确认。
4. 接近窗口上限时，本地保护会尝试保存并缩短完整的工作段。用户输入、未配对工具或其他受保护内容本身超窗时，仍有可能需要手动压缩或开启新会话。桌面手动压缩会先保存快照。

## 回读与恢复

`live_compact_context` 的 `read` 支持 `fold:index`、分段目录、`#L2-L8`、行偏移、长行列偏移和关键词。根据返回的 `nextOffset` 和 `nextColumn` 继续读取。`find` 最多返回 20 处命中。默认及实验预设提示收窄范围，论文预设在超限时拒绝宽泛查询。

持久会话的备份位于会话文件旁的 `.penro` 目录，包含原文。备份或转移会话时一并保管。默认仅在本机保存，模型请求会发送实际使用的预览、摘要和回读片段。在桌面永久删除会话会清理对应目录。冻结保留已有投影和回读，暂停新增卸载、小切、折叠授权与提交。

## 预设与兼容性

- `latest` 默认。DeepSeek Flash 的成本倍率为 2。允许不相邻的纯摘要合并后计算总净收益。
- `paper-v1` 固定倍率 1、活动工作保护倍率 2，每段单独检查净收益。
- `experimental` 支持追加事实更正和授权的单段原位重写，使用带衰减的回读反馈。
- `LYNN_LIVE_COMPACTION=0` 关闭实时路径。独立开关为 `SPINE_INGRESS_OFFLOAD`、`SPINE_LOCAL_CUT`、`SPINE_STAGE_FOLD` 和 `SPINE_MID_TURN`，设为 0 可停用对应层。会话预设优先于 `SPINE_PENRO_PRESET`、`PI_LIVE_COMPACT_PRESET` 和 `PENRO_PRESET`。
- 保留 Pi 的只追加保护。Responses 适配仅处理已注册动态工具且带完整可重放历史的请求。带不透明推理项、依赖上一响应 ID 或旧协议不支持动态工具时，原请求透传。不可用的缓存统计显示空值。
- 本地目录不替代模型服务的上下文上限，节省量为估计值。冻结和关闭的作用不同。关闭后请保留已有归档以便恢复。

## 代码来源与验证

采用 [DSH Live Compact 1.3.0](https://github.com/Tranquillitatis-Lab/dsh-live-compact/tree/ed754d97a54a8c9372ffc4e952670c0ce56a0eed) 的 Penro Loop 策略、价格、预设和结构化回读模块，以及 [Pi Live Compact 0.3.0](https://github.com/MerkyorLynn/pi-live-compact/tree/d462b35cd30037e7aaa29d158bc5755014344297) 的小切规划和只追加保护。Lynn 原生适配位于 `shared/live-compact`，保留上游许可证和声明。

```sh
npm test -- tests/live-penro.test.ts cli/tests/live-penro.test.ts cli/tests/code-agent-loop-streaming.test.ts tests/session-deletion.test.js
```
