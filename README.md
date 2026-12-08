# AgentRelay — 多 AI Agent 接力编排与可视化控制塔

**AgentRelay** 是一个本地运行的多 AI Agent 协作控制台，用于在同一个代码工作区内连接 **Antigravity、Claude Code、Codex、deepseekharness**（并支持零侵入拓展任意自定义 CLI 或 OpenAI-Compatible API Agent），彻底告别手工 `Ctrl+C / Ctrl+V`。

---

## 核心特性

1. **同一工作区接力 + 省 Token 上下文工程（`.agent-hub/`）**
   - 在目标项目根目录自动初始化 `.agent-hub/`（并自动加入 `.gitignore`）。
   - **轻索引（`INDEX.md` ≤ 30 行）+ 每 Agent 已读游标（Watermark）**：唤醒时仅注入极简目录索引与自上次唤醒后的增量新消息。
   - **三档上下文、智能日志裁剪与水位熔断**：支持「轻量上下文」与「标准上下文」切换；同轮自动去重；长交接原文完整落盘 `.agent-hub/runs/<runId>/handoffs/` 并以文件路径指针交接；超长门禁报错自动提取「头部命令 + Error/Fail 堆栈 + 尾部汇总」注入返工 Prompt 并把完整日志落盘 `gates/`；同步骤续接走 `resume_delta` 增量并内置单会话 Token 水位（默认 `120k`）与闲置 TTL（`30` 分钟）监测，超限自动换新干净会话并在卡片展示实时水位条。
2. **全自动唤醒 + 可追溯验收证据（Exception-only HITL）**
   - 自动交棒开启时，Agent 必须返回明确的完成/交棒结论，并通过已配置的门禁命令与验收准则核验；关闭自动交棒后每步均由人类审批。
   - 控制台对门禁实测、代码审查、人工审批与模型自述分别标记证据来源，并统计回合数、底层重连、执行耗时与任务级 Token 用量。
   - **发车预检（Preflight）**：开跑前自动核验各步 Agent、CLI/桌面待命就绪度与模型匹配性，发现阻塞可直接就地处理。
3. **双轨沟通：公共广场 + 私聊/对线区（外交官模式）**
   - **公共广场**：置顶项目共识（`rules.md`）、阶段战报与人类全局广播，支持单条删除与按条件批量清理（保留置顶 / 仅清已结束任务 / 清空全部）。
   - **外交官对线模式（Antigravity ↔ Codex）**：由 Antigravity 携带硬性约束去对接 Codex，自动拦截泛泛而谈的安全空话并纠偏，逼出具体文件行号改动或 `[LGTM]`。
4. **双发起模式 + 可视化流水线编辑器**
   - **预设流水线**：内置「标准开发流」「外交官对线流」「补测重构流」，支持在指挥台直接增删改排序步骤、按步指定执行 Agent / 模型 / 角色帽子 / 打回目标，并一键另存为或删除自定义模板。
   - **AI 动态委派**：由起始 Agent 输出 `[HANDOFF @agent: reason]` 自主决定下一棒唤醒谁，受 `maxHops` 熔断保护。
5. **角色帽子库（Role Presets）与透明行动简报（零 CoT 采集）**
   - **人帽解耦，3 秒换阵**：内置 8 顶中文角色帽子（中译中翻译官 / 系统架构师 / 后端工程专家 / 前端与审美专家 / 全栈编码主力 / 务实代码审查 / 严格安全审计师 / 测试与重构专家），支持自由新增/编辑/删除自定义帽子。
   - **彻底拒绝原始思维链（CoT）导出**：所有适配器严禁解析、落盘或跨模型传递原始 `thinking` / `reasoning` 思维链；改为通过公开的 `[INTENT]` 与 `[DID]` 行动简报透明汇报。
6. **原生 CLI、兼容 API 与桌面 MCP 桥接全支持**
   - 原生支持 **Antigravity CLI (`agy`)**（`stream-json` 流式解析、实时 `agy models` 探测与 `--conversation` 续接）、**Claude Code**（`--resume`）、**Codex CLI**（`exec --json` / `resume`）、**deepseekharness**、自定义 CLI 与 `openai-compat` API。
   - **桌面 MCP 桥接**支持通过本地凭据文件安全读写 `.agent-hub/` 并以领单/租约/确认机制接棒。
7. **Claude 暖色双主题与高可用交互体验**
   - 内置暖炭暗色 / 暖米白浅色双主题、全站自定义下拉/可搜索模型选择器与极简线性角色图标。
   - 右侧 `.agent-hub/` & `Git Diff` 检查器支持**左边缘拖拽调宽、一键宽屏、Diff 自动换行与点击文件跳转**，主工作区基于 `@container` 容器查询自动适配宽度并配统一总滚动条。

---

## 快速启动

### 方式一：无黑框桌面应用体验（推荐）
直接双击根目录的 **`AgentRelay.vbs`**（或 **`start.bat`**），自动启动本地服务（单实例复用，不重复开服）并打开浏览器访问：
> `http://127.0.0.1:4789`

- 通过 `AgentRelay.vbs` 或 `start.bat` 启动时，关闭最后一个控制台页面后，后台会在当前运行任务结束后自动退出并释放端口；也可随时点击左侧边栏底部的退出按钮手动关闭。
- Windows 首次启动可由 `start.bat` 自动执行 `npm ci` 与构建；运行 `start.bat --check` 可仅校验安装与构建。

### 方式二：命令行开发模式

在仓库根目录打开两个终端：

```powershell
npm run dev:server   # 终端 1：后端 API + WS (端口 4789)
npm run dev:web      # 终端 2：前端 Vite 热更新 (端口 5173)
```

### 方式三：生产构建与测试

```powershell
npm run build        # 构建 shared、server、mcp、web
npm test             # 运行服务端与 MCP 全套测试
```

---

## 首次使用建议

1. 打开 `http://127.0.0.1:4789`，点击左侧 **「环境自检 (Doctor)」** 查看当前电脑上各工具的 CLI、桌面端状态，并可一键执行连通测试与单次真实执行验证。
2. 如果命令行 CLI 尚未全部配置，可以在 **「指挥台」** 高级选项中开启 **「演练模式」**，零成本体验自动唤醒、公共区增量同步、Antigravity ↔ Codex 外交官纠偏以及 Git Diff 查看流程。
3. 需要在真实项目运行时：
   - 点击左上角切换你的目标代码项目路径；
   - 在 **「成员与角色」** 中配置已登录的官方 CLI（可点击模型探测自动拉取可用模型），或为 `openai-compat` 驱动填写 API Key 的环境变量名，并将成员切换为 `real` 模式。
4. 使用桌面 MCP 时，从控制台「MCP 桥接」复制最新配置并重载客户端。

---

## 让 Antigravity 桌面端接棒

在 Windows 上，可以在「成员与角色 → Antigravity」点击 **「启用并打开待命」**。AgentRelay 会打开桌面端并尝试在目标项目的空白会话中预填待命指令，确认模型后发送，侧栏显示在线后即可接棒。若项目路径需核对，先在 Antigravity 选中对应项目，再点击「已确认工作区，重试填写」。

也可以手动配置：
1. 在「成员与角色」中启用 Antigravity 的桌面待命模式，按需填写待命模型标签。
2. 在 Antigravity 打开与控制台一致的工作区并选好模型；在「MCP 桥接」复制待命指令发送到该会话，批准本机命令与 MCP 工具。
3. 待命脚本持续进行本机长轮询，领到任务后输出领取凭据并退出；执行方通过 `relay_ack_handoff` 回传行动简报与完整交接原文，或用 `relay_fail_handoff` 报告失败、`relay_renew_handoff` 延长默认 10 分钟租约。
4. 默认按模型严格匹配，服务重启后可保留领取与确认记录并从原任务继续。

---

## 二次开发与拓展指南

- **修改 UI 风格 / 换肤**：编辑 [tokens.css](./packages/web/src/theme/tokens.css) 中的语义化 CSS 变量即可全局生效。
- **新增第 5 个 AI Agent**：
  - 免代码方式：在网页端 **「成员与角色」→「+ 新增自定义 Agent」** 中选择 `custom-cli` 或 `openai-compat` 保存即生效。
  - 代码插件方式：在 `packages/server/src/adapters/` 新增适配器并注册到 `registry.ts`。
- **完整总架构、模块边界与 API/WS/MCP 契约**：见 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)。
- **桌面待命领单与模型路由专项设计**：见 [docs/RFC-002-standby-claim-ack-and-model-routing.md](./docs/RFC-002-standby-claim-ack-and-model-routing.md)。
