# AgentRelay 架构与接口契约文档

## 1. 项目愿景与设计原则
AgentRelay 是一个本地运行的多 AI Agent 协作编排与可视化工作台，连接 **Antigravity、Claude Code、Codex、deepseekharness**（并可零侵入拓展更多 CLI / API Agent），在同一个代码工作区内自动接力协作，彻底告别手动 Ctrl+C / V。

### 核心设计原则
1. **全栈 TypeScript（零 Python 依赖）**：基于本机已安装的 Node.js v24 + npm，双击 `start.bat` 即可一键启动。
2. **前后端彻底解耦**：`packages/shared` 定义统一协议契约；`packages/server` 暴露 REST + WebSocket；`packages/web` 纯消费 API，未来可随时魔改 UI、换肤或套壳 Tauri 桌面应用。
3. **合规与防风控护栏**：仅调用官方原生 CLI 非交互模式；强制串行执行（工作区同一时刻仅一个写手）、可配置冷却间隔（Cooldown）、最大轮次/跳数熔断（`maxTurns` / `maxHops`）。
4. **省 Token 的公共区机制**：目标工作区内创建 `.agent-hub/`（自动追加到 `.gitignore`），采用 **`INDEX.md` 轻索引（< 30 行） + 每 Agent 增量游标（Watermark）**，只注入未读增量，按需懒加载详情。
5. **自动唤醒 + 异常介入（Exception-only HITL）**：默认全自动流转，仅在遇到 `[NEED_HUMAN]`、门禁失败、超过最大打回轮次或全部完成时暂停并通知用户。
6. **外交官/对线模式（Negotiator）**：支持由 Antigravity 携带硬性约束去对接 Codex/GPT，自动拦截泛泛而谈的安全空话，逼出可执行代码或逐行 Diff 意见。

---

## 2. Monorepo 目录结构
```text
E:\AgentRelay\
├── package.json              # npm workspaces
├── tsconfig.base.json        # 共享 TS 编译基线
├── start.bat                 # Windows 一键启动并打开浏览器
├── docs\ARCHITECTURE.md      # 本架构文档
└── packages\
    ├── shared\               # 前后端共享类型契约 (@agent-relay/shared)
    ├── server\               # 编排引擎 + 适配器 + Hub + Git + REST/WS (@agent-relay/server)
    └── web\                  # 暗色系可扩展 React + Vite + Tailwind 工作台 (@agent-relay/web)
```

---

## 3. 工作区 `.agent-hub/` 协议
在用户选定的目标项目目录下维护：
```text
<target-workspace>\.agent-hub\
├── INDEX.md                  # 严控 <= 30 行：置顶红线 + 文件目录与一句话摘要
├── state.json                # 游标 watermarks (Record<agentId, lastMessageId>)、当前运行状态
├── public\
│   ├── rules.md              # 项目全局共识/红线（所有 Agent 共同遵守）
│   ├── plan.md               # 最新技术计划文档
│   └── feed.jsonl            # 公共区广播与战报（每行一个 PublicMessage JSON）
└── direct\
    └── <channelId>.jsonl     # 点对点私聊/对线记录（如 antigravity__codex）
```

### 唤醒时的上下文拼装策略（省 Token 核心）
每次唤醒 `agentId` 时，引擎按以下精简格式拼装 Prompt：
1. **角色与约束 System Preamble**（例如外交官约束、禁止泛泛安全空话、交棒协议标签）。
2. **`INDEX.md` 摘要**（极简目录索引，提醒 Agent 需要详情自行读对应文件）。
3. **公共区增量消息（Delta）**：仅提取 `feed.jsonl` 中 `seq > watermarks[agentId]` 的新消息；若无新消息则 0 注入。
4. **当前步骤任务指令 + 上一棒 Handoff 摘要 + 最近一次 `git diff --stat`**。
5. 完成后更新 `watermarks[agentId]`，若产出关键结论自动追加一条精简战报到 `feed.jsonl` 并刷新 `INDEX.md`。

---

## 4. 协议标记（Agent 间通信语法）
所有 Agent 在输出末尾可附带结构化协议标记（引擎通过正则/解析器提取）：
- `[DONE]` — 当前步骤顺利完成，可自动唤醒下一棒
- `[LGTM]` — 审查通过，结束审查循环
- `[CHANGES_REQUESTED]` — 审查不通过，打回上一棒修改（携带审查意见）
- `[HANDOFF @<agentId>: <reason>]` — 动态路由模式：主动交棒给指定 Agent
- `[NEED_HUMAN: <question>]` — 遇到歧义或需要人类决策，立即暂停并通知用户
- `[PUBLIC_NOTE: <summary>]` — 顺手向公共区广播一条精简战报

---

## 5. REST API & WebSocket 契约（默认端口 `4789`）

### REST Endpoints (`/api/...`)
- 控制塔默认绑定 `127.0.0.1`。浏览器通过同源 `POST /api/session` 获得 HttpOnly 会话 Cookie，REST 与 WebSocket 共用该会话。开发环境前端由本机 Vite 代理。
- MCP 工具端点要求本地 Bearer 凭据。控制台生成的配置会将 `--token-file` 指向数据目录内的 `mcp-token` 文件，且 MCP 只能访问控制台已登记的工作区。
- `POST /api/mcp/read-hub` 查看待接棒状态。通过 `claim-handoff` 领取，使用 `ack-handoff`、`fail-handoff` 或 `renew-handoff` 更新租约。桌面待命脚本调用 `POST /api/mcp/wait-handoff`，在获得领取凭据时结束。
- `GET  /api/health` — 健康检查
- `GET  /api/workspace` — 获取当前选定的目标工作区、最近工作区列表、Git 状态
- `POST /api/workspace` — 切换/初始化工作区 `{ path: string }`（自动初始化 `.agent-hub/` 与 `.gitignore`）
- `GET  /api/agents` — 获取所有已注册 Agent 配置（内置 4 家 + 用户自定义拓展）
- `PUT  /api/agents/:id` — 更新某个 Agent 配置（CLI 路径、模式 real/simulate、冷却时间、系统提示词、参数模板等）
- `POST /api/agents` — 新增一个自定义拓展 Agent（Custom CLI 或 OpenAI-Compatible API）
- `DELETE /api/agents/:id` — 删除自定义 Agent（内置 4 家不可删除）
- `GET  /api/doctor` — 运行环境自检（探测 4 家 CLI / 桌面端 / Git / Node，返回安装指引）
- `POST /api/doctor/test/:id` — 对单个 Agent 执行连通性测试
- `GET  /api/hub/overview` — 获取 `.agent-hub/` 文件树、`INDEX.md`、`rules.md`、公共区消息流、私聊频道列表
- `GET  /api/hub/file?path=<relPath>` — 读取 `.agent-hub/` 下指定文件内容
- `PUT  /api/hub/rules` — 更新公共区置顶共识 `{ content: string }`
- `POST /api/hub/broadcast` — 用户在公共区发全局广播 `{ content: string, pin?: boolean }`
- `GET  /api/hub/direct/:channelId` — 读取某个私聊/对线频道记录
- `GET  /api/git/diff` — 获取当前工作区 Git 变更文件列表与统一 Diff
- `POST /api/git/snapshot` — 手动触发一次 Git 快照（或读取快照记录）
- `GET  /api/pipelines` — 获取所有预设流水线模板
- `POST /api/pipelines` — 保存/新建自定义流水线模板
- `GET  /api/runs` — 获取任务运行历史列表
- `GET  /api/runs/:runId` — 获取单次运行详情（各步骤状态、日志、事件）
- `GET  /api/runs/:runId/events` — 使用 `limit` 和上一页返回的 `before` 分页读取更早的事件，历史事件按运行保存在 `data/run-events/`。
- `GET  /api/standby/status` — 获取在线待命会话及其模型、工作区和忙闲状态
- `POST /api/runs` — 发起新任务 `{ mode: 'pipeline' | 'dynamic', pipelineId?, entryAgentId?, prompt: string, workspacePath?: string, simulationMode?: boolean, autoApprove?: boolean }`
- `POST /api/runs/:runId/resume` — 人工介入后恢复运行 `{ action: 'approve' | 'reject' | 'inject', feedback?: string, nextAgentId?: string }`
- `POST /api/runs/:runId/pause` — 暂停运行
- `POST /api/runs/:runId/cancel` — 紧急停止

### WebSocket (`/ws`)
服务端向所有已连接客户端实时广播 JSON 事件 `WsEnvelope`：
- `run:updated` — 运行状态/步骤变更
- `agent:event` — 单个 Agent 实时事件（`thinking` / `tool_call` / `message` / `file_changed` / `need_human` / `done` / `error`）
- `hub:public_message` — 公共区新增广播/战报
- `hub:direct_message` — 私聊/对线区新增消息
- `hub:index_updated` — `.agent-hub/INDEX.md` 或文件树更新
- `standby:updated` — 待命端和忙闲状态更新
- `notification` — 重要提醒（需要人工介入、门禁失败、全部完工）

---

## 6. 拓展点清单（面向未来二次开发）
1. **新增 Agent**：实现 `AgentAdapter` 或直接在 UI 中通过 `custom-cli` / `openai-compat` 创建，写入 `data/agents.json` 即刻生效。
2. **自定义 UI 主题/布局**：前端所有色板集中在 `packages/web/src/theme/tokens.css`，面板均为独立组件，支持自由替换或新增侧栏模块。
3. **打包桌面端**：`packages/server` 生产模式直接托管 `packages/web/dist`，未来套 Tauri 只需指向本地端口或 sidecar。
