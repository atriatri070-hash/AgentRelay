# RFC-002: 不丢单交接队列（Claim/Ack）、桌面端原生待命唤醒（Standby Bridge）与按任务指定模型路由

- **状态**: 待评审（提交给 GPT/Codex 评审，并由人类指挥官拍板）
- **目标仓库**: `E:\AgentRelay`
- **关联文档**: [ARCHITECTURE.md](./ARCHITECTURE.md)
- **前置已落地能力**: `.agent-hub/` 省 Token 轻索引 + 水位线、4 家 CLI/API 适配器、零风险本地 MCP Bridge（`@agent-relay/mcp`）、角色帽子库（Role Presets）、去原始 CoT 的 `[INTENT]`/`[DID]` 行动简报。

---

## 0. 已敲定的硬约束（评审前提，请勿偏离）

1. **禁止要求 API Key**：用户已购买桌面端订阅，不走按量付费 API Key 方案。
2. **零反代、零 CLI 强迫、零调试端口侵入**：
   - 绝不抠取 OAuth Token、绝不逆向私有接口；
   - 绝不使用 Electron `--remote-debugging-port` 注入或操作 UI DOM；
   - 不使用未在 Windows 实测且处于条款灰区的自定义 Sidecar 外部强拉新会话；
   - 完整保留现有 CLI 适配器作为可选驱动，不做破坏性删除。
3. **禁止采集或传递原始思维链（CoT）**：所有进度透明化统一通过公开的 `[INTENT]`（打算做什么）与 `[DID]`（实际干了什么）实现。
4. **本地单机优先（Windows + Node.js v24）**：不引入需要原生 C++ 编译的新依赖。

---

## 1. 现状问题分析

1. **交接记录“一读即删”存在丢单与重跑风险**：
   - 当前 `packages/server/src/routes/api.ts:514` 在 `POST /api/mcp/read-hub` 中直接调用 `hubManager.consumePendingHandoffs(ws, agentId)`（`packages/server/src/hub/hubManager.ts:292`），读取后立即从 `state.json` 删除。
   - 一旦接收方会话在读取后崩溃、超时或未回传结果，该任务将永久丢失；若上游重试推送，又缺少幂等键防止重复执行。
2. **Antigravity 等桌面端缺少“零 CLI 自动唤醒”通道**：
   - 目前纯 MCP 模式需要用户手动到桌面端发提示词触发；而用户希望在不启用 `agy` CLI 的前提下，也能在流水线轮到 Antigravity 时实现**秒级自动唤醒**。
3. **缺少“按任务指定具体模型”的能力**：
   - 同一工具下可能存在多个不同特长的模型（例如 Codex 下的 `Astra` / `Sol`，Antigravity 下的 `Gemini 4 Neon` / `Gemini 4 Hydrogen`，Claude 下的 `Opus` / `Sonnet`）。
   - 当前发车仅支持选 `Agent + 角色帽子`，还不能在同一流程里对单步指定目标模型（例如：步骤 1 指定 `Sol`，步骤 2 指定 `Astra`）。

---

## 2. 模块 A：交接任务队列升级（`pending → claimed → acked`）

### 2.1 数据结构（`packages/shared/src/index.ts`）

将原有 `PendingHandoff` 升级为带生命周期与幂等锁的 `HandoffTask`：

```ts
export type HandoffTaskStatus = 'pending' | 'claimed' | 'acked' | 'failed' | 'expired';

export interface HandoffTask {
  id: string;                  // 唯一任务 ID，例如 ho_xxxxxxxx
  workspacePath: string;
  runId?: string;              // 若来自流水线编排器，关联 runId / stepId
  stepId?: string;
  fromAgentId: string;
  toAgentId: string;
  /** 本次任务期望使用的具体模型标签（如 astra / sol / gemini-4-hydrogen），可选 */
  requestedModel?: string;
  /** 实际执行该任务的模型（由执行方 ack 时如实上报） */
  actualModel?: string;
  /** 模型不匹配时的策略：strict 暂停提示人类，fallback_same_agent 降级给同 Agent 通用窗口 */
  modelFallbackPolicy?: 'strict' | 'fallback_same_agent';
  roleId?: string;
  roleName?: string;
  summary: string;             // 任务指令与上一棒交接摘要
  artifactPath?: string;
  status: HandoffTaskStatus;
  /** 领取锁信息（防重复执行） */
  claimedBy?: string;          // workerId 或 mcp session 标识
  claimToken?: string;         // 随机一次性令牌，ack/fail 必须校验
  claimedAt?: string;
  leaseExpiresAt?: string;     // 默认 claim 后 10 分钟；超时未 ack 自动释放或转异常
  ackedAt?: string;
  resultSummary?: string;
  intent?: string;
  didWhat?: string;
  error?: string;
  attempts: number;            // 已领取次数，用于重试上限保护（默认 maxAttempts = 2）
  createdAt: string;
  updatedAt: string;
}
```

### 2.2 状态机与并发/防丢单规则

```text
  enqueue()        claim(workerId)               ack(claimToken)
  ─────────▶ [pending] ───────────▶ [claimed] ─────────────────▶ [acked] (推进流水线)
                ▲                      │
                │ lease 过期 &          │ fail(claimToken, requeue=false)
                │ attempts < max       │ 或 attempts >= max
                └──────────────────────┴───────────────────────▶ [failed] (触发 waiting_human)
```

1. **彻底改变 `POST /api/mcp/read-hub` 语义**：
   - 不再调用 `consumePendingHandoffs` 删数据！改为**只读返回（peek）** 当前 `toAgentId` 下 `status === 'pending' | 'claimed'` 的任务列表，并在响应中返回 `taskId`。
2. **显式签收与核销（3 个新接口 + 3 个新 MCP 工具）**：
   - `POST /api/mcp/claim-handoff` / MCP 工具 `relay_claim_handoff(taskId, workerId?, actualModel?)`：
     - 原子检查任务状态为 `pending`（或 `claimed` 且 `leaseExpiresAt < now`），更新为 `claimed` 并签发 `claimToken` 与 `leaseExpiresAt`；
     - 若已被他人持有且租约未过期，返回 `409 Conflict`（防止重复执行）。
   - `POST /api/mcp/ack-handoff` / MCP 工具 `relay_ack_handoff(taskId, claimToken, resultSummary, intent?, didWhat?, actualModel?, outcome?, nextAgentId?)`：
     - 校验 `claimToken` 匹配；若任务已处于 `acked` 且 `claimToken` 一致，直接幂等返回 `200 OK`；
     - 标记为 `acked`，写入公开的 `[INTENT]`/`[DID]` 简报至公共区；若关联 `runId/stepId`，通知 `Orchestrator` 立即推进下一棒。
   - `POST /api/mcp/fail-handoff` / MCP 工具 `relay_fail_handoff(taskId, claimToken, error, requeue?)`：
     - 校验 `claimToken`，若 `requeue=true` 且 `attempts < 2` 回退至 `pending`；否则标为 `failed` 并通知 `Orchestrator` 暂停触发 `waiting_human`。
3. **原子持久化**：
   - `HubManager.writeState` 仍采用临时文件写入 + `renameSync`（并在单进程内对同一工作区 `state.json` 操作加串行互斥，避免长轮询唤醒与 MCP 写入并发覆盖）。
   - `state.json` 保留最近 50 条 `handoffTasks`（按状态归档旧的 `acked` 任务，避免文件无限膨胀）。

---

## 3. 模块 B：桌面端原生待命唤醒（`standby-bridge` 驱动）

### 3.1 设计思路（零 CLI、零调试端口、秒级唤醒）

借鉴开源社区 `agent-bridge` 的原生后台唤醒模式，并结合 Antigravity 原生自带的「后台任务完成自动唤醒（Reactive Wakeup）」机制：

1. 用户在**原装 Antigravity 桌面端**打开会话，发一句待命指令（或使用快捷 Skill）。
2. Antigravity 在会话内以后台命令运行本地轻量脚本：`node E:\AgentRelay\packages\mcp\dist\wait-handoff.js --agent antigravity [--model <modelTag>] --server http://127.0.0.1:4789`。
   - 脚本仅向 `127.0.0.1:4789` 发起本地 HTTP 长轮询（`GET /api/standby/wait`）。
   - 等待期间 **0 Token 消耗、0 外部网络请求、不触碰任何登录态**。
3. 当流水线轮到 Antigravity（或任何通过 `standby-bridge` 接入的桌面端）时：
   - `Orchestrator` 调度新增的 `StandbyAdapter`；
   - `StandbyAdapter` 往 `HandoffTask` 队列写入一条带 `runId/stepId/requestedModel/roleId` 的任务，并触发内存事件总线 `StandbyBroker.dispatch(task)`；
   - `StandbyBroker` 找到匹配的在线长轮询连接，**原子 `claim` 该任务**并立刻向 `wait-handoff.js` 返回 `200 JSON`；
   - `wait-handoff.js` 将任务包输出到 stdout 并正常退出（exit code 0）→ **Antigravity 桌面端原生系统立即秒级唤醒会话！**
4. Antigravity 醒来后直接处理任务，完成后调用 MCP 工具 `relay_ack_handoff`（或 `POST /api/standby/ack`）：
   - `StandbyBroker` 收到 `ack` → 兑现 `StandbyAdapter` 的挂起 Promise → `Orchestrator` **全自动唤醒下一棒**；
   - Antigravity 自己重新启动 `wait-handoff.js` 回到 0 消耗待命状态。

### 3.2 服务端 `StandbyBroker` 接口契约

- `GET /api/standby/status`：返回所有在线待命 Worker 列表：
  ```ts
  export interface StandbyWorkerInfo {
    workerId: string;
    agentId: AgentId;
    modelTag?: string;       // 例如 "gemini-4-neon" | "astra" | "sol"
    workspacePath?: string;
    status: 'waiting' | 'busy';
    connectedAt: string;
    lastSeenAt: string;
    currentTaskId?: string;
  }
  ```
- `GET /api/standby/wait?agentId=<id>&modelTag=<opt>&workerId=<id>&timeoutSec=120`：
  - 注册/续期该 `workerId` 的在线状态并广播 WebSocket 事件 `standby:updated`；
  - 若已有匹配 `pending` 任务，立即 `claim` 并返回 `{ wake: true, task, claimToken, indexContent, rulesContent, unreadMessages }`；
  - 否则挂起等待，最多 `timeoutSec`（默认 120s，可被客户端断连 `req.on('close')` 立即清理避免僵尸连接）；超时返回 `{ wake: false, reason: 'timeout' }`，`wait-handoff.js` 在脚本内部**自动重连（不退出进程）**，直到真正收到 `wake: true` 才退出进程唤醒 Antigravity！
  - *(关键细节：超时重连在 `wait-handoff.js` 内部静默完成，绝不会因长轮询超时误唤醒 Antigravity 浪费 Token！只有 `wake: true` 或连续网络故障超阈值才退出唤醒！)*
- `POST /api/standby/ack` / `POST /api/standby/fail`：复用模块 A 的 `claimToken` 核销与回滚逻辑，同时通知 `StandbyAdapter` 完成或失败。

### 3.3 离线/断连与 `/automation` 兼容兜底
- 如果流水线走到 `standby-bridge` 步骤，但当前没有任何在线的匹配待命窗口：
  - 任务仍然安全持久化在 `state.json`（`status: 'pending'`）；
  - 控制塔将当前 Run 置为 `waiting_human` 并发出桌面通知：「Antigravity 桌面端未处于待命状态（或目标模型窗口未上线），请启动待命或通过 `/automation` / 手动 MCP 领取任务 `ho_xxxx`」；
  - 一旦用户随后打开待命窗口或手动通过 MCP `relay_claim_handoff` + `relay_ack_handoff` 完成了该任务，**流水线自动恢复并继续推进下一棒**！

---

## 4. 模块 C：按任务指定具体模型路由（`Agent × Model × Role` 三维解耦）

### 4.1 契约扩展（`packages/shared/src/index.ts`）

1. `AgentConfig` 新增：
   - `driver` 联合类型新增 `'standby-bridge'`；
   - `availableModels?: string[]`：该 Agent 可选模型清单（用户可在 UI 自由增删，如 Codex 配置 `['astra', 'sol', 'gpt-5-codex']`，Antigravity 配置 `['gemini-4-neon', 'gemini-4-hydrogen', 'claude-opus-5-5']`，Claude 配置 `['claude-opus', 'claude-sonnet']`，DeepSeek 配置 `['deepseek-chat', 'deepseek-reasoner']`）；
   - `defaultModel?: string`（兼容现有 `model` 字段）。
2. `PipelineStepDef` 新增：
   - `defaultModel?: string`；
   - `partnerModel?: string`。
3. `CreateRunRequest` 新增：
   - `stepModelOverrides?: Record<string, string>`（单步指定模型，如 `{ "step_code": "astra", "step_review": "sol" }`）；
   - `entryModel?: string`（动态模式起始模型）；
   - `modelFallbackPolicy?: 'strict' | 'fallback_same_agent'`（默认 `'strict'`）。
4. `StepExecution` 新增：
   - `requestedModel?: string`；
   - `actualModel?: string`。

### 4.2 不同接入模式下的模型指定执行规则（诚实划清能力边界）

| 驱动模式 | 如何指定具体模型 | 未命中时的行为 |
| :--- | :--- | :--- |
| **CLI 驱动** (`claude-cli`, `codex-cli`, `deepseek-cli`, `custom-cli`) | **硬指定**：将 `requestedModel` 替换到 `argsTemplate` 的 `{{model}}`（或自动追加对应 CLI 的 `--model` / `-m` 参数） | CLI 自身报错并返回 `error` 事件 |
| **Standby Bridge** (`standby-bridge`) | **多待命实例池路由**：每个待命窗口通过 `--agent <id> --model <modelTag>` 注册自己的模型身份（例如分别挂起 `codex:astra` 和 `codex:sol`，或 `antigravity:neon` 和 `antigravity:hydrogen`）。`StandbyBroker` 优先精确投递给 `agentId + modelTag` 双匹配的在线窗口 | 1. `strict`（默认）：不偷偷降级，保留任务为 `pending` 并弹窗提醒用户启动对应模型的待命窗口或手动切模型；<br>2. `fallback_same_agent`：投递给同 `agentId` 的通用待命窗口，在任务包中显式注明 `requestedModel`（若客户端支持内部按模型委派子代理如 Antigravity Swarm 可直接路由，否则在 `actualModel` 如实上报并标黄提示） |
| **MCP 手动模式** | 在 MCP 配置台提供「模型标签」输入/选择，一键生成的接棒唤醒词自动附带目标模型提示，执行完 `relay_ack_handoff` 上报 `actualModel` | 由用户自己在桌面端顶部下拉框确认当前模型 |

### 4.3 UI 交互升级（`packages/web`）
1. **发车阵型三维选择（`MissionControl.tsx`）**：每一步的临时配置条升级为 **`[Agent ▾] · [模型 ▾] · [角色帽子 ▾]`**，并增加「模型严格匹配 / 允许同工具兜底」小开关。
2. **侧边栏实时待命状态灯（`Sidebar.tsx`）**：显示当前在线的 Standby Worker 列表（例如 `🟢 Antigravity (gemini-4-neon) 待命中`），点击可快速复制待命启动命令。
3. **成员管理页（`AgentManager.tsx`）**：支持编辑每个 Agent 的 `availableModels` 列表（逗号/标签增删），支持将 Antigravity 一键切换为 `standby-bridge` 驱动。

---

## 5. 预计改动文件清单与验证计划

- `packages/shared/src/index.ts`：新增 `HandoffTask`、`StandbyWorkerInfo`、`standby-bridge` 驱动、`availableModels`、`stepModelOverrides`、`modelFallbackPolicy`、`standby:updated` WS 事件。
- `packages/server/src/hub/hubManager.ts`：升级 `pendingHandoffs` → `handoffTasks`（实现 `enqueueHandoff` / `peekHandoffs` / `claimHandoff` / `ackHandoff` / `failHandoff` + 租约回收）。
- `packages/server/src/engine/standbyBroker.ts`（新增）：管理长轮询待命池、`(agentId, modelTag)` 路由匹配、断连清理与 Promise 唤醒桥接。
- `packages/server/src/adapters/standbyBridge.ts`（新增）+ `registry.ts` + 各 CLI 适配器 `{{model}}` 参数注入。
- `packages/server/src/routes/api.ts`：更新 `/api/mcp/read-hub` 为只读 peek，新增 `/api/mcp/{claim,ack,fail}-handoff` 与 `/api/standby/{status,wait,ack,fail}`。
- `packages/mcp/src/index.ts` + `packages/mcp/src/wait-handoff.ts`（新增）：新增 3 个 MCP 签收核销工具 + 静默重连长轮询待命脚本。
- `packages/web/src/components/{MissionControl,Sidebar,AgentManager,McpBridgePanel}.tsx`：三维阵型选型（Agent × Model × Role）与待命状态灯。
- **验证测试**：
  1. 并发 `claim` 仅允许一个胜出（防重复执行）；
  2. `leaseExpiresAt` 过期后自动重新可被领取（防崩溃丢单）；
  3. `ack` 幂等校验与 `claimToken` 不匹配拒绝；
  4. `wait-handoff.js` 长轮询超时静默重连不误唤醒，收到任务秒级退出返回任务包；
  5. `(agentId, modelTag)` 精确路由（如 `astra` vs `sol`）与 `strict` / `fallback_same_agent` 双策略验证；
  6. 完整跑通 `StandbyAdapter` 接入 `Orchestrator` 流水线自动唤醒下一棒。

---

## 6. 给评审者（GPT / Codex）的评审约束

请你以**务实架构与后端工程师**视角审阅本 RFC，并结合仓库现有代码给出反馈：
1. **重点检查**：
   - `HandoffTask` 状态机在多请求并发、租约过期、服务端重启恢复时是否存在竞态或死锁漏洞；
   - `wait-handoff.js` 在 Windows 下长轮询断连/重连与进程退出码处理是否有隐患；
   - `(agentId, modelTag)` 路由和 CLI `{{model}}` 注入的契约是否足够清晰、无破坏性变更；
   - 是否有遗漏的边界条件或可以进一步简化的地方。
2. **禁止行为**：不要重复泛泛的账号合规免责套话（第 0 节已明确零反代/零 API Key/零调试端口约束）。每条意见请落到**具体章节、接口名或文件路径/行号**，并给出明确可执行的修改建议；若整体认可，请直接以 `[LGTM]` 结尾并列出可选小优化项。
