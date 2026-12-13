# AgentRelay 总技术架构与接口契约文档

> 本文档与当前主线代码保持同步，覆盖 Monorepo 模块分层、编排引擎与上下文工程、`.agent-hub/` 协作协议、驱动适配器、REST / WebSocket / MCP 契约、前端设计系统以及防膨胀开发红线。

---

## 1. 项目定位与核心设计原则

**AgentRelay** 是一个本地运行的多 AI Agent 接力编排与可视化控制塔，用于在同一代码工作区内连接 **Antigravity、Claude Code、Codex、deepseekharness**（并支持零侵入拓展任意自定义 CLI 或 OpenAI-Compatible API Agent），消除手工 `Ctrl+C / Ctrl+V`。

### 核心设计原则
1. **全栈 TypeScript（零 Python 依赖）**：基于本机 Node.js + npm workspaces，支持 `start.bat` 与无黑框 `AgentRelay.vbs` 一键启动、单实例复用与关闭最后页面后智能自动退出。
2. **前后端彻底解耦**：`packages/shared` 定义统一协议契约；`packages/server` 提供编排引擎、REST API 与 WebSocket；`packages/mcp` 提供本地 stdio MCP 桥接；`packages/web` 纯消费 API，方便随时换肤、重构或套壳桌面端。
3. **合规与防风控护栏**：仅调用官方原生 CLI 非交互模式或用户自配兼容 API；工作区串行写手、可配置冷却间隔（Cooldown）、最大打回轮次/动态跳数熔断（`maxRounds` / `maxHops`）。
4. **外置 Hub + 代码级上下文瘦身**：在目标工作区内维护 `.agent-hub/`（自动追加至 `.gitignore`），通过 **`INDEX.md` 轻索引（≤ 30 行） + 每 Agent 已读游标 + 长交接原件落盘文件引用 + 同步骤已验证会话续接增量（`resume_delta`）** 显著降低重复 Token 消耗，同时保持关键信息无损可回溯。
5. **彻底拒绝原始思维链（CoT）采集**：所有适配器严格丢弃上游 `thinking` / `reasoning` / `thought` 块，绝不落盘或跨模型传递；对外仅使用透明公开的 `[INTENT]` / `[DID]` 行动简报。
6. **自动唤醒 + 异常介入（Exception-only HITL）**：默认全自动接力，仅在遇到 `[NEED_HUMAN]`、门禁/验收未通过、续接失败暂停、超轮次或关闭自动交棒时暂停并通知人类决策。
7. **外交官对线模式（Negotiator）**：支持 Antigravity 携带硬性约束与 Codex/GPT 多轮对线，自动识别并拦截泛泛安全空话（Fluff Detection），逼出具体文件/行号级可执行意见或 `[LGTM]`。

---

## 2. 系统全景架构

```mermaid
flowchart LR
    UI["Web 控制塔 (React + Vite + Tailwind v4)"]
    WS["REST API + WebSocket (/api, /ws)"]
    ORCH["Orchestrator 核心调度状态机"]
    PB["promptBuilder (上下文瘦身/去重/续接增量)"]
    PF["preflight (步骤解析/发车预检)"]
    AC["acceptance (门禁执行/验收证据链)"]
    REG["AdapterRegistry (7 种驱动 + Simulator)"]
    HUB["HubManager (.agent-hub/ 读写与游标)"]
    GIT["GitManager (Diff / 快照)"]
    MCP["@agent-relay/mcp (stdio MCP Server)"]
    DESK["桌面端待命会话 (Antigravity / IDE)"]
    CLIS["原生 CLI / API (agy, claude, codex, deepseek, openai-compat)"]

    UI <--> WS
    WS <--> ORCH
    ORCH --> PB
    ORCH --> PF
    ORCH --> AC
    ORCH --> REG
    ORCH <--> HUB
    ORCH <--> GIT
    REG --> CLIS
    REG <--> DESK
    DESK <--> MCP
    MCP <--> WS
```

---

## 3. Monorepo 目录结构与模块职责

```text
AgentRelay/
├── package.json                       # npm workspaces 入口 (build / dev / test)
├── tsconfig.base.json                 # 共享 TS 编译基线
├── start.bat                          # Windows 一键安装/构建/启动脚本 (支持 --check)
├── AgentRelay.vbs                     # Windows 无黑框静默启动器（单实例复用 + 智能随窗退出）
├── docs/
│   ├── ARCHITECTURE.md                # 本文档：系统总架构与接口契约
│   ├── HANDOFF-automatic-gate-rework.md # 门禁失败自动返工前后端契约交接说明
│   └── RFC-002-standby-claim-ack-and-model-routing.md  # 桌面待命领单与模型路由专项设计
├── data/                              # 本地控制塔持久化数据目录（默认不提交）
│   ├── agents.json                    # Agent 成员配置（内置 4 家 + 自定义拓展）
│   ├── roles.json                     # 角色帽子库（内置 8 顶 + 自定义帽子）
│   ├── pipelines.json                 # 流水线模板（内置 3 条 + 自定义模板）
│   ├── workspace.json                 # 当前工作区与最近工作区历史
│   ├── runs.json                      # 运行记录索引与状态快照
│   ├── run-events/<runId>.jsonl       # 按运行隔离的原始事件流（支持字节游标分页）
│   └── mcp-token                      # 本地 MCP Bearer 凭据文件
└── packages/
    ├── shared/                        # @agent-relay/shared：前后端与 MCP 共享契约类型与工具函数
    │   └── src/index.ts
    ├── server/                        # @agent-relay/server：本地控制塔核心引擎与服务 (默认端口 4789)
    │   └── src/
    │       ├── index.ts               # Express + WS 启动、本地鉴权、单实例与智能随窗关机
    │       ├── config/
    │       │   ├── store.ts           # 配置与运行状态持久化、内置 Agent/Role/Pipeline 种子
    │       │   └── localAccess.ts     # 本地回环校验、HttpOnly Cookie 会话、MCP Token 校验
    │       ├── routes/api.ts          # REST API 与 /api/mcp/* 桥接端点
    │       ├── engine/
    │       │   ├── orchestrator.ts    # 核心状态机调度、步骤执行循环、暂停/恢复/取消与遥测聚合
    │       │   ├── promptBuilder.ts   # 三档上下文组装、同轮去重、长交接外置与 resume_delta 校验
    │       │   ├── preflight.ts       # 流水线步骤解析、单步覆盖校验与发车前就绪预检
    │       │   ├── acceptance.ts      # 门禁命令执行、变更文件采集与可追溯验收证据评估
    │       │   ├── protocol.ts        # 协议标签解析 ([DONE]/[INTENT]/[DID] 等) 与安全空话检测
    │       │   ├── guardrails.ts      # 冷却间隔、超时与熔断护栏
    │       │   ├── standbyBroker.ts   # 桌面待命会话登记、模型匹配、任务派发与租约管理
    │       │   ├── sessionUsage.ts    # Codex 会话累计用量基线维护与续接差值记账 (codex:session-delta)
    │       │   ├── taskDraft.ts       # 圆桌转任务规划协议提示与步骤白名单校验（最多 12 步）
    │       │   └── discussionManager.ts # 独立圆桌状态机（两档权限、独立征询、置顶、转任务、流水线双向转交与沉淀）
    │       ├── adapters/
    │       │   ├── registry.ts        # 适配器注册中心（按圆桌权限校验驱动能力）
    │       │   ├── base.ts            # CLI 进程管理、参数构建、Windows Codex MXC 偏好、会话续接与零 CoT 行解析
    │       │   ├── antigravity.ts     # Antigravity CLI (`agy`) stream-json、会话续接与 Windows 系统代理自动透传
    │       │   ├── antigravityDesktop.ts # Windows Antigravity 桌面端自动拉起与待命预填
    │       │   ├── claude.ts          # Claude Code CLI (`claude -p --output-format stream-json`)
    │       │   ├── codex.ts           # Codex CLI (`codex exec --json`)
    │       │   ├── deepseek.ts        # deepseekharness CLI 驱动
    │       │   ├── customCli.ts       # 自定义命令行适配器
    │       │   ├── openaiCompat.ts    # OpenAI-Compatible HTTP API 适配器
    │       │   ├── standbyBridge.ts   # 桌面待命桥接驱动（通过 StandbyBroker 派单）
    │       │   └── simulator.ts       # 免 CLI 零成本演练模拟器
    │       ├── hub/
    │       │   ├── hubManager.ts      # .agent-hub/ 初始化、游标、交接原件与清理
    │       │   ├── safePath.ts        # 工作区路径规范化与防符号链接逃逸校验
    │       │   └── gitManager.ts      # Git Diff 解析与自动/手动快照
    │       ├── doctor/doctor.ts       # 环境自检、模型探测 (含 agy models / ~/.codex 缓存) 与真实执行验证
    │       └── __tests__/
    │           ├── engine.test.ts     # 全链路集成与回归测试（80+ 用例）
    │           ├── gateRetry.test.ts  # 门禁失败自动返工、轮次预算与防跳过专项测试
    │           ├── sessionUsage.test.ts # Codex 会话累计差值记账与水位基线测试
    │           └── discussion.test.ts # 圆桌权限/会话/置顶/独立征询/转任务与流水线回流测试
    ├── mcp/                           # @agent-relay/mcp：桌面端 stdio MCP Server 与长轮询脚本
    │   └── src/
    │       ├── index.ts               # JSON-RPC stdio MCP 服务器，暴露 10 个 relay_* 工具
    │       ├── wait-handoff.ts        # 桌面待命长轮询脚本（领单后输出凭据并退出）
    │       └── __tests__/mcp.test.ts  # MCP 协议与端到端 stdio 传输测试
    └── web/                           # @agent-relay/web：React 19 + Vite + Tailwind v4 控制塔前端
        ├── tests/
        │   └── discussionMerge.test.mjs # 圆桌房间快照按 revision 合并单元测试
        └── src/
            ├── App.tsx                # 三栏主框架（可折叠左侧栏 + @container 主区 + 可折叠调宽右侧检查器）
            ├── theme/tokens.css       # Claude 暖色双主题（暖炭暗色 / 暖米白浅色）语义变量
            ├── hooks/
            │   ├── useRelayStore.ts   # 全局状态、REST 调用、WS 实时订阅与断线重连
            │   └── useTheme.ts        # 明暗主题持久化与系统偏好联动
            ├── api/client.ts          # 强类型 REST 客户端与会话 Cookie 建立
            ├── utils/
            │   ├── agentStyle.ts      # Agent 视觉色标、状态徽章与时间格式化
            │   └── discussionMerge.ts # HTTP/WS 圆桌快照版本合并（防乱序覆盖）
            └── components/
                ├── Sidebar.tsx        # 可折叠窄图标轨导航栏（圆桌对话 + 指挥台）、工作区切换、待命状态、明暗切换与退出服务
                ├── discussion/        # 首屏「圆桌对话」工作台（0→1 讨论、沉淀与流水线双向协同）
                │   ├── DiscussionWorkspace.tsx  # 话题列表、居中聊天流、置顶/转任务、流水线关联横幅与一键去开工
                │   ├── DiscussionComposer.tsx   # 多选成员、帽子分工、Codex 思考强度、两档权限切换、独立征询与急停
                │   ├── DiscussionModals.tsx     # 置顶写入确认、转任务草稿、询问原执行者与带回原任务重跑弹窗
                │   └── WorkspaceDocsDrawer.tsx  # plan.md / rules.md 沉淀编辑、自定义 .md 写入与流水线战报抽屉
                ├── PipelineHeader.tsx # 顶部任务切换、步骤进度条、暂停/继续/急停控制
                ├── MissionControl.tsx # 指挥台主容器（发起台、预检卡、审批/门禁阻塞卡、转交圆桌与双标签视图）
                ├── mission/           # MissionControl 子模块
                │   ├── missionUtils.ts        # 步骤克隆/归一化/比对、耗时与用量格式化、标签映射
                │   ├── MissionWidgets.tsx     # ModelInput、ToggleSwitch、StepRoleBadge
                │   ├── PreflightPanel.tsx     # 异常优先极简预检面板（常显实测门禁计划、折叠就绪项与高亮阻塞）
                │   ├── PipelineStepEditor.tsx # 可视化步骤编辑器（增删改排序、门禁自动返工开关、Codex 思考强度）
                │   ├── StepBriefCard.tsx      # 步骤行动简报、验收证据链、模型/思考强度与会话水位条
                │   └── EventRow.tsx           # 实时日志条目与协议标签高亮渲染
                ├── DirectChannel.tsx  # 点对点私聊与外交官对线记录视图
                ├── McpBridgePanel.tsx # MCP 配置生成、待命唤醒词与角色切换器
                ├── DoctorPanel.tsx    # 环境自检、连通测试与真实执行验证面板
                ├── AgentManager.tsx   # Agent 成员配置（CLI 权限分级、能力备注、Codex 思考强度、模型探测）与角色帽子库
                ├── AntigravityStandbyControls.tsx # Antigravity 桌面端一键拉起待命控件
                ├── RightInspector.tsx # 可折叠窄图标轨 / 拖拽调宽 / 一键宽屏的 .agent-hub & Git Diff 检查器
                ├── WorkspaceModal.tsx # 工作区切换弹窗
                ├── ToastContainer.tsx # 全局通知气泡
                └── ui/
                    ├── AgentAvatar.tsx # 内置 4 家品牌矢量 SVG 图标（OpenAI / Claude / Antigravity / DeepSeek）与自定义回退
                    ├── Select.tsx      # Claude 风格 Portal 自定义下拉（防裁切、键盘导航）
                    ├── Combobox.tsx    # 可搜索模型选择器（支持手输与关键词筛选）
                    └── RoleIcon.tsx    # 极简线性单色角色图标（兼容旧 Emoji 与角色 ID）
```

---

## 4. 工作区 `.agent-hub/` 协议与上下文工程

在目标项目根目录下自动初始化 `.agent-hub/`（并幂等追加至 `.gitignore`，所有读写经过路径规范化与防符号链接逃逸校验）：

```text
<target-workspace>/.agent-hub/
├── INDEX.md                      # 严控 <= 30 行：置顶红线摘要 + 目录索引
├── state.json                    # 各 Agent 已读游标 watermarks、待命交棒任务队列与租约状态
├── public/
│   ├── rules.md                  # 项目置顶共识与协作红线
│   ├── plan.md                   # 当前技术方案文档
│   └── feed.jsonl                # 公共广场广播与阶段战报（每行 JSON，单调递增 seq）
├── direct/
│   └── <channelId>.jsonl         # 点对点私聊/对线记录（如 antigravity__codex）
├── discussions/
│   ├── index.json                # 圆桌话题摘要索引（按 updatedAt 倒序）
│   └── <roomId>.json             # 单话题完整圆桌消息与会话续接状态（与 public/feed.jsonl 物理隔离）
└── runs/
    └── <runId>/
        ├── decisions.json        # 结构化运行决策、排除方案、人类限制与验证记录（滚动保留最新 12 条）
        ├── decisions.md          # 人类与 Agent 可读的运行决策摘要
        ├── handoffs/
        │   └── 01-<step>.md      # 完整无截断交接原文（按步骤与轮次编号落盘）
        └── gates/
            └── 01-<step>-r1.log  # 门禁命令完整原始日志（供按需排查，Prompt 仅注入裁剪后堆栈）
```

### 上下文拼装与瘦身策略（`promptBuilder.ts` + `acceptance.ts`）
每次唤醒 Agent 时，根据步骤配置与会话状态自动选择三种上下文模式之一，并记录 `PromptDeliverySnapshot` 供前端展示：

1. **`lightweight`（轻量上下文）**：仅注入用户指令、当前步骤指令与必要约束，跳过无关历史与项目公告（适合简单单步问答；含门禁或审查的步骤会自动升级保留必需上下文）。
2. **`standard` / `full`（完整上下文）**：
   - 角色基础说明 + 当前所戴角色帽子 Prompt；
   - `rules.md` + `INDEX.md` 轻索引 + 当前运行 `decisions.md`；
   - **已读游标增量**：只注入 `feed.jsonl` 中 `seq > watermarks[agentId]` 的未读新消息（无新消息则 0 注入）；
   - **同轮去重**：对短交接、决策记录与公共简报按归一化语句去重，避免重复粘贴，同时保留相反决定与所有独立约束；
   - **长交接文件外置（`file_ref`）**：CLI 驱动下交接超过 `4,000` 字符时自动落盘 `.agent-hub/runs/<runId>/handoffs/`，Prompt 内仅传文件路径指针与简报；API 驱动（`openai-compat`）在输入上限内（默认 `64,000` 字符）直传全文，超限时暂停等待人工处理而绝不静默截断；
   - **超长门禁/报错日志代码级智能裁剪（`pruneGateLogOutput`）**：当门禁输出超过预算时，完整原件落盘 `.agent-hub/runs/<runId>/gates/`，Prompt 与验收摘录仅保留「头部命令 + 关键 Error/Fail 堆栈上下文 + 尾部汇总 + 完整日志路径」，避免数千行测试噪声污染上下文。
3. **`resume_delta`（同步骤已验证会话续接增量 + 水位熔断轮换）**：
   - 当同一步骤复用同一 Agent、工作区与未变更系统提示词，且已捕获有效 `cliSessionId`（支持 `claude-cli` `--resume`、`codex-cli` `exec resume`、`antigravity-cli` `--conversation`）时，省略未变的 `rules.md` / `INDEX.md`，仅发送新增审查意见、失败门禁裁剪摘录、变更规则、新交接与未读消息。
   - **水位熔断与自动换新会话（`evaluateSessionWaterline`）**：持续追踪同步骤单会话的实测/估算输入 Token 水位（默认上限 `120k` Token，75% 起预警）与闲置时长（默认缓存 TTL `30` 分钟），前端步骤卡片实时展示会话水位条；一旦超过阈值或闲置超时，自动放弃旧 `sessionId` 并切换为携带最新交接文件指针与 `decisions.md` 的全新干净会话，防止上下文腐化与高额重算。
   - 续接失败时按运行策略执行 **`pause_on_fail`**（默认，保留未读游标暂停确认，批准后自动新开完整会话重跑本步）或 **`fallback_fresh`**（自动回退完整上下文新开会话）。

---

### 圆桌与任务的状态边界

- **两档圆桌权限与会话隔离**：`discussionManager.ts` 为每个话题维护 `permissionLevel: 'full' | 'readonly'`（新建与历史旧房间默认 `'full'`）以及递增 `revision`；`'full'` 模式默认放开 CLI 工具与联网权限（同时解锁 `deepseek-cli` / `custom-cli`），并在系统提示词最顶端注入最高优先级不改源码纪律；切到 `'readonly'` 时走原生只读沙箱并自动重置各成员会话。前端 `discussionMerge.ts` 按 `revision` 合并 HTTP 与 WebSocket 快照，避免过时响应覆盖完成状态；独立征询隔离成员会话，暂存本轮回答，不向其他成员流式公开。
- **圆桌转执行任务**：`POST /api/discussions/:id/task` 生成可编辑草稿。直接引用在本地完成，整理与规划使用新的只读会话；只有规划时才传入成员能力备注（`capabilityNote`）与步骤协议。`taskDraft.ts` 校验步骤（最多 12 步），启动后在 `RunRecord.discussionSource` 保留来源房间、版本和消息标识。
- **流水线与圆桌双向转交**：暂停或等待人工介入时可通过 `POST /api/runs/:runId/discuss` 转交圆桌并记录暂停位置。询问原执行者（`POST /api/discussions/:id/ask`）与恢复操作互斥，只续接已核实会话并独立记账；带回结论（`POST /api/discussions/:id/return`）时重新校验关联，以 `inject` 重跑当前步骤，不跳过验收。
- **Codex 会话差值记账**：`sessionUsage.ts` 保存 Codex 会话累计值，续接使用差值（`codex:session-delta`）。缺少上次基线时，该次用量未知，后续从新基线计算。水位参考最近一轮输入及提示词估算，单轮可能含多次请求，无法精确表示模型剩余上下文。历史任务不回填。

## 5. Agent 驱动层与通信协议

### 5.1 内置与可拓展驱动（`AdapterDriverType`）

| 驱动 ID | 适用对象 | 调用方式 / 特点 | 会话续接 |
| :--- | :--- | :--- | :---: |
| `antigravity-cli` | Antigravity CLI (`agy`) | `agy -p "{{prompt}}" --output-format stream-json`，支持权限分级（`--dangerously-skip-permissions` / `--mode accept-edits` / `--mode plan --sandbox`），Windows 自动透传系统 HTTP 代理至 `HTTPS_PROXY`，不传 `--agent` 避免配额倍率坑 | `--conversation <id>` |
| `claude-cli` | Claude Code | `claude -p "{{prompt}}" --output-format stream-json`，支持权限分级（`--dangerously-skip-permissions` / `--permission-mode acceptEdits` / `--permission-mode plan`） | `--resume <id>` |
| `codex-cli` | OpenAI Codex CLI | `codex exec --json "{{prompt}}"`，支持权限分级（bypass / `-s workspace-write` / `-s read-only`）、Windows 默认 `prefer_mxc=true`、原生思考强度 `-c model_reasoning_effort=<low\|medium\|high\|xhigh>` 与会话差值记账 | `exec resume <id>` |
| `deepseek-cli` | deepseekharness (`dsh`) | 支持 `--profile headless --json -` 通过 stdin 接收完整指令，提取终态回复 | — |
| `custom-cli` | 任意本地 CLI 工具 | 自定义命令与 `{{prompt}}` / `{{workspace}}` / `{{model}}` 参数模板 | — |
| `openai-compat` | 任意 OpenAI 兼容 API | 读取环境变量中的 API Key（不明文落盘），支持流式与输入上限保护 | — |
| `standby-bridge` | 桌面端在线待命会话 | 通过 `StandbyBroker` + MCP 领单/确认机制派单，支持严格模型匹配或同 Agent 回退 | — |
| `simulator`（模式） | 零成本演练 | 勾选演练模式或成员设为 `simulate` 时启用，完整模拟接力、打回与外交官纠偏 | — |

### 5.2 结构化协议标记（`protocol.ts`）

Agent 在回复中可附带以下标记，由引擎确定性解析（代码围栏或计划示例中的非终态标签不会误触发完成）：

- `[DONE]` — 当前步骤完成，进入门禁/验收检查后自动唤醒下一棒
- `[LGTM]` — 审查通过，结束当前审查循环
- `[CHANGES_REQUESTED]` — 审查不通过，携带意见打回目标步骤返工
- `[INTENT: <一句话>]` — 公开行动意图（本轮打算做什么）
- `[DID: <一句话>]` — 公开行动简报（实际改了什么、关键取舍）
- `[DECISION: <结论>]` — 沉淀到本轮 `decisions.md` 的架构/实现决策
- `[REJECTED: <排除方案>]` — 记录已否决方案，避免后续轮次反复试错
- `[VERIFIED: <验证事实>]` — 记录模型自述验证项（仍与实测门禁区分标注）
- `[HANDOFF @<agentId>: <原因>]` — 动态委派模式交棒给指定 Agent
- `[NEED_HUMAN: <问题>]` — 立即暂停并向人类指挥官请求决策
- `[PUBLIC_NOTE: <摘要>]` — 向公共广场追加一条精简战报

---

## 6. 发车预检、可追溯验收证据与遥测

1. **发车预检（`preflight.ts` / `POST /api/runs/preflight`）**：
   - 发起任务前检查每一步的 Agent 启用状态、CLI/桌面待命就绪情况、模型匹配性（含 `strictModel` 约束与 `allowAgentSubstitution` 授权）以及实测门禁与返工计划（`StepGatePlan` / `gateConfigurationErrors`），生成 `configFingerprint`；
   - 只要存在非跳过门禁步，预检面板始终展示完整门禁命令、必测/可选级别与自动返工上限；预检未完成或失败时禁止发车，发车时校验指纹防陈旧配置（过期返回 HTTP `409`）。
2. **可追溯验收证据与门禁自动返工（`acceptance.ts` + `orchestrator.ts`）**：
   - 将所有验收项区分来源记录为 `AcceptanceEvidence`：`gate_command`（真实门禁命令退出码与输出）、`review_agent`（代码审查结论）、`human_approval`（人工放行）、`output_protocol`（协议校验）、`model_self_report`（模型自述）。
   - 审查步可按需开启「门禁失败时打回实现步」（`retryOnGateFailure`），与 `CHANGES_REQUESTED` 共用 `maxRounds` 预算，失败时携带裁剪后的真实门禁证据自动打回 `rejectTargetStepId` 返工复验；超时或无法启动时直接暂停，不盲目返工。
   - 必测门禁未通过导致暂停时记录 `StepExecution.approvalBlockedReason`，前端隐藏「批准继续」并展示门禁日志入口，防止纯批准跳过失败门禁；自定义 `acceptance.criteria` 未闭环前同样暂停交由人类确认。
3. **运行遥测（`computeRunTelemetrySummary` + `sessionUsage.ts`）**：
   - 汇总每轮真实/演练回合数、底层重连次数（stdout/stderr 同次去重）、原始日志条数、累计执行耗时及任务级 Token 用量覆盖度；Codex 续接回合自动按累计基线求差值（`codex:session-delta`），询问原执行者单独计入 `RunRecord.consultations`。

---

## 7. 安全边界、REST API、WebSocket 与 MCP 契约

### 7.1 本地访问与认证边界（`localAccess.ts`）
- 控制塔默认仅监听 `127.0.0.1:4789`，拒绝非本地回环与跨源请求。
- **Web 控制台鉴权**：页面加载后通过同源 `POST /api/session`（校验 `Sec-Fetch-Site: same-origin` 与 `X-AgentRelay-Session: 1`）换取 `HttpOnly`、`SameSite=Strict` 会话 Cookie，所有 `/api/*` 与 `/ws` 复用该会话。
- **MCP 鉴权**：所有 `POST /api/mcp/*` 端点要求 `Authorization: Bearer <token>`（凭据存于 `data/mcp-token`，MCP 客户端通过 `--token-file` 读取），且仅允许访问控制台已登记的工作区。
- **智能随窗退出**：由 `start.bat` / `AgentRelay.vbs` 启动且开启 `autoExitOnClose` 时，通过 WebSocket 心跳与 `pagehide` 监测页面存活；最后一个控制台页面关闭且无活跃运行任务后自动优雅释放端口退出。

### 7.2 REST Endpoints（`/api/...`）

| 分组 | 方法与路径 | 说明 |
| :--- | :--- | :--- |
| **系统与会话** | `POST /api/session` | 建立本地控制台 HttpOnly 会话 Cookie |
| | `GET /api/health` | 健康检查（返回构建指纹 `X-AgentRelay-Build` 与自动退出标志） |
| | `POST /api/shutdown` | 侧栏一键优雅关闭本地后台服务 |
| **工作区** | `GET /api/workspace` | 获取当前目标工作区、最近工作区列表与 Git 状态 |
| | `POST /api/workspace` | 切换/初始化目标工作区（自动初始化 `.agent-hub/`） |
| **Agent 成员** | `GET /api/agents` | 获取全部 Agent 配置（内置 4 家 + 自定义） |
| | `POST /api/agents` | 新增自定义拓展 Agent（`custom-cli` / `openai-compat`） |
| | `PUT /api/agents/:id` | 更新 Agent 配置（命令、参数模板、默认帽子/模型、模式、冷却/超时） |
| | `DELETE /api/agents/:id` | 删除自定义 Agent（内置 4 家受保护） |
| | `POST /api/agents/:id/discover-models` | 实时探测可用模型列表（支持 `agy models`、OpenAI `/models` 等） |
| | `POST /api/agents/antigravity/desktop-standby` | Windows 拉起 Antigravity 桌面端并预填待命指令 |
| **角色帽子库** | `GET /api/roles` | 获取角色帽子列表（内置 8 顶 + 自定义） |
| | `POST /api/roles` | 新增自定义角色帽子 |
| | `PUT /api/roles/:id` | 编辑角色帽子名称、图标、简介、标签与 Prompt |
| | `DELETE /api/roles/:id` | 删除自定义角色帽子（内置受保护） |
| **环境自检** | `GET /api/doctor` | 全面检测 Node、Git 及各 Agent CLI / 桌面端就绪状态 |
| | `POST /api/doctor/test/:id` | 单 Agent 连通性测试 |
| | `POST /api/doctor/verify-execution/:id` | 单 Agent 真实端到端执行验证 |
| **圆桌对话** | `GET / POST /api/discussions` | 获取当前工作区圆桌话题列表 / 新建话题（默认 `permissionLevel: 'full'`） |
| | `GET / PATCH / DELETE /api/discussions/:id` | 读取话题详情 / 更新参与者、权限档位、帽子开关、Codex 思考强度与熔断上限 / 删除话题 |
| | `POST /api/discussions/:id/messages` | 发送人类消息并启动 1v1、多人接力或独立征询（`independent: true`）讨论 |
| | `POST /api/discussions/:id/pin` | 置顶/取消置顶圆桌消息并支持确认后写入公共方案或规则 |
| | `POST /api/discussions/:id/task` | 基于选中消息生成可编辑执行任务草稿（直接引用 / 整理 / 规划步骤） |
| | `POST /api/discussions/:id/ask` | 在关联任务暂停期间，向原执行者发起只读会话续接询问（独立记账） |
| | `POST /api/discussions/:id/return` | 校验关联与暂停状态后，以 `inject` 将圆桌结论带回原任务重跑当前步骤 |
| | `POST /api/discussions/:id/stop` | 立即中止当前发言 CLI 子进程并清空后续排队 |
| | `POST /api/discussions/:id/distill` | 汇总生成 `plan.md` / `rules.md` / 自定义 `.md` 草稿（不自动覆盖磁盘） |
| **Hub 公共区** | `GET /api/hub/overview` | 获取 `.agent-hub/` 文件树、`INDEX.md`、`rules.md`、广场消息、私聊频道与游标 |
| | `GET /api/hub/file?path=<relPath>` | 安全只读读取 `.agent-hub/` 下指定文件 |
| | `GET / PUT /api/hub/plan` | 读取与显式保存 `.agent-hub/public/plan.md` |
| | `PUT /api/hub/workspace-doc` | 安全写入 `plan.md`、`rules.md` 或工作区相对 `.md` 文档（防路径穿越与符号链接越界） |
| | `PUT /api/hub/rules` | 更新置顶项目共识 `rules.md` |
| | `POST /api/hub/broadcast` | 向公共广场发送全局广播（支持置顶） |
| | `DELETE /api/hub/public` | 批量清理广场消息（支持仅清已结束任务 / 保留置顶 / 清空全部，保持 `seq` 单调递增） |
| | `DELETE /api/hub/public/:id` | 删除单条公共广场消息 |
| | `GET /api/hub/direct/:channelId` | 读取指定点对点私聊/对线频道记录 |
| **Git 集成** | `GET /api/git/diff` | 获取工作区变更文件列表与统一 Diff |
| | `POST /api/git/snapshot` | 手动触发工作区 Git 快照 |
| **流水线模板** | `GET /api/pipelines` | 获取内置与自定义流水线模板 |
| | `POST /api/pipelines` | 保存/新建自定义流水线模板 |
| | `DELETE /api/pipelines/:id` | 删除自定义模板（内置模板受保护） |
| **任务运行** | `GET /api/runs` | 获取运行历史列表 |
| | `GET /api/runs/:runId` | 获取单次运行完整状态、步骤、回合与遥测 |
| | `GET /api/runs/:runId/events?limit=&before=` | 按字节游标分页读取历史原始事件流 |
| | `POST /api/runs/preflight` | 发车前就绪预检（返回阻塞项、可执行解决方案与配置指纹） |
| | `POST /api/runs` | 发起新任务（支持 `customSteps`、单步覆盖、`contextMode`、`resumeFallbackPolicy` 等） |
| | `POST /api/runs/:runId/discuss` | 将暂停或等待人工介入的任务转交圆桌讨论并建立双向关联 |
| | `POST /api/runs/:runId/resume` | 人工介入恢复（`approve` / `reject` / `inject` + 反馈或目标 Agent） |
| | `POST /api/runs/:runId/pause` | 暂停运行 |
| | `POST /api/runs/:runId/cancel` | 紧急停止运行并清理活跃子进程/门禁 |
| **待命与 MCP** | `GET /api/standby/status` | 获取在线桌面待命会话、模型标签与忙闲状态 |
| | `GET /api/mcp/config` | 生成桌面端 MCP 接入配置与待命唤醒词 |
| | `POST /api/mcp/*` | 供 `@agent-relay/mcp` 调用的 10 个中继端点（Bearer 认证） |

### 7.3 WebSocket（`/ws`）
服务端向所有已鉴权客户端广播 `WsEnvelope<T>`，包含 10 类事件：
- `run:updated` — 运行状态、步骤进度、遥测或验收证据变更
- `agent:event` — 实时执行事件（日志、工具调用、文件变更、重连、`need_human` 等）
- `discussion:updated` — 圆桌话题状态、当前发言人、配置或停机原因变更
- `discussion:message` — 圆桌新增人类/Agent/系统消息
- `discussion:stream` — 圆桌当前发言人的实时活动/进度流（严禁透传思维链）
- `hub:public_message` — 公共广场新增消息
- `hub:direct_message` — 私聊/对线频道新增消息
- `hub:index_updated` — `.agent-hub/INDEX.md`、文档落盘或广场清理后状态刷新
- `standby:updated` — 在线待命端列表与忙闲状态变更
- `notification` — 控制塔重要提醒（人工介入、门禁失败、任务完工）

### 7.4 本地 MCP 工具清单（`packages/mcp`）
`@agent-relay/mcp` 通过 stdio JSON-RPC 向桌面客户端暴露 10 个工具（租约与模型路由细节见 [RFC-002](./RFC-002-standby-claim-ack-and-model-routing.md)）：
- 只读与协作：`relay_read_hub`、`relay_read_file`、`relay_write_artifact`、`relay_post_public`、`relay_direct_send`、`relay_handoff`
- 领单与租约闭环：`relay_claim_handoff`、`relay_ack_handoff`、`relay_fail_handoff`、`relay_renew_handoff`
- 长轮询待命脚本：`packages/mcp/dist/wait-handoff.js`（调用 `POST /api/mcp/wait-handoff`）

---

## 8. 前端设计系统与交互架构

1. **Claude 暖色双主题体系**：
   - 所有色板、表面层级、描边、阴影与 Diff 高亮集中在 [tokens.css](../packages/web/src/theme/tokens.css)（暖炭暗色 `#1a1917` / 暖米白浅色 `#f7f5f0` + 陶土主色 `#d97757`），由 [useTheme.ts](../packages/web/src/hooks/useTheme.ts) 管理切换与持久化。
2. **零原生割裂控件**：
   - 全站已彻底替换浏览器原生 `<select>` 与 `<datalist>`，统一使用 [Select.tsx](../packages/web/src/components/ui/Select.tsx)（Portal 浮层防裁切、触底自动翻转、键盘导航）、[Combobox.tsx](../packages/web/src/components/ui/Combobox.tsx)（可搜索模型选择器）与 [RoleIcon.tsx](../packages/web/src/components/ui/RoleIcon.tsx)（极简细线单色图标，兼容旧 Emoji）。
3. **容器响应式与灵活排布**：
   - [App.tsx](../packages/web/src/App.tsx) 为 `<main>` 启用 Tailwind v4 `@container`，全主区多列布局随剩余宽度动态折行，避免被右侧检查器挤压溢出；左侧 [Sidebar.tsx](../packages/web/src/components/Sidebar.tsx) 与右侧 [RightInspector.tsx](../packages/web/src/components/RightInspector.tsx) 均支持独立折叠为窄图标轨（48px / 40px）。
   - [RightInspector.tsx](../packages/web/src/components/RightInspector.tsx) 支持左边缘拖拽调宽（鼠标/触控，双击恢复默认，自动记忆）、顶栏一键宽屏、Diff 自动换行开关及点击文件快速滚动定位。
   - [MissionControl.tsx](../packages/web/src/components/MissionControl.tsx) 与 [WorkspaceDocsDrawer.tsx](../packages/web/src/components/discussion/WorkspaceDocsDrawer.tsx) 采用统一滚动区，避免展开面板顶出视口。

---

## 9. 二次开发与防“屎山”模块边界红线

为了防止后续迭代再次把核心文件写胖，任何人类或 AI 贡献代码时须遵守以下约束：

1. **后端引擎职责分离**：
   - 上下文拼装、去重、续接增量与交接外置 → 只改 `packages/server/src/engine/promptBuilder.ts`
   - 步骤解析与发车前检查 → 只改 `packages/server/src/engine/preflight.ts`
   - 门禁执行与验收证据评估 → 只改 `packages/server/src/engine/acceptance.ts`
   - 协议标签与空话检测 → 只改 `packages/server/src/engine/protocol.ts`
   - `orchestrator.ts` 仅负责顶层状态机调度、回合生命周期与事件广播，禁止直接堆砌大段纯计算或字符串模板。
2. **前端组件拆分原则**：
   - `MissionControl.tsx` 新增子面板/卡片时，独立放到 `packages/web/src/components/mission/` 下，保持主组件聚焦状态编排。
   - 通用交互控件一律沉淀到 `packages/web/src/components/ui/`，禁止在业务页面引入原生 `<select>` / `<datalist>` 或硬编码色值（必须使用 `tokens.css` CSS 变量）。
   - 主工作区内的响应式断点优先使用容器查询（`@lg:` / `@2xl:` / `@3xl:`），而非仅依赖视口断点（`md:` / `lg:`）。
3. **新增 Agent 拓展方式**：
   - 免代码：在网页端「成员与角色 → + 新增自定义 Agent」使用 `custom-cli` 或 `openai-compat`。
   - 代码插件：在 `packages/server/src/adapters/` 实现 `AgentAdapter` 并在 `registry.ts` 注册。
4. **提交前必跑门禁**：
   - 任何代码改动完成后必须运行 `npm run build && npm test`，确认 4 个 workspace 编译零错误、全套服务端、MCP 与前端测试 100% 通过。
