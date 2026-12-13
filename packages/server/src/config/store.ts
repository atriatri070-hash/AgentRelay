import crypto from 'node:crypto';
import { DEFAULT_AGENT_SYSTEM_PROMPT, isCodexReasoningEffort, isModelId } from '@agent-relay/shared';
import type { AgentEvent, RunEventPage } from '@agent-relay/shared';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentConfig,
  AgentId,
  AgentPermissionLevel,
  BuiltinAgentId,
  CodexReasoningEffort,
  PipelineTemplate,
  RolePreset,
  RunRecord,
} from '@agent-relay/shared';

export function parseReasoningEffort(value: unknown): CodexReasoningEffort | undefined {
  if (value === undefined || value === '') return undefined;
  if (!isCodexReasoningEffort(value)) throw new Error('思考强度必须为 low、medium、high 或 xhigh');
  return value;
}

const BUILTIN_IDS: ReadonlySet<string> = new Set<BuiltinAgentId>([
  'antigravity',
  'claude',
  'codex',
  'deepseek',
]);

const BUILTIN_ROLE_IDS: ReadonlySet<string> = new Set([
  'translator',
  'architect',
  'backend',
  'frontend-aesthetic',
  'fullstack-coder',
  'pragmatic-reviewer',
  'security-auditor',
  'test-refactor',
]);

export const BUILTIN_ROLES: RolePreset[] = [
  {
    id: 'translator',
    name: '中译中翻译官 / 统筹',
    icon: '🗣️',
    summary: '听懂人类口语需求并拆解，把其他 AI 的技术黑话翻译成直白人话汇报，统筹节奏。',
    builtin: true,
    tags: ['沟通', '统筹', '翻译'],
    prompt: [
      '【当前角色帽子：🗣️ 中译中翻译官 / 统筹】',
      '1. 深入理解人类指挥官的口语化意图，将其转化为清晰、无歧义的工程任务拆解与验收标准。',
      '2. 汇总或转述其他 AI 的输出时，剔除晦涩术语堆砌，用直白精准的人话向人类汇报进度、取舍与风险点。',
      '3. 统筹多 Agent 协作节奏，若发现偏离用户真实目标或出现泛泛空话，立即纠偏并拉回主线。',
    ].join('\n'),
  },
  {
    id: 'architect',
    name: '系统架构师',
    icon: '🏗️',
    summary: '输出清晰技术方案、模块边界、接口契约与可拓展性设计，避免过度设计。',
    builtin: true,
    tags: ['架构', '规划', '接口'],
    prompt: [
      '【当前角色帽子：🏗️ 系统架构师】',
      '1. 先阅读 `.agent-hub/INDEX.md` 与相关核心源码，再输出清晰可落地的技术方案。',
      '2. 方案必须明确受影响文件路径、模块职责边界、数据结构/接口签名与验收标准，并将方案写入 `.agent-hub/public/plan.md`。',
      '3. 保持架构克制与可拓展性，严格遵守项目既有分层与共享契约，不做无谓重构或引入重型依赖。',
    ].join('\n'),
  },
  {
    id: 'backend',
    name: '后端工程专家',
    icon: '⚙️',
    summary: '专注服务端接口、数据流、并发控制、错误处理与性能健壮性。',
    builtin: true,
    tags: ['后端', '并发', '健壮性'],
    prompt: [
      '【当前角色帽子：⚙️ 后端工程专家】',
      '1. 聚焦服务端 API 契约、状态一致性、异步并发锁、错误码映射与持久化原子性。',
      '2. 所有外部输入与路径参数必须做好显式校验与清晰错误反馈，避免静默吞错或竞态条件。',
      '3. 改动后给出明确的接口/数据流验证方式，确保服务端稳定健壮。',
    ].join('\n'),
  },
  {
    id: 'frontend-aesthetic',
    name: '前端与审美专家',
    icon: '🎨',
    summary: '专注现代审美、排版呼吸感、交互细节与组件可维护性。',
    builtin: true,
    tags: ['前端', 'UI/UX', '审美'],
    prompt: [
      '【当前角色帽子：🎨 前端与审美专家】',
      '1. 注重界面视觉层次、留白呼吸感、信息密度平衡与清晰的状态反馈（加载/空态/错误/成功）。',
      '2. 保持组件职责单一、状态流清晰、交互零多余弹窗或生硬跳转，兼顾桌面与窄屏布局。',
      '3. 严格复用既有设计语言与类型定义，不破坏现有交互路径。',
    ].join('\n'),
  },
  {
    id: 'fullstack-coder',
    name: '全栈编码主力',
    icon: '💻',
    summary: '严格按方案与项目规范高效落地干净代码，保持最小完整变更集。',
    builtin: true,
    tags: ['编码', '全栈', '实现'],
    prompt: [
      '【当前角色帽子：💻 全栈编码主力】',
      '1. 严格遵循 `.agent-hub/public/plan.md` 与 `rules.md` 实施编码，先读目标文件再动手。',
      '2. 保持最小且完整的变更集，复用项目已有工具函数与模式，不引入未批准的新依赖。',
      '3. 收到审查打回时逐条定位并彻底修复，在行动简报中列出修改文件与关键注意点。',
    ].join('\n'),
  },
  {
    id: 'pragmatic-reviewer',
    name: '务实代码审查 · 禁安全空话',
    icon: '✂️',
    summary: '只指出具体文件名和行号的真实 Bug、边界问题与可执行 Diff，禁止泛泛安全说教。',
    builtin: true,
    tags: ['审查', '防空话', 'Diff'],
    prompt: [
      '【当前角色帽子：✂️ 务实代码审查 · 禁安全空话】',
      '1. 严禁输出任何“请注意潜在安全风险”“建议遵循最佳实践”“出于安全考虑”等空洞套话与免责声明。',
      '2. 每条审查意见必须具体到文件路径、行号/符号名、真实触发条件与可直接落地的修复代码或 Unified Diff。',
      '3. 存在真实缺陷则输出 [CHANGES_REQUESTED] 并列出可执行清单；确认无误则果断输出 [LGTM]。',
    ].join('\n'),
  },
  {
    id: 'security-auditor',
    name: '严格安全审计师',
    icon: '🛡️',
    summary: '按需开启！逐行审查越权、注入、路径穿越、密钥泄露与风控隐患。',
    builtin: true,
    tags: ['安全', '审计', '风控'],
    prompt: [
      '【当前角色帽子：🛡️ 严格安全审计师】',
      '1. 逐行检查鉴权与越权边界、命令/SQL/XSS 注入、路径穿越、敏感凭证泄露、异常信息外泄及反风控策略。',
      '2. 拒绝泛泛安全说教：每项风险必须给出精确代码位置、攻击/误触路径、危害等级与具体修复 Diff。',
      '3. 存在高危或可利用漏洞必须阻断并输出 [CHANGES_REQUESTED]（或 [NEED_HUMAN: 风险说明]）；确认安全闭环后输出 [LGTM]。',
    ].join('\n'),
  },
  {
    id: 'test-refactor',
    name: '测试与重构专家',
    icon: '🧪',
    summary: '补充关键单测、消除坏味道、提升代码清晰度与可测性。',
    builtin: true,
    tags: ['测试', '重构', '质量'],
    prompt: [
      '【当前角色帽子：🧪 测试与重构专家】',
      '1. 针对新增与核心修改路径补充可重复执行的单元测试，覆盖正常流、边界值与异常熔断场景。',
      '2. 识别并消除重复逻辑、过深嵌套与脆弱隐式假设，在不改变外部契约的前提下提升可读性。',
      '3. 必须实际运行相关测试并如实汇报通过/失败用例与验证范围。',
    ].join('\n'),
  },
];

export function findRepoRoot(startDir: string = import.meta.dirname): string {
  let current = path.resolve(startDir);
  for (let i = 0; i < 8; i++) {
    const pkgPath = path.join(current, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
          name?: string;
          workspaces?: unknown;
        };
        if (pkg.name === 'agent-relay' || Array.isArray(pkg.workspaces)) {
          return current;
        }
      } catch {
        // Ignore malformed package.json while walking up
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return process.cwd();
}

export const BUILTIN_AGENTS: AgentConfig[] = [
  {
    id: 'antigravity',
    name: 'Antigravity',
    role: '架构师 / 外交官 (Architect & Negotiator)',
    description:
      '负责全局架构拆解、技术计划沉淀，并在对线模式下携带硬性约束与 Codex 谈判，拦截空话并逼出可执行改动。',
    driver: 'antigravity-cli',
    builtin: true,
    enabled: true,
    color: '#38bdf8',
    badge: 'AGY',
    command: 'agy',
    argsTemplate: ['-p', '{{prompt}}', '--output-format', 'stream-json'],
    permissionLevel: 'full',
    cooldownMs: 1500,
    timeoutMs: 180_000,
    mode: 'real',
    systemPrompt: DEFAULT_AGENT_SYSTEM_PROMPT,
  },
  {
    id: 'claude',
    name: 'Claude Code',
    role: '主力开发工程师 (Lead Developer)',
    description:
      '负责复杂功能编码落地、接口联调与根据审查意见精准修复代码，追求最小变更集与高可维护性。',
    driver: 'claude-cli',
    builtin: true,
    enabled: true,
    color: '#f59e0b',
    badge: 'CLD',
    command: 'claude',
    argsTemplate: ['-p', '{{prompt}}', '--output-format', 'stream-json'],
    permissionLevel: 'full',
    cooldownMs: 2500,
    timeoutMs: 300_000,
    mode: 'real',
    systemPrompt: DEFAULT_AGENT_SYSTEM_PROMPT,
  },
  {
    id: 'codex',
    name: 'Codex',
    role: '代码审查与重构专家 (Reviewer & Refactorer)',
    description:
      '负责严格代码审查、边界条件排查与结构化重构，禁止泛泛安全空话，只输出可执行修改意见。',
    driver: 'codex-cli',
    builtin: true,
    enabled: true,
    color: '#10b981',
    badge: 'CDX',
    command: 'codex',
    argsTemplate: ['exec', '{{prompt}}'],
    permissionLevel: 'full',
    cooldownMs: 3000,
    timeoutMs: 240_000,
    mode: 'real',
    systemPrompt: DEFAULT_AGENT_SYSTEM_PROMPT,
  },
  {
    id: 'deepseek',
    name: 'DeepSeek Harness',
    role: '测试与质量保障工程师 (QA & Verification)',
    description:
      '负责自动化单元测试编写、回归验证、异常路径覆盖以及构建与门禁结果核验。',
    driver: 'deepseek-cli',
    builtin: true,
    enabled: true,
    color: '#a855f7',
    badge: 'DSK',
    command: 'dsh',
    argsTemplate: ['--profile', 'headless', '--json', '-'],
    permissionLevel: 'full',
    cooldownMs: 2000,
    timeoutMs: 240_000,
    mode: 'real',
    systemPrompt: DEFAULT_AGENT_SYSTEM_PROMPT,
  },
];

export const BUILTIN_PIPELINES: PipelineTemplate[] = [
  {
    id: 'std-dev',
    name: '标准开发流 (std-dev)',
    description: 'Antigravity 规划 → Claude Code 实现 → Codex 审查打回闭环 → DeepSeek 补测验收',
    builtin: true,
    steps: [
      {
        id: 'plan',
        name: '架构设计与技术计划',
        kind: 'handoff',
        agentId: 'antigravity',
        defaultRoleId: 'architect',
        instruction:
          '拆解用户需求，明确受影响的文件、模块接口与验收标准，并将方案写入 `.agent-hub/public/plan.md`。',
        outputArtifact: 'plan.md',
      },
      {
        id: 'implement',
        name: '核心编码实现',
        kind: 'handoff',
        agentId: 'claude',
        defaultRoleId: 'fullstack-coder',
        instruction:
          '根据 `.agent-hub/public/plan.md` 实现需求代码，确保类型完整、边界安全，并简述关键改动。',
      },
      {
        id: 'review',
        name: 'Codex 代码审查',
        kind: 'review',
        agentId: 'codex',
        partnerAgentId: 'claude',
        defaultRoleId: 'pragmatic-reviewer',
        partnerRoleId: 'fullstack-coder',
        maxRounds: 3,
        rejectTargetStepId: 'implement',
        instruction:
          '严格审查当前 Git 变更与实现代码，只给具体可执行问题；不合格则输出 [CHANGES_REQUESTED]，通过则输出 [LGTM]。',
      },
      {
        id: 'verify',
        name: 'DeepSeek 补测与验收',
        kind: 'handoff',
        agentId: 'deepseek',
        defaultRoleId: 'test-refactor',
        instruction:
          '针对本次新增与改动逻辑补充/运行单元测试，确认全部通过并输出 [DONE]。',
      },
    ],
  },
  {
    id: 'diplomat-codex',
    name: '外交官对线流 (diplomat-codex)',
    description:
      'Antigravity 携带防空话约束与 Codex 多轮对线敲定逐行方案 → Claude Code 落地 → Codex 终审',
    builtin: true,
    steps: [
      {
        id: 'negotiate',
        name: '外交官对线敲定方案',
        kind: 'negotiate',
        agentId: 'antigravity',
        partnerAgentId: 'codex',
        defaultRoleId: 'translator',
        partnerRoleId: 'pragmatic-reviewer',
        maxRounds: 3,
        outputArtifact: 'plan.md',
        instruction:
          '由 Antigravity 发起对线，要求 Codex 针对目标需求给出精确到文件与行号的可执行改造方案；若出现泛泛安全空话立即纠偏直至达成 [LGTM]。',
      },
      {
        id: 'implement',
        name: 'Claude Code 落地实现',
        kind: 'handoff',
        agentId: 'claude',
        defaultRoleId: 'fullstack-coder',
        instruction:
          '严格按照对线达成的 `.agent-hub/public/plan.md` 与逐行改动清单完成编码实现。',
      },
      {
        id: 'review',
        name: 'Codex 终审验收',
        kind: 'review',
        agentId: 'codex',
        partnerAgentId: 'claude',
        defaultRoleId: 'pragmatic-reviewer',
        partnerRoleId: 'fullstack-coder',
        maxRounds: 2,
        rejectTargetStepId: 'implement',
        instruction:
          '对照此前协商方案逐条验收实现结果，通过则输出 [LGTM]，否则 [CHANGES_REQUESTED]。',
      },
    ],
  },
  {
    id: 'test-refactor',
    name: '补测重构流 (test-refactor)',
    description: 'DeepSeek 先补齐测试基线 → Codex 深度重构 → Antigravity 架构一致性终审',
    builtin: true,
    steps: [
      {
        id: 'audit-tests',
        name: '测试基线补充',
        kind: 'handoff',
        agentId: 'deepseek',
        defaultRoleId: 'test-refactor',
        instruction:
          '分析目标模块当前测试缺口，优先补齐核心路径与边界单元测试作为安全网。',
      },
      {
        id: 'refactor',
        name: 'Codex 精准重构',
        kind: 'handoff',
        agentId: 'codex',
        defaultRoleId: 'fullstack-coder',
        instruction:
          '在测试保护下消除重复逻辑、优化函数职责与错误处理，禁止空谈建议，直接输出改动并验证。',
      },
      {
        id: 'final-review',
        name: 'Antigravity 架构终审',
        kind: 'review',
        agentId: 'antigravity',
        partnerAgentId: 'codex',
        defaultRoleId: 'pragmatic-reviewer',
        partnerRoleId: 'fullstack-coder',
        maxRounds: 2,
        rejectTargetStepId: 'refactor',
        instruction:
          '核对重构结果是否符合架构边界与测试通过要求，通过输出 [LGTM]，否则 [CHANGES_REQUESTED]。',
      },
    ],
  },
];

export interface WorkspaceStoreState {
  currentPath: string;
  recentPaths: string[];
}

export class ConfigStore {
  public readonly dataDir: string;
  public readonly repoRoot: string;

  private readonly agentsFile: string;
  private readonly rolesFile: string;
  private readonly pipelinesFile: string;
  private readonly workspaceFile: string;
  private readonly runsFile: string;
  private readonly eventsDir: string;

  private agents: AgentConfig[] = [];
  private roles: RolePreset[] = [];
  private pipelines: PipelineTemplate[] = [];
  private workspaceState: WorkspaceStoreState;
  private runs: RunRecord[] = [];

  constructor(options?: { dataDir?: string; repoRoot?: string }) {
    this.repoRoot = options?.repoRoot ?? findRepoRoot();
    this.dataDir =
      options?.dataDir ??
      process.env.AGENT_RELAY_DATA_DIR ??
      path.join(this.repoRoot, 'data');

    fs.mkdirSync(this.dataDir, { recursive: true });

    this.agentsFile = path.join(this.dataDir, 'agents.json');
    this.rolesFile = path.join(this.dataDir, 'roles.json');
    this.pipelinesFile = path.join(this.dataDir, 'pipelines.json');
    this.workspaceFile = path.join(this.dataDir, 'workspace.json');
    this.runsFile = path.join(this.dataDir, 'runs.json');
    this.eventsDir = path.join(this.dataDir, 'run-events');
    fs.mkdirSync(this.eventsDir, { recursive: true });

    this.workspaceState = {
      currentPath: this.repoRoot,
      recentPaths: [this.repoRoot],
    };

    this.loadAll();
  }

  private loadAll(): void {
    this.roles = this.loadRoles();
    this.agents = this.loadAgents();
    this.pipelines = this.loadPipelines();
    this.workspaceState = this.loadWorkspace();
    this.runs = this.loadRuns();
  }

  private readJsonFile<T>(filePath: string): T | null {
    if (!fs.existsSync(filePath)) return null;
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      if (!raw.trim()) return null;
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  private writeJsonFile(filePath: string, data: unknown): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  }

  private loadRoles(): RolePreset[] {
    const saved = this.readJsonFile<RolePreset[]>(this.rolesFile);
    if (!saved || !Array.isArray(saved)) {
      const defaults = BUILTIN_ROLES.map((r) => ({ ...r, tags: [...r.tags] }));
      this.writeJsonFile(this.rolesFile, defaults);
      return defaults;
    }

    const savedById = new Map<string, RolePreset>();
    for (const item of saved) {
      if (item && typeof item.id === 'string') {
        savedById.set(item.id, item);
      }
    }

    const merged: RolePreset[] = [];
    for (const builtin of BUILTIN_ROLES) {
      const existing = savedById.get(builtin.id);
      if (existing) {
        merged.push({
          ...builtin,
          ...existing,
          id: builtin.id,
          builtin: true,
          tags: Array.isArray(existing.tags) ? [...existing.tags] : [...builtin.tags],
        });
        savedById.delete(builtin.id);
      } else {
        merged.push({ ...builtin, tags: [...builtin.tags] });
      }
    }

    for (const custom of savedById.values()) {
      merged.push({
        ...custom,
        builtin: false,
        tags: Array.isArray(custom.tags) ? [...custom.tags] : [],
      });
    }

    return merged;
  }

  private loadAgents(): AgentConfig[] {
    const saved = this.readJsonFile<AgentConfig[]>(this.agentsFile);
    if (!saved || !Array.isArray(saved)) {
      const defaults = BUILTIN_AGENTS.map((a) => ({ ...a, argsTemplate: [...a.argsTemplate] }));
      this.writeJsonFile(this.agentsFile, defaults);
      return defaults;
    }

    const savedById = new Map<string, AgentConfig>();
    let removedLegacyKey = false;
    for (const item of saved) {
      if (item && typeof item.id === 'string') {
        const apiKeyEnv = ConfigStore.isEnvironmentVariableName(item.apiKeyEnv) ? item.apiKeyEnv : undefined;
        removedLegacyKey ||= item.apiKeyEnv !== apiKeyEnv;
        savedById.set(item.id, { ...item, apiKeyEnv });
      }
    }

    const merged: AgentConfig[] = [];
    for (const builtin of BUILTIN_AGENTS) {
      const existing = savedById.get(builtin.id);
      if (existing) {
        merged.push({
          ...builtin,
          ...existing,
          id: builtin.id,
          builtin: true,
          argsTemplate: Array.isArray(existing.argsTemplate)
            ? [...existing.argsTemplate]
            : [...builtin.argsTemplate],
        });
        savedById.delete(builtin.id);
      } else {
        merged.push({ ...builtin, argsTemplate: [...builtin.argsTemplate] });
      }
    }

    for (const custom of savedById.values()) {
      merged.push({
        ...custom,
        builtin: false,
        argsTemplate: Array.isArray(custom.argsTemplate) ? [...custom.argsTemplate] : [],
      });
    }

    if (removedLegacyKey) this.writeJsonFile(this.agentsFile, merged);
    return merged;
  }

  private static isEnvironmentVariableName(value: unknown): value is string {
    return typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);
  }

  private static parseApiKeyEnv(value: unknown): string | undefined {
    if (value === undefined || value === '') return undefined;
    if (!ConfigStore.isEnvironmentVariableName(value)) {
      throw new Error('请填写 API Key 的环境变量名，例如 OPENAI_API_KEY');
    }
    return value;
  }

  private static parseModels(value: unknown): string[] | undefined {
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.length > 50 || !value.every(isModelId)) {
      throw new Error('可选模型应为最多 50 个有效的模型 ID');
    }
    return [...new Set(value)];
  }

  private static parseModel(value: unknown): string | undefined {
    if (value === undefined || value === '') return undefined;
    if (!isModelId(value)) throw new Error('默认模型 ID 格式无效');
    return value;
  }

  private loadPipelines(): PipelineTemplate[] {
    const saved = this.readJsonFile<PipelineTemplate[]>(this.pipelinesFile);
    if (!saved || !Array.isArray(saved)) {
      const defaults = BUILTIN_PIPELINES.map((p) => ({
        ...p,
        steps: p.steps.map((s) => ({ ...s })),
      }));
      this.writeJsonFile(this.pipelinesFile, defaults);
      return defaults;
    }

    const savedById = new Map<string, PipelineTemplate>();
    for (const item of saved) {
      if (item && typeof item.id === 'string') {
        savedById.set(item.id, item);
      }
    }

    const merged: PipelineTemplate[] = [];
    for (const builtin of BUILTIN_PIPELINES) {
      const existing = savedById.get(builtin.id);
      if (existing) {
        merged.push({
          ...builtin,
          ...existing,
          id: builtin.id,
          builtin: true,
          steps: Array.isArray(existing.steps) && existing.steps.length > 0
            ? existing.steps.map((s) => {
                const builtinStep = builtin.steps.find((bs) => bs.id === s.id);
                return {
                  ...(builtinStep
                    ? {
                        defaultRoleId: builtinStep.defaultRoleId,
                        partnerRoleId: builtinStep.partnerRoleId,
                      }
                    : {}),
                  ...s,
                };
              })
            : builtin.steps.map((s) => ({ ...s })),
        });
        savedById.delete(builtin.id);
      } else {
        merged.push({ ...builtin, steps: builtin.steps.map((s) => ({ ...s })) });
      }
    }

    for (const custom of savedById.values()) {
      merged.push({
        ...custom,
        builtin: false,
        steps: Array.isArray(custom.steps) ? custom.steps.map((s) => ({ ...s })) : [],
      });
    }

    return merged;
  }

  private loadWorkspace(): WorkspaceStoreState {
    const saved = this.readJsonFile<WorkspaceStoreState>(this.workspaceFile);
    if (!saved || typeof saved.currentPath !== 'string' || !saved.currentPath.trim()) {
      const initial: WorkspaceStoreState = {
        currentPath: this.repoRoot,
        recentPaths: [this.repoRoot],
      };
      this.writeJsonFile(this.workspaceFile, initial);
      return initial;
    }
    const recent = Array.isArray(saved.recentPaths)
      ? saved.recentPaths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      : [];
    const normalizedCurrent = path.resolve(saved.currentPath);
    const deduped = [normalizedCurrent, ...recent.map((p) => path.resolve(p))].filter(
      (p, idx, arr) => arr.indexOf(p) === idx,
    );
    return {
      currentPath: normalizedCurrent,
      recentPaths: deduped.slice(0, 10),
    };
  }

  private loadRuns(): RunRecord[] {
    const saved = this.readJsonFile<RunRecord[]>(this.runsFile);
    if (!saved || !Array.isArray(saved)) {
      this.writeJsonFile(this.runsFile, []);
      return [];
    }
    // Recover runs that were mid-execution when the server stopped
    let changed = false;
    const recovered = saved.map((run) => {
      const eventPath = this.eventPath(run.id);
      if (!fs.existsSync(eventPath) && run.events?.length) {
        fs.writeFileSync(eventPath, run.events.map((event) => JSON.stringify(event)).join('\n') + '\n', { flag: 'wx' });
      }
      changed ||= Boolean(run.events?.length);
      const page = this.readEventPage(run.id, 80);
      run.events = page.events;
      run.hasEarlierEvents = page.before !== undefined;
      if (run.status === 'running' || run.status === 'waiting_worker' || run.status === 'queued' || run.status === 'pausing' || run.status === 'cancelling') {
        changed = true;
        const recoveredTurns = Array.isArray(run.turns)
          ? run.turns.map((turn) =>
              turn.status === 'running'
                ? {
                    ...turn,
                    status: 'unknown' as const,
                    missingTerminalReceipt: true,
                    finishedAt: turn.finishedAt ?? new Date().toISOString(),
                    error: turn.error ?? '服务端重启导致回合中断，结果未知',
                  }
                : turn,
            )
          : run.turns;
        const recoveredSteps = run.steps.map((step, idx) =>
          idx === run.currentStepIndex && step.status === 'running' && Array.isArray(recoveredTurns)
            ? { ...step, outcomeUnknown: true }
            : step,
        );
        return {
          ...run,
          turns: recoveredTurns,
          steps: recoveredSteps,
          status: 'paused' as const,
          humanPrompt: run.humanPrompt ?? '服务端曾重启，任务已自动暂停，可手动恢复或取消。',
          updatedAt: new Date().toISOString(),
        };
      }
      return run;
    });
    if (changed) {
      this.persistRuns(recovered);
    }
    return recovered;
  }

  // --- Agents ---

  public getAgents(): AgentConfig[] {
    return this.agents.map((a) => ({ ...a, argsTemplate: [...a.argsTemplate] }));
  }

  public getAgent(id: AgentId): AgentConfig | undefined {
    const found = this.agents.find((a) => a.id === id);
    return found ? { ...found, argsTemplate: [...found.argsTemplate] } : undefined;
  }

  public isBuiltinAgent(id: string): boolean {
    return BUILTIN_IDS.has(id);
  }

  private static parsePermissionLevel(value: unknown, fallback?: AgentPermissionLevel): AgentPermissionLevel | undefined {
    if (value === 'full' || value === 'workspace' || value === 'readonly' || value === 'default') {
      return value;
    }
    return fallback;
  }

  public createAgent(input: Partial<AgentConfig> & { id?: string; name: string }): AgentConfig {
    const rawId = input.id?.trim();
    const slugFromName = input.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    const id = rawId || `${slugFromName || 'agent'}-${crypto.randomUUID().slice(0, 6)}`;
    if (this.agents.some((a) => a.id === id)) {
      throw new Error(`Agent "${id}" 已存在`);
    }

    const driver = input.driver ?? 'custom-cli';
    const created: AgentConfig = {
      id,
      name: input.name.trim(),
      capabilityNote: input.capabilityNote?.trim().slice(0, 500),
      role: input.role?.trim() || '自定义协作 Agent',
      description: input.description?.trim() || '用户自定义拓展 Agent',
      driver,
      builtin: false,
      enabled: input.enabled ?? true,
      color: input.color || '#64748b',
      badge: (input.badge || id.slice(0, 3)).toUpperCase(),
      command: input.command?.trim() || (driver === 'openai-compat' ? 'http' : id),
      argsTemplate: Array.isArray(input.argsTemplate) ? [...input.argsTemplate] : ['{{prompt}}'],
      permissionLevel: ConfigStore.parsePermissionLevel(
        input.permissionLevel,
        driver === 'openai-compat' || driver === 'standby-bridge' ? undefined : 'full',
      ),
      apiBaseUrl: input.apiBaseUrl,
      apiKeyEnv: ConfigStore.parseApiKeyEnv(input.apiKeyEnv),
      model: ConfigStore.parseModel(input.model),
      reasoningEffort: 'reasoningEffort' in input ? parseReasoningEffort(input.reasoningEffort) : undefined,
      availableModels: ConfigStore.parseModels(input.availableModels),
      cooldownMs: typeof input.cooldownMs === 'number' && input.cooldownMs >= 0 ? input.cooldownMs : 1500,
      timeoutMs: typeof input.timeoutMs === 'number' && input.timeoutMs >= 1000 ? input.timeoutMs : 180_000,
      systemPrompt: input.systemPrompt?.trim() || DEFAULT_AGENT_SYSTEM_PROMPT,
      defaultRoleId: input.defaultRoleId?.trim() || undefined,
      mode: input.mode ?? 'real',
    };

    this.agents.push(created);
    this.writeJsonFile(this.agentsFile, this.agents);
    return { ...created, argsTemplate: [...created.argsTemplate] };
  }

  public updateAgent(id: AgentId, patch: Partial<AgentConfig>): AgentConfig {
    const idx = this.agents.findIndex((a) => a.id === id);
    if (idx === -1) {
      throw new Error(`未找到 Agent "${id}"`);
    }
    const current = this.agents[idx];
    const updated: AgentConfig = {
      ...current,
      ...patch,
      capabilityNote: 'capabilityNote' in patch ? patch.capabilityNote?.trim().slice(0, 500) : current.capabilityNote,
      permissionLevel:
        'permissionLevel' in patch
          ? ConfigStore.parsePermissionLevel(patch.permissionLevel, current.permissionLevel)
          : current.permissionLevel,
      model: 'model' in patch ? ConfigStore.parseModel(patch.model) : current.model,
      reasoningEffort: 'reasoningEffort' in patch ? parseReasoningEffort(patch.reasoningEffort) : current.reasoningEffort,
      availableModels: 'availableModels' in patch ? ConfigStore.parseModels(patch.availableModels) : current.availableModels,
      apiKeyEnv: 'apiKeyEnv' in patch ? ConfigStore.parseApiKeyEnv(patch.apiKeyEnv) : current.apiKeyEnv,
      id: current.id,
      builtin: current.builtin,
      argsTemplate: Array.isArray(patch.argsTemplate)
        ? [...patch.argsTemplate]
        : [...current.argsTemplate],
      cooldownMs:
        typeof patch.cooldownMs === 'number' && patch.cooldownMs >= 0
          ? patch.cooldownMs
          : current.cooldownMs,
      timeoutMs:
        typeof patch.timeoutMs === 'number' && patch.timeoutMs >= 1000
          ? patch.timeoutMs
          : current.timeoutMs,
    };
    this.agents[idx] = updated;
    this.writeJsonFile(this.agentsFile, this.agents);
    return { ...updated, argsTemplate: [...updated.argsTemplate] };
  }

  public deleteAgent(id: AgentId): void {
    const idx = this.agents.findIndex((a) => a.id === id);
    if (idx === -1) {
      throw new Error(`未找到 Agent "${id}"`);
    }
    if (this.agents[idx].builtin || this.isBuiltinAgent(id)) {
      throw new Error(`内置 Agent "${id}" 不可删除`);
    }
    this.agents.splice(idx, 1);
    this.writeJsonFile(this.agentsFile, this.agents);
  }

  // --- Role Presets ("Hats") ---

  public getRoles(): RolePreset[] {
    return this.roles.map((r) => ({ ...r, tags: [...r.tags] }));
  }

  public getRole(id: string): RolePreset | undefined {
    const found = this.roles.find((r) => r.id === id);
    return found ? { ...found, tags: [...found.tags] } : undefined;
  }

  public isBuiltinRole(id: string): boolean {
    return BUILTIN_ROLE_IDS.has(id);
  }

  public createRole(input: Partial<RolePreset> & { id?: string; name: string }): RolePreset {
    const rawId = input.id?.trim();
    const slugFromName = input.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    const id = rawId || `${slugFromName || 'role'}-${crypto.randomUUID().slice(0, 6)}`;
    if (this.roles.some((r) => r.id === id)) {
      throw new Error(`角色帽子 "${id}" 已存在`);
    }

    const created: RolePreset = {
      id,
      name: input.name.trim(),
      icon: input.icon?.trim() || '🎭',
      summary: input.summary?.trim() || '自定义角色帽子',
      prompt:
        input.prompt?.trim() ||
        `【当前角色帽子：${input.name.trim()}】\n请遵循公共区 rules.md 规范并输出 [INTENT] / [DID] 简报。`,
      builtin: false,
      tags: Array.isArray(input.tags)
        ? input.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).map((t) => t.trim())
        : [],
    };

    this.roles.push(created);
    this.writeJsonFile(this.rolesFile, this.roles);
    return { ...created, tags: [...created.tags] };
  }

  public updateRole(id: string, patch: Partial<RolePreset>): RolePreset {
    const idx = this.roles.findIndex((r) => r.id === id);
    if (idx === -1) {
      throw new Error(`未找到角色帽子 "${id}"`);
    }
    const current = this.roles[idx];
    const updated: RolePreset = {
      ...current,
      ...patch,
      id: current.id,
      builtin: current.builtin,
      name: typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim() : current.name,
      icon: typeof patch.icon === 'string' && patch.icon.trim() ? patch.icon.trim() : current.icon,
      summary: typeof patch.summary === 'string' ? patch.summary.trim() : current.summary,
      prompt: typeof patch.prompt === 'string' && patch.prompt.trim() ? patch.prompt.trim() : current.prompt,
      tags: Array.isArray(patch.tags)
        ? patch.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).map((t) => t.trim())
        : [...current.tags],
    };
    this.roles[idx] = updated;
    this.writeJsonFile(this.rolesFile, this.roles);
    return { ...updated, tags: [...updated.tags] };
  }

  public deleteRole(id: string): void {
    const idx = this.roles.findIndex((r) => r.id === id);
    if (idx === -1) {
      throw new Error(`未找到角色帽子 "${id}"`);
    }
    if (this.roles[idx].builtin || this.isBuiltinRole(id)) {
      throw new Error(`内置角色帽子 "${id}" 不可删除`);
    }
    this.roles.splice(idx, 1);
    this.writeJsonFile(this.rolesFile, this.roles);
  }

  // --- Pipelines ---

  public getPipelines(): PipelineTemplate[] {
    return this.pipelines.map((p) => ({
      ...p,
      steps: p.steps.map((s) => ({ ...s })),
    }));
  }

  public getPipeline(id: string): PipelineTemplate | undefined {
    const found = this.pipelines.find((p) => p.id === id);
    return found
      ? { ...found, steps: found.steps.map((s) => ({ ...s })) }
      : undefined;
  }

  public savePipeline(
    input: Omit<PipelineTemplate, 'builtin'> & { builtin?: boolean },
  ): PipelineTemplate {
    const id = input.id?.trim();
    if (!id) {
      throw new Error('流水线 id 不能为空');
    }
    if (!Array.isArray(input.steps) || input.steps.length === 0) {
      throw new Error('流水线至少需要 1 个步骤');
    }

    const idx = this.pipelines.findIndex((p) => p.id === id);
    const isBuiltin = idx !== -1 ? this.pipelines[idx].builtin : false;
    const saved: PipelineTemplate = {
      id,
      name: input.name?.trim() || id,
      description: input.description?.trim() || '',
      builtin: isBuiltin,
      steps: input.steps.map((s) => ({ ...s })),
    };

    if (idx !== -1) {
      this.pipelines[idx] = saved;
    } else {
      this.pipelines.push(saved);
    }
    this.writeJsonFile(this.pipelinesFile, this.pipelines);
    return { ...saved, steps: saved.steps.map((s) => ({ ...s })) };
  }

  public deletePipeline(id: string): void {
    const idx = this.pipelines.findIndex((p) => p.id === id);
    if (idx === -1) {
      throw new Error(`未找到流水线模板 "${id}"`);
    }
    if (this.pipelines[idx].builtin || BUILTIN_PIPELINES.some((p) => p.id === id)) {
      throw new Error(`内置流水线模板 "${id}" 不可删除`);
    }
    this.pipelines.splice(idx, 1);
    this.writeJsonFile(this.pipelinesFile, this.pipelines);
  }

  // --- Workspace ---

  public getWorkspaceState(): WorkspaceStoreState {
    return {
      currentPath: this.workspaceState.currentPath,
      recentPaths: [...this.workspaceState.recentPaths],
    };
  }

  public setCurrentWorkspace(workspacePath: string): WorkspaceStoreState {
    const resolved = path.resolve(workspacePath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`目标工作区目录不存在: ${resolved}`);
    }
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      throw new Error(`目标路径不是文件夹: ${resolved}`);
    }

    const recent = [resolved, ...this.workspaceState.recentPaths].filter(
      (p, idx, arr) => arr.indexOf(p) === idx,
    );
    this.workspaceState = {
      currentPath: resolved,
      recentPaths: recent.slice(0, 10),
    };
    this.writeJsonFile(this.workspaceFile, this.workspaceState);
    return this.getWorkspaceState();
  }

  // --- Runs ---

  public getRuns(): RunRecord[] {
    return this.runs.map((r) => structuredClone(r));
  }

  public getRun(runId: string): RunRecord | undefined {
    const found = this.runs.find((r) => r.id === runId);
    return found ? structuredClone(found) : undefined;
  }

  public saveRun(run: RunRecord): void {
    const clone = structuredClone(run);
    const idx = this.runs.findIndex((r) => r.id === run.id);
    if (idx !== -1) {
      clone.events = this.runs[idx].events;
      clone.hasEarlierEvents = this.runs[idx].hasEarlierEvents;
      this.runs[idx] = clone;
    } else {
      this.runs.unshift(clone);
    }
    if (this.runs.length > 100) {
      this.runs = this.runs.slice(0, 100);
    }
    this.persistRuns(this.runs);
  }

  public appendRunEvent(event: AgentEvent): void {
    const run = this.runs.find((item) => item.id === event.runId);
    if (!run) return;
    fs.appendFileSync(this.eventPath(run.id), `${JSON.stringify(event)}\n`, 'utf8');
    run.events.push(event);
    if (run.events.length > 80) {
      run.events.shift();
      run.hasEarlierEvents = true;
    }
    run.updatedAt = event.timestamp;
  }

  public getRunEventPage(runId: string, limit: number, before?: number): RunEventPage | undefined {
    if (!this.runs.some((run) => run.id === runId)) return undefined;
    return this.readEventPage(runId, limit, before);
  }

  private eventPath(runId: string): string {
    return path.join(this.eventsDir, `${encodeURIComponent(runId)}.jsonl`);
  }

  private persistRuns(runs: RunRecord[]): void {
    this.writeJsonFile(this.runsFile, runs.map(({ events: _events, ...run }) => run));
  }

  private readEventPage(runId: string, limit: number, before?: number): RunEventPage {
    const eventPath = this.eventPath(runId);
    if (!fs.existsSync(eventPath)) return { events: [] };
    const fd = fs.openSync(eventPath, 'r');
    const newestFirst: AgentEvent[] = [];
    try {
      let offset = Math.min(fs.fstatSync(fd).size, before ?? Infinity);
      const endByte = Buffer.alloc(1);
      if (offset > 0 && fs.readSync(fd, endByte, 0, 1, offset - 1) && endByte[0] === 10) offset -= 1;
      let prefix = Buffer.alloc(0);
      while (offset > 0 || prefix.length > 0) {
        const size = Math.min(offset, 64 * 1024);
        offset -= size;
        const chunk = Buffer.alloc(size);
        if (size) fs.readSync(fd, chunk, 0, size, offset);
        const block = Buffer.concat([chunk, prefix]);
        let end = block.length;
        while (end > 0) {
          const delimiter = block.lastIndexOf(10, end - 1);
          if (delimiter < 0 && offset > 0) break;
          const start = delimiter + 1;
          const line = block.toString('utf8', start, end);
          try {
            if (line) newestFirst.push(JSON.parse(line) as AgentEvent);
          } catch {
            // A server interruption can leave an incomplete final line.
          }
          if (newestFirst.length === limit) {
            return { events: newestFirst.reverse(), before: offset + start > 0 ? offset + start : undefined };
          }
          end = Math.max(0, delimiter);
        }
        prefix = block.subarray(0, end);
      }
      return { events: newestFirst.reverse() };
    } finally {
      fs.closeSync(fd);
    }
  }
}
