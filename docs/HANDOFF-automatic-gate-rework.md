# 门禁失败自动返工 · 前端交接

第一版面向两棒流程「实现 → 审查并实测」。用户在发车前确认一次必测命令和返工目标。审查和测试通过时，打开自动交棒即可跑完全程。达不到验收条件时，运行页解释需要用户处理的事项。

## 已实现的后端行为

- 配置写在审查步骤的 `PipelineStepDef.retryOnGateFailure`。该字段默认为关闭。开启后必须配置必测 `gateCommand`，且 `rejectTargetStepId` 必须明确指向前面一个未跳过的 `handoff` 步骤。`acceptance.requireGatePass` 可省略或设为 `true`。
- 开启时 `maxRounds` 省略等同于 `2`，显式填写也必须为 `2`。审查打回和门禁失败共享这两轮，因此最多自动返工一次。关闭任务的「自动交棒」时，门禁失败进入人工处理。
- 审查输出 `[CHANGES_REQUESTED]` 时先走现有审查返工。审查输出 `[LGTM]` 后，由后端在运行工作区执行配置的命令。普通非零退出可以触发自动返工。超时、启动错误、命令找不到或无法执行的常见退出码，以及缺失可靠结果均进入既有暂停或中断处理。门禁普通非零的退出码无法区分所有环境故障，所以首版用一次返工预算限制重试。
- 自动返工会保留原审查回复，并生成单独的返工交接，提供命令、退出码、裁剪后的错误输出和原始门禁日志路径。重新实现后再审查并运行同一条命令。各轮 `evidences`、审查原文、测试日志均可回看。
- 必测门禁未通过时，后端拒绝会跳过当前步骤的纯 `approve`。已有 `inject` 是重跑当前步骤，适用于人工补充信息或修复后复验。已有 `reject` 终止任务。需要重新执行尚未完成步骤的旧恢复流程（例如 `awaitingFreshRetry`）仍按原语义重跑。

## 接口和示例

以下是 `POST /api/runs/preflight` 和 `POST /api/runs` 可共用的核心请求字段。实际发车保留 UI 已有的工作区与模型等字段。

```json
{
  "mode": "pipeline",
  "prompt": "修复目标模块并补充回归测试",
  "autoApprove": true,
  "customSteps": [
    { "id": "implement", "name": "实现", "kind": "handoff", "agentId": "claude", "instruction": "修复并补充回归测试" },
    {
      "id": "review",
      "name": "审查并实测",
      "kind": "review",
      "agentId": "codex",
      "instruction": "独立审查改动和测试覆盖",
      "gateCommand": "npm test",
      "acceptance": { "requireGatePass": true },
      "retryOnGateFailure": true,
      "rejectTargetStepId": "implement",
      "maxRounds": 2
    }
  ]
}
```

- 预检的 `steps[i].gate` 在有命令时返回 `command`、`required`、`timeoutMs`。存在有效返工配置时，`gate.retry` 还返回 `targetStepId`、`targetStepName`、`maxRounds` 和 `enabled`。任务关闭自动交棒时 `enabled` 为 `false`。预检仅读取配置并校验。运行阶段会执行实际命令，演练模式也会执行已配置的门禁。
- 无效的自动返工配置返回 `canLaunch: false`，相关步骤是 `blocked`，原因在 `blockingReasons` 中。该类错误也在 `gateConfigurationErrors` 中单独给出。直接调用发车 API 同样会被 HTTP 400 拒绝。
- 发车沿用现有 `preflightFingerprint: report.configFingerprint`。指纹已经覆盖实测计划。修改门禁命令、超时或有效返工计划后重新预检，提交过期指纹会收到 HTTP 409。运行记录的 `preflightSnapshot.stepDecisions[i].gate` 保存发车时的计划。
- 运行中的审批状态以当前步骤的 `approvalBlockedReason` 为准。字段有值时展示原因并隐藏或禁用「批准继续」。旧运行和并发变化仍由后端复核，前端保留现有错误提示。被拒绝的纯 `approve` 会收到 HTTP 400。
- 实测结果复用 `latestGateStatus`、`latestGateExitCode` 和 `evidences`。证据中 `source: "gate_command"` 表示执行器实测，`round` 区分多轮，`logFilePath` 指向 `.agent-hub/` 下的命令日志。

## 给 Gemini 的实现范围

1. **步骤编辑器**。在 `packages/web/src/components/mission/PipelineStepEditor.tsx` 的审查步骤里加「门禁失败时打回实现步」。打开时设定 `maxRounds: 2`，并引导选择前置实现步骤。切换出审查类型时清理该开关。更新 `missionUtils.ts` 的序列化和步骤比较，确保改动能触发 `customSteps` 提交并能保存成模板。
2. **发车预检**。在 `packages/web/src/components/mission/PreflightPanel.tsx` 显示必测命令、返工目标和「最多 1 次自动返工」，即使所有步骤就绪也可看到。关闭自动交棒时展示会暂停。沿用现有发车确认和刷新预检入口。
3. **运行界面**。在 `MissionControl.tsx` 读取当前步骤的 `approvalBlockedReason`。阻断时保留「补充指令并重试／重新执行当前步骤」和「终止任务」。正常成功沿用 `StepBriefCard.tsx` 的门禁和逐轮证据展示。

## 前端验收场景

1. 首轮通过，运行直接完成，证据显示实测命令和退出码 `0`。
2. 首轮测试返回非零，自动回到实现步。第二轮通过后直接完成，两轮证据均可见。
3. 到达轮次上限或门禁超时，页面暂停。用户能看到命令和失败原因，能复验或终止。
4. 开启返工但未填命令、选择无效目标或跳过目标步时，预检明确拦截发车。用户在预检后改了门禁计划时，页面能刷新并显示新计划。

后端回归入口为 `packages/server/src/__tests__/gateRetry.test.ts`。测试用本地模拟 Agent 和真实本地脚本执行门禁。浏览器交互验收留给前端实现。
