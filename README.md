# AgentRelay — 多 AI Agent 接力编排与可视化控制塔

**AgentRelay** 是一个本地运行的多 AI Agent 协作控制台，用于在同一个代码工作区内连接 **Antigravity、Claude Code、Codex、deepseekharness**（并支持零侵入拓展任意自定义 CLI 或 OpenAI-Compatible API Agent），彻底告别手工 `Ctrl+C / Ctrl+V`。

---

## 核心特性

1. **同一工作区接力 + 省 Token 公共区（`.agent-hub/`）**
   - 在目标项目根目录自动初始化 `.agent-hub/`（并自动加入 `.gitignore`）。
   - **轻索引（`INDEX.md` ≤ 30 行）+ 每 Agent 已读游标（Watermark）**：唤醒时仅注入极简目录索引与自上次唤醒后的增量新消息，绝不反复重喂历史上下文。
2. **全自动唤醒 + 异常介入（Exception-only HITL）**
   - 自动交棒开启时，Agent 必须返回明确的完成或交棒结果，并通过已配置的门禁检查。关闭自动交棒后，每一步完成时都需要人工批准。
   - 结果不明确、请求人工帮助或门禁失败时，控制台提供批准、重新执行和终止任务的操作。
3. **双轨沟通：公共区广场 + 私聊/对线区（外交官模式）**
   - **公共区广场**：置顶项目共识（`rules.md`）、阶段战报与人类全局广播。
   - **外交官对线模式（Antigravity ↔ Codex）**：由 Antigravity 携带硬性约束去对接 Codex，自动拦截泛泛而谈的安全空话并纠偏，逼出具体文件行号改动或 `[LGTM]`。
4. **双发起模式**
   - **预设流水线**：内置「标准开发流」「外交官对线流」「补测重构流」，支持自定义扩展。
   - **AI 动态委派**：由起始 Agent 输出 `[HANDOFF @agent: reason]` 自主决定下一棒唤醒谁，受 `maxHops` 熔断保护。
5. **角色帽子库（Role Presets）与透明行动简报（零 CoT 采集）**
   - **人帽解耦，3 秒换阵**：内置 8 顶中文角色帽子（中译中翻译官 / 系统架构师 / 后端工程专家 / 前端与审美专家 / 全栈编码主力 / 务实代码审查 / 严格安全审计师 / 测试与重构专家），发车前可按步骤随时临时切换执行 Agent 与所戴帽子，完全无需反复修改 Agent 全局 Prompt。
   - **彻底拒绝原始思维链（CoT）导出**：所有适配器严禁解析、落盘或跨模型传递原始 `thinking` / `reasoning` 思维链，杜绝反蒸馏误判风险；改为通过公开的 `[INTENT]`（打算做什么）与 `[DID]`（实际干了什么）行动简报向人类指挥官和下一棒透明汇报。
6. **本地 MCP、CLI 和兼容 API**
   - **桌面 MCP 桥接**在本机登记的工作区读写 `.agent-hub/`。使用控制台「MCP 桥接」生成的配置连接，控制塔通过本地凭据文件验证 MCP 请求。
   - **CLI 与兼容 API 驱动**支持工作区内串行执行、调用冷却以及轮次与跳数上限。模型访问和用量由所用厂商的客户端、认证方式及套餐决定。
7. **高度可拓展**
   - 前后端彻底解耦（REST + WebSocket + 共享 TypeScript 契约 `@agent-relay/shared`）。
   - 所有 UI 主题变量集中在 `packages/web/src/theme/tokens.css`，方便随时换肤或二次定制。

---

## 快速启动

### 方式一：双击一键启动（推荐）
直接双击根目录的 `start.bat`，会自动启动本地服务并打开浏览器访问：
> `http://127.0.0.1:4789`

用 `start.bat` 或 `AgentRelay.vbs` 打开控制台时，关闭最后一个页面后，后台会在当前任务结束后自动退出。

### 方式二：命令行开发模式

在仓库根目录打开两个终端。

```powershell
npm run dev:server   # 终端 1：后端 API + WS (端口 4789)
npm run dev:web      # 终端 2：前端 Vite 热更新 (端口 5173)
```

### 方式三：生产构建与测试

在仓库根目录执行。

```powershell
npm run build        # 构建 shared、server、mcp、web
npm test             # 运行服务端与 MCP 测试
```

---

## 首次使用建议

1. 打开 `http://127.0.0.1:4789`，点击左侧 **「环境自检 (Doctor)」** 查看当前电脑上 4 个工具的 CLI 与桌面端状态。
2. 如果命令行 CLI 尚未全部配置，可以在 **「指挥台与流水线」** 中勾选 **「演练模式 (Simulation Mode)」**，立即体验完整的自动唤醒、公共区增量同步、Antigravity ↔ Codex 拦截安全空话并纠偏、以及 Git Diff 查看流程。
3. 需要在真实项目运行时：
   - 点击左上角切换你的目标代码项目路径；
   - 在 **「成员与拓展管理」** 中配置已登录的官方 CLI，或为可选的 `openai-compat` 驱动填写 API Key 的环境变量名，再将 Agent 切换为 `real` 模式。旧配置中直接粘贴的密钥需要迁移到环境变量。
4. 使用桌面 MCP 时，从控制台复制最新配置并重载客户端。自定义数据目录使用配置中生成的 `--token-file` 路径。

## 让 Antigravity 桌面端接棒

在 Windows 上，可以在「成员与拓展管理 → Antigravity」点击「启用并打开待命」。AgentRelay 打开桌面端并尝试在目标项目的空白会话中预填指令。确认模型后发送，侧栏显示在线后即可接棒。如果已有项目的路径需要核对，先在 Antigravity 选择对应项目，再点击「已确认工作区，重试填写」。

也可以按以下步骤手动设置。

1. 在「成员与拓展管理」中启用 Antigravity 的桌面待命模式。为需要区分的会话填写模型 ID。每条流水线步骤可单独选择 Agent、模型和角色。
2. 在 Antigravity 打开与控制台一致的工作区并选好模型。在「MCP 桥接」选 Antigravity，复制待命指令到这个会话，批准所需的本机命令与 MCP 工具。侧栏出现待命端之后，AgentRelay 就能向该会话派单。
3. 待命脚本会持续进行本机长轮询。领到任务后会输出领取凭据并退出。支持后台任务结束通知的客户端可用该事件续跑会话。也可以复制 `/automation` 定时领取指令，用桌面端自带的自动化按时检查队列。
4. 执行方用 `relay_ack_handoff` 回传结果或用 `relay_fail_handoff` 报告失败。较长任务可用 `relay_renew_handoff` 延长默认 10 分钟租约。更换模型后，重新登记待命窗口的模型标签。

按模型严格匹配是默认设置。桌面模式需要先有一个由用户启动的会话。取消已被桌面领取的任务时，请在桌面端结束当前执行并提交失败确认，控制台会在收到确认或租约结束后结束等待。服务重启后可从原任务继续，控制台会保留领取和确认记录。

Windows 首次启动由 `start.bat` 调用 `npm ci` 并构建。使用 `start.bat --check` 可只验证安装和构建。

---

## 二次开发与拓展指南

- **修改 UI 风格 / 换肤**：编辑 `packages/web/src/theme/tokens.css` 中的语义化 CSS 变量即可全局生效；各功能页面位于 `packages/web/src/components/`，彼此独立。
- **新增第 5 个 AI Agent**：
  - 免代码方式：在网页端 **「成员与拓展管理」→「+ 新增自定义 Agent」** 中选择 `custom-cli` 或 `openai-compat` 保存即生效。
  - 代码插件方式：在 `packages/server/src/adapters/` 新增适配器并注册到 `registry.ts`。
- **详细架构与 API 契约**：见 `docs/ARCHITECTURE.md`。
