import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AccountExecutionStatus,
  AgentConfig,
  AgentExecutionVerifyResponse,
  AgentId,
  AgentModelDiscoveryResponse,
  AgentReadinessDetail,
  CliInstallStatus,
  DiscoveredModel,
  DoctorAgentCheck,
  DoctorReport,
} from '@agent-relay/shared';
import { isModelId } from '@agent-relay/shared';
import { getAntigravityCliEnv } from '../adapters/antigravity.js';
import { resolveCommandPath } from '../adapters/base.js';
import type { AdapterRegistry } from '../adapters/registry.js';
import type { ConfigStore } from '../config/store.js';
import { parseTurnOutcome } from '../engine/protocol.js';

const execFileAsync = promisify(execFile);

const INSTALL_HINTS: Record<string, string> = {
  antigravity:
    '请运行 `irm https://antigravity.google/cli/install.ps1 | iex`（Windows）或 `curl -fsSL https://antigravity.google/cli/install.sh | sh` 安装 Antigravity CLI (`agy`)，安装后运行一次 `agy` 完成登录。',
  claude:
    '请运行 `npm install -g @anthropic-ai/claude-code` 安装 Claude Code CLI，并执行 `claude login` 完成登录。',
  codex:
    '请运行 `npm install -g @openai/codex` 安装 Codex CLI，并配置 OpenAI 登录或 `OPENAI_API_KEY`。',
  deepseek:
    '请在 DeepSeek Harness 桌面端安装 dsh 命令，或安装官方 @deepseek-ai/dsh CLI，并确认 dsh --version 可用。',
};

interface CachedCliState {
  signature: string;
  cliInstall: AgentReadinessDetail['cliInstall'];
  status: DoctorAgentCheck['status'];
  version?: string;
  resolvedPath?: string;
  message: string;
  checkedAt: string;
}

interface CachedModelState {
  signature: string;
  modelDiscovery: AgentReadinessDetail['modelDiscovery'];
}

interface CachedExecutionState {
  signature: string;
  accountExecution: AgentReadinessDetail['accountExecution'];
}

export class EnvironmentDoctor {
  private readonly store: ConfigStore;
  private readonly registry: AdapterRegistry;
  private readonly cliCache = new Map<string, CachedCliState>();
  private readonly modelCache = new Map<string, CachedModelState>();
  private readonly executionCache = new Map<string, CachedExecutionState>();

  constructor(store: ConfigStore, registry: AdapterRegistry) {
    this.store = store;
    this.registry = registry;
  }

  private buildAgentSignature(agent: AgentConfig): string {
    return JSON.stringify({
      id: agent.id,
      enabled: agent.enabled,
      driver: agent.driver,
      command: agent.command,
      mode: agent.mode,
      argsTemplate: agent.argsTemplate,
      permissionLevel: agent.permissionLevel,
      apiBaseUrl: agent.apiBaseUrl ?? '',
      apiKeyEnv: agent.apiKeyEnv ?? '',
      model: agent.model ?? '',
      availableModels: agent.availableModels ?? [],
    });
  }

  public invalidateAgentCache(agentId: AgentId): void {
    this.cliCache.delete(agentId);
    this.modelCache.delete(agentId);
    this.executionCache.delete(agentId);
  }

  public getConfigFingerprint(): string {
    const agents = this.store.getAgents().map((a) => ({
      id: a.id,
      enabled: a.enabled,
      driver: a.driver,
      command: a.command,
      mode: a.mode,
      argsTemplate: a.argsTemplate,
      permissionLevel: a.permissionLevel,
      model: a.model ?? '',
      reasoningEffort: a.driver === 'codex-cli' ? a.reasoningEffort : undefined,
      availableModels: a.availableModels ?? [],
      apiBaseUrl: a.apiBaseUrl ?? '',
      apiKeyEnv: a.apiKeyEnv ?? '',
    }));
    const workers = this.registry.standby
      .listWorkers()
      .map((w) => ({
        agentId: w.agentId,
        workspacePath: w.workspacePath,
        modelTag: w.modelTag ?? '',
        status: w.status,
      }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    return crypto
      .createHash('sha256')
      .update(JSON.stringify({ agents, workers }))
      .digest('hex')
      .slice(0, 16);
  }

  private buildDefaultModelDiscovery(agent: AgentConfig): AgentReadinessDetail['modelDiscovery'] {
    const configured = Array.from(
      new Set([agent.model, ...(agent.availableModels ?? [])].filter((id): id is string => Boolean(id && isModelId(id)))),
    );
    if (agent.driver === 'standby-bridge') {
      const workers = this.registry.standby.listWorkers().filter((w) => w.agentId === agent.id);
      const workerModels = Array.from(
        new Set(workers.map((w) => w.modelTag).filter((id): id is string => Boolean(id && isModelId(id)))),
      );
      if (workerModels.length > 0) {
        return {
          status: 'discovered',
          source: 'standby_workers',
          models: workerModels,
          defaultModel: agent.model || workerModels[0],
          message: `已从 ${workers.length} 个在线待命窗口识别到 ${workerModels.length} 个模型标签`,
        };
      }
      return configured.length > 0
        ? {
            status: 'configured_only',
            source: 'configured',
            models: configured,
            defaultModel: agent.model || configured[0],
            message: `已手动配置 ${configured.length} 个模型（尚未检测到在线待命窗口）`,
          }
        : {
            status: 'not_checked',
            models: [],
            message: '尚未检测到带模型标签的在线待命窗口',
          };
    }

    if (configured.length > 0) {
      return {
        status: 'configured_only',
        source: 'configured',
        models: configured,
        defaultModel: agent.model || configured[0],
        message: `仅手动配置了 ${configured.length} 个模型（尚未执行自动模型发现）`,
      };
    }

    return {
      status: 'not_checked',
      models: [],
      message: '尚未执行模型发现探测',
    };
  }

  private buildDefaultAccountExecution(agent: AgentConfig): AgentReadinessDetail['accountExecution'] {
    if (agent.mode === 'simulate') {
      return {
        status: 'unverified',
        message: '当前为演练模式 (simulate)，未验证真实账户执行能力',
      };
    }
    return {
      status: 'unverified',
      message: '未验证（仅版本或配置检查不代表账户可实际调用模型）',
    };
  }

  private assembleReadiness(
    agent: AgentConfig,
    cliInstall: AgentReadinessDetail['cliInstall'],
  ): AgentReadinessDetail {
    const signature = this.buildAgentSignature(agent);
    const cachedModel = this.modelCache.get(agent.id);
    const modelDiscovery =
      cachedModel && cachedModel.signature === signature
        ? cachedModel.modelDiscovery
        : this.buildDefaultModelDiscovery(agent);
    const cachedExec = this.executionCache.get(agent.id);
    const accountExecution =
      cachedExec && cachedExec.signature === signature
        ? cachedExec.accountExecution
        : this.buildDefaultAccountExecution(agent);

    return {
      cliInstall,
      modelDiscovery,
      accountExecution,
    };
  }

  public async getReadinessForPreflight(agent: AgentConfig): Promise<AgentReadinessDetail> {
    const signature = this.buildAgentSignature(agent);
    const cachedCli = this.cliCache.get(agent.id);
    if (cachedCli && cachedCli.signature === signature) {
      return this.assembleReadiness(agent, cachedCli.cliInstall);
    }

    // Passive check only: never spawn model inference or external HTTP requests during preflight
    if (agent.driver === 'standby-bridge') {
      const workers = this.registry.standby.listWorkers().filter((w) => w.agentId === agent.id);
      return this.assembleReadiness(agent, {
        status: 'not_applicable',
        message: workers.length > 0 ? `桌面待命模式（${workers.length} 个窗口在线）` : '桌面待命模式（无需本地 CLI）',
      });
    }
    if (agent.driver === 'openai-compat') {
      return this.assembleReadiness(agent, {
        status: 'not_applicable',
        resolvedPath: agent.apiBaseUrl,
        message: agent.apiBaseUrl?.trim() ? `API 模式 (${agent.apiBaseUrl.trim()})` : 'API 模式（未填写 Base URL）',
      });
    }

    const resolvedPath = await resolveCommandPath(agent.command);
    const desktopAppDetected = this.detectDesktopInstall(agent.id);
    let cliInstall: AgentReadinessDetail['cliInstall'];
    if (resolvedPath) {
      cliInstall = {
        status: 'installed',
        resolvedPath,
        message: `已找到 CLI 可执行文件 (${resolvedPath})`,
      };
    } else if (desktopAppDetected) {
      cliInstall = {
        status: 'desktop_only',
        message: `检测到本机桌面端 (${desktopAppDetected})，但未找到 CLI "${agent.command}"`,
      };
    } else {
      cliInstall = {
        status: 'missing',
        message: `未检测到 CLI 可执行文件 "${agent.command}"`,
      };
    }
    return this.assembleReadiness(agent, cliInstall);
  }

  public async runFullCheck(): Promise<DoctorReport> {
    const gitStatus = await this.checkGit();
    const agents = this.store.getAgents();
    const checks = await Promise.all(agents.map((agent) => this.checkAgent(agent)));

    return {
      timestamp: new Date().toISOString(),
      nodeVersion: process.version,
      gitAvailable: gitStatus.available,
      gitVersion: gitStatus.version,
      configFingerprint: this.getConfigFingerprint(),
      checks,
    };
  }

  public async testSingleAgent(agentId: AgentId): Promise<DoctorAgentCheck> {
    const agent = this.store.getAgent(agentId);
    if (!agent) {
      throw new Error(`未找到 Agent "${agentId}"`);
    }
    return this.checkAgent(agent, true);
  }

  /**
   * Explicit user-triggered real execution verification (may consume account quota/tokens).
   * Never invoked automatically by preflight or passive Doctor checks.
   */
  public async verifyAgentExecution(
    agentId: AgentId,
    model?: string,
  ): Promise<AgentExecutionVerifyResponse> {
    const agent = this.store.getAgent(agentId);
    if (!agent) {
      throw new Error(`未找到 Agent "${agentId}"`);
    }
    if (!agent.enabled) {
      throw new Error(`Agent "${agent.name}" 已停用，请先启用后再验证真实执行`);
    }
    if (model && !isModelId(model)) {
      throw new Error('验证模型 ID 格式无效');
    }

    const started = Date.now();
    const check = await this.checkAgent(agent, true);
    const signature = this.buildAgentSignature(agent);

    if (check.status !== 'ready' && agent.driver !== 'openai-compat') {
      const execState: AgentReadinessDetail['accountExecution'] = {
        status: 'failed',
        verifiedAt: new Date().toISOString(),
        error: check.message,
        message: `前置环境未就绪：${check.message}`,
      };
      this.executionCache.set(agent.id, { signature, accountExecution: execState });
      const readiness = this.assembleReadiness(agent, check.readiness!.cliInstall);
      return {
        agentId: agent.id,
        ok: false,
        status: 'failed',
        latencyMs: Date.now() - started,
        error: check.message,
        message: execState.message,
        readiness,
      };
    }

    const ws = this.store.getWorkspaceState().currentPath;
    const controller = new AbortController();
    const verifyTimeout = Math.min(agent.timeoutMs > 0 ? agent.timeoutMs : 30_000, 30_000);
    const timer = setTimeout(() => controller.abort(), verifyTimeout);
    try {
      const targetModel = model || agent.model;
      const result = await this.registry.execute(
        {
          runId: `verify_${crypto.randomUUID().slice(0, 6)}`,
          stepId: 'verify_exec',
          workspacePath: ws,
          prompt: '请勿调用任何工具，仅回复 OK 二字即可。',
          agent: { ...agent, mode: 'real', timeoutMs: verifyTimeout },
          modelOverride: targetModel,
          signal: controller.signal,
          onEvent: () => undefined,
        },
        false,
      );
      const latencyMs = Date.now() - started;
      const verifiedAt = new Date().toISOString();
      const trimmedOutput = (result.output ?? '').trim();
      const parsedOutcome = trimmedOutput ? parseTurnOutcome(trimmedOutput) : undefined;
      const hasExecFailure =
        Boolean(result.error) ||
        Boolean(result.missingTerminalReceipt) ||
        (result.exitCode !== undefined && result.exitCode !== 0) ||
        trimmedOutput.length === 0 ||
        Boolean(parsedOutcome?.needHuman);
      if (hasExecFailure) {
        const errText =
          result.error ||
          (result.missingTerminalReceipt
            ? 'CLI 断线且缺少终态回执，未确认执行结果'
            : result.exitCode !== undefined && result.exitCode !== 0
              ? `退出码 ${result.exitCode}`
              : parsedOutcome?.needHuman
                ? `模型/待命端请求人工介入，未通过账户执行验证：${parsedOutcome.needHuman}`
                : 'CLI 返回空响应（无有效文本输出），未通过账户执行验证');
        const execState: AgentReadinessDetail['accountExecution'] = {
          status: 'failed',
          verifiedModel: result.actualModel || targetModel,
          verifiedAt,
          error: errText,
          message: `真实执行验证失败：${errText}`,
        };
        this.executionCache.set(agent.id, { signature, accountExecution: execState });
        const readiness = this.assembleReadiness(agent, check.readiness!.cliInstall);
        return {
          agentId: agent.id,
          ok: false,
          status: 'failed',
          verifiedModel: execState.verifiedModel,
          latencyMs,
          error: errText,
          message: execState.message,
          readiness,
        };
      }

      const verifiedModel = result.actualModel || targetModel;
      const execState: AgentReadinessDetail['accountExecution'] = {
        status: 'verified',
        verifiedModel,
        verifiedAt,
        message: verifiedModel
          ? `当前账户已验证可执行（模型：${verifiedModel}）`
          : '当前账户已验证可执行',
      };
      this.executionCache.set(agent.id, { signature, accountExecution: execState });
      const readiness = this.assembleReadiness(agent, check.readiness!.cliInstall);
      return {
        agentId: agent.id,
        ok: true,
        status: 'verified' as AccountExecutionStatus,
        verifiedModel,
        latencyMs,
        message: execState.message,
        readiness,
      };
    } catch (err) {
      const latencyMs = Date.now() - started;
      const errText = err instanceof Error ? err.message : String(err);
      const execState: AgentReadinessDetail['accountExecution'] = {
        status: 'failed',
        verifiedAt: new Date().toISOString(),
        error: errText,
        message: `真实执行验证异常：${errText}`,
      };
      this.executionCache.set(agent.id, { signature, accountExecution: execState });
      const readiness = this.assembleReadiness(agent, check.readiness!.cliInstall);
      return {
        agentId: agent.id,
        ok: false,
        status: 'failed',
        latencyMs,
        error: errText,
        message: execState.message,
        readiness,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async discoverModels(
    agentId: AgentId,
    overrides?: Partial<Pick<AgentConfig, 'command' | 'driver' | 'apiBaseUrl' | 'apiKeyEnv' | 'model'>>,
  ): Promise<AgentModelDiscoveryResponse> {
    const base = this.store.getAgent(agentId);
    if (!base) {
      throw new Error(`未找到 Agent "${agentId}"`);
    }
    const agent: AgentConfig = {
      ...base,
      ...(overrides?.command !== undefined ? { command: overrides.command } : {}),
      ...(overrides?.driver !== undefined ? { driver: overrides.driver } : {}),
      ...(overrides?.apiBaseUrl !== undefined ? { apiBaseUrl: overrides.apiBaseUrl } : {}),
      ...(overrides?.apiKeyEnv !== undefined ? { apiKeyEnv: overrides.apiKeyEnv } : {}),
      ...(overrides?.model !== undefined ? { model: overrides.model } : {}),
    };

    const check = await this.checkAgent(agent, true);
    const connected = check.status === 'ready';
    const signature = this.buildAgentSignature(agent);
    const checkedAt = new Date().toISOString();
    const shouldCache = !overrides || Object.keys(overrides).length === 0;

    const finalize = (
      resp: Omit<AgentModelDiscoveryResponse, 'readiness'>,
      discoveryState: AgentReadinessDetail['modelDiscovery'],
    ): AgentModelDiscoveryResponse => {
      if (shouldCache) {
        this.modelCache.set(agent.id, { signature, modelDiscovery: discoveryState });
      }
      const cliInstall = check.readiness?.cliInstall ?? {
        status: 'not_applicable' as CliInstallStatus,
        message: check.message,
      };
      const readiness: AgentReadinessDetail = {
        cliInstall,
        modelDiscovery: discoveryState,
        accountExecution: this.assembleReadiness(agent, cliInstall).accountExecution,
      };
      return { ...resp, readiness };
    };

    // 1. Standby Bridge: collect model tags from online desktop standby workers
    if (agent.driver === 'standby-bridge') {
      const workers = this.registry.standby
        .listWorkers()
        .filter((w) => w.agentId === agent.id);
      const workerModels: DiscoveredModel[] = [];
      const seen = new Set<string>();
      for (const w of workers) {
        if (w.modelTag && isModelId(w.modelTag) && !seen.has(w.modelTag)) {
          seen.add(w.modelTag);
          workerModels.push({
            id: w.modelTag,
            name: w.modelTag,
            description: `在线待命窗口 (${w.status === 'waiting' ? '待命中' : '执行中'})`,
          });
        }
      }
      for (const configured of agent.availableModels ?? []) {
        if (isModelId(configured) && !seen.has(configured)) {
          seen.add(configured);
          workerModels.push({ id: configured, name: configured, description: '已配置可选模型' });
        }
      }
      const discoveredOnly = workers.map((w) => w.modelTag).filter((id): id is string => Boolean(id && isModelId(id)));
      const state: AgentReadinessDetail['modelDiscovery'] =
        discoveredOnly.length > 0
          ? {
              status: 'discovered',
              source: 'standby_workers',
              models: discoveredOnly,
              defaultModel: agent.model || discoveredOnly[0],
              message: `从 ${workers.length} 个在线待命窗口发现 ${discoveredOnly.length} 个模型标签`,
              checkedAt,
            }
          : workerModels.length > 0
            ? {
                status: 'configured_only',
                source: 'configured',
                models: workerModels.map((m) => m.id),
                defaultModel: agent.model || workerModels[0]?.id,
                message: `仅显示手动配置的 ${workerModels.length} 个模型标签`,
                checkedAt,
              }
            : {
                status: 'not_checked',
                models: [],
                message: '暂无在线待命窗口模型标签',
                checkedAt,
              };
      return finalize(
        {
          agentId: agent.id,
          connected,
          status: check.status,
          source: discoveredOnly.length > 0 ? 'standby_workers' : 'configured',
          defaultModel: agent.model || workerModels[0]?.id,
          models: workerModels,
          message: connected
            ? `桌面待命已连通（在线窗口 ${workers.length} 个），共识别 ${workerModels.length} 个模型标签`
            : check.message,
        },
        state,
      );
    }

    // 2. OpenAI-Compatible API: live GET /models
    if (agent.driver === 'openai-compat') {
      const baseUrl = agent.apiBaseUrl?.trim().replace(/\/+$/, '');
      if (!baseUrl) {
        const errMsg = '尚未填写 API Base URL';
        return finalize(
          {
            agentId: agent.id,
            connected: false,
            status: 'missing',
            source: 'live_api',
            models: [],
            error: errMsg,
            message: errMsg,
          },
          { status: 'failed', source: 'live_api', models: [], error: errMsg, message: errMsg, checkedAt },
        );
      }
      try {
        const apiKey = agent.apiKeyEnv ? process.env[agent.apiKeyEnv] || '' : '';
        const res = await fetch(`${baseUrl}/models`, {
          method: 'GET',
          headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) {
          const errMsg = `模型发现失败 (HTTP ${res.status})`;
          return finalize(
            {
              agentId: agent.id,
              connected: false,
              status: 'error',
              resolvedPath: baseUrl,
              source: 'live_api',
              models: [],
              error: errMsg,
              message: errMsg,
            },
            { status: 'failed', source: 'live_api', models: [], error: errMsg, message: errMsg, checkedAt },
          );
        }
        const json = (await res.json()) as { data?: Array<{ id?: string; owned_by?: string }> };
        const models: DiscoveredModel[] = (json.data ?? [])
          .filter((item): item is { id: string; owned_by?: string } => typeof item.id === 'string' && isModelId(item.id))
          .slice(0, 60)
          .map((item) => ({
            id: item.id,
            name: item.id,
            description: item.owned_by ? `provider: ${item.owned_by}` : undefined,
          }));
        return finalize(
          {
            agentId: agent.id,
            connected: true,
            status: 'ready',
            resolvedPath: baseUrl,
            source: 'live_api',
            defaultModel: agent.model || models[0]?.id,
            models,
            message: `API 连通成功，实时拉取到 ${models.length} 个可用模型`,
          },
          {
            status: 'discovered',
            source: 'live_api',
            models: models.map((m) => m.id),
            defaultModel: agent.model || models[0]?.id,
            message: `已从 ${baseUrl}/models 拉取 ${models.length} 个模型`,
            checkedAt,
          },
        );
      } catch (err) {
        const errMsg = `无法连接 ${baseUrl}: ${err instanceof Error ? err.message : String(err)}`;
        return finalize(
          {
            agentId: agent.id,
            connected: false,
            status: 'error',
            resolvedPath: baseUrl,
            source: 'live_api',
            models: [],
            error: errMsg,
            message: errMsg,
          },
          { status: 'failed', source: 'live_api', models: [], error: errMsg, message: errMsg, checkedAt },
        );
      }
    }

    // 3. Codex CLI: verify binary + read ~/.codex/models_cache.json & config.toml default model
    if (agent.driver === 'codex-cli') {
      const discovered = this.readCodexLocalModels();
      const models = discovered.models.length > 0
        ? discovered.models
        : (agent.availableModels ?? []).map((id) => ({ id, name: id }));
      const versionPart = check.version ? ` (${check.version})` : '';
      const state: AgentReadinessDetail['modelDiscovery'] =
        discovered.models.length > 0
          ? {
              status: 'discovered',
              source: 'local_cache',
              models: discovered.models.map((m) => m.id),
              defaultModel: discovered.defaultModel || agent.model || discovered.models[0]?.id,
              message: `从本机 ~/.codex/models_cache.json 发现 ${discovered.models.length} 个模型`,
              checkedAt,
            }
          : models.length > 0
            ? {
                status: 'configured_only',
                source: 'configured',
                models: models.map((m) => m.id),
                defaultModel: discovered.defaultModel || agent.model,
                message: `未找到 Codex 本地缓存，仅显示手动配置的 ${models.length} 个模型`,
                checkedAt,
              }
            : {
                status: 'failed',
                source: 'local_cache',
                models: [],
                error: '未在本机 ~/.codex/models_cache.json 找到缓存模型',
                message: '模型发现失败：未找到本地 Codex 模型缓存',
                checkedAt,
              };
      return finalize(
        {
          agentId: agent.id,
          connected,
          status: check.status,
          version: check.version,
          resolvedPath: check.resolvedPath,
          source: discovered.models.length > 0 ? 'local_cache' : 'configured',
          defaultModel: discovered.defaultModel || agent.model || models[0]?.id,
          models,
          message: connected
            ? discovered.models.length > 0
              ? `Codex CLI 已连通${versionPart}，已从本机 Codex 账号缓存识别到 ${discovered.models.length} 个可用模型`
              : `Codex CLI 已连通${versionPart}，但未在本机 ~/.codex/models_cache.json 找到缓存模型，可手动填写`
            : check.message,
        },
        state,
      );
    }

    // 4. Claude CLI: verify binary + read ~/.claude/settings.json default model if present
    if (agent.driver === 'claude-cli') {
      const claudeDefault = this.readClaudeDefaultModel();
      const models: DiscoveredModel[] = [];
      const seen = new Set<string>();
      for (const id of [claudeDefault, agent.model, ...(agent.availableModels ?? [])]) {
        if (id && isModelId(id) && !seen.has(id)) {
          seen.add(id);
          models.push({
            id,
            name: id,
            description: id === claudeDefault ? '本机 ~/.claude/settings.json 默认模型' : undefined,
          });
        }
      }
      const versionPart = check.version ? ` (${check.version})` : '';
      const state: AgentReadinessDetail['modelDiscovery'] =
        claudeDefault
          ? {
              status: 'discovered',
              source: 'local_cache',
              models: models.map((m) => m.id),
              defaultModel: claudeDefault,
              message: `从本机 ~/.claude/settings.json 检测到默认模型 ${claudeDefault}`,
              checkedAt,
            }
          : models.length > 0
            ? {
                status: 'configured_only',
                source: 'configured',
                models: models.map((m) => m.id),
                defaultModel: agent.model,
                message: `Claude CLI 未公开模型列表，仅显示手动配置的 ${models.length} 个模型`,
                checkedAt,
              }
            : {
                status: 'not_applicable',
                models: [],
                message: 'Claude CLI 未提供在线模型列表命令，可手动填写模型别名',
                checkedAt,
              };
      return finalize(
        {
          agentId: agent.id,
          connected,
          status: check.status,
          version: check.version,
          resolvedPath: check.resolvedPath,
          source: claudeDefault ? 'local_cache' : 'configured',
          defaultModel: claudeDefault || agent.model,
          models,
          message: connected
            ? `Claude Code CLI 已连通${versionPart}${claudeDefault ? `，检测到默认模型 ${claudeDefault}` : '（Claude CLI 未公开本地模型清单，可在下方按需填写模型别名如 sonnet / opus）'}`
            : check.message,
        },
        state,
      );
    }

    // 5. Antigravity CLI (agy): verify binary + live `agy models` + ~/.gemini/antigravity-cli/settings.json
    if (agent.driver === 'antigravity-cli') {
      const versionPart = check.version ? ` (${check.version})` : '';
      const discovered =
        connected && check.resolvedPath
          ? await this.readAntigravityCliModels(check.resolvedPath)
          : { models: [] as DiscoveredModel[], defaultModel: undefined as string | undefined, error: connected ? undefined : check.message };
      const models =
        discovered.models.length > 0
          ? discovered.models
          : (agent.availableModels ?? []).filter((id) => isModelId(id)).map((id) => ({ id, name: id }));
      const state: AgentReadinessDetail['modelDiscovery'] =
        discovered.models.length > 0
          ? {
              status: 'discovered',
              source: 'cli_probe',
              models: discovered.models.map((m) => m.id),
              defaultModel: discovered.defaultModel || agent.model,
              message: `通过 agy models 实时拉取到 ${discovered.models.length} 个模型`,
              checkedAt,
            }
          : {
              status: 'failed',
              source: 'cli_probe',
              models: [],
              error: discovered.error || 'agy models 返回为空或失败',
              message: `模型发现失败：${discovered.error || '未能从 agy models 拉取模型列表'}`,
              checkedAt,
            };
      return finalize(
        {
          agentId: agent.id,
          connected,
          status: check.status,
          version: check.version,
          resolvedPath: check.resolvedPath,
          source: discovered.models.length > 0 || models.length === 0 ? 'cli_probe' : 'configured',
          defaultModel: state.status === 'discovered' ? state.defaultModel : agent.model,
          models,
          error: discovered.models.length === 0 ? state.error : undefined,
          message: connected
            ? discovered.models.length > 0
              ? `Antigravity CLI (agy) 已连通${versionPart}，已实时拉取到 ${discovered.models.length} 个可用模型`
              : `Antigravity CLI (agy) 安装正常${versionPart}，但模型发现失败：${state.error}`
            : check.message,
        },
        state,
      );
    }

    // 6. Generic CLI (deepseek-cli / custom-cli): if apiBaseUrl is also set, try GET /models; otherwise configured_only
    if (agent.apiBaseUrl?.trim()) {
      const baseUrl = agent.apiBaseUrl.trim().replace(/\/+$/, '');
      try {
        const apiKey = agent.apiKeyEnv ? process.env[agent.apiKeyEnv] || '' : '';
        const res = await fetch(`${baseUrl}/models`, {
          method: 'GET',
          headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) {
          const errMsg = `模型发现接口返回 HTTP ${res.status}`;
          return finalize(
            {
              agentId: agent.id,
              connected,
              status: check.status,
              version: check.version,
              resolvedPath: check.resolvedPath,
              source: 'live_api',
              defaultModel: agent.model,
              models: [],
              error: errMsg,
              message: connected
                ? `CLI 安装正常 (${check.version ?? 'detected'})，但模型发现失败：${errMsg}`
                : check.message,
            },
            { status: 'failed', source: 'live_api', models: [], error: errMsg, message: errMsg, checkedAt },
          );
        }
        const json = (await res.json()) as { data?: Array<{ id?: string }> };
        const models: DiscoveredModel[] = (json.data ?? [])
          .filter((item): item is { id: string } => typeof item.id === 'string' && isModelId(item.id))
          .slice(0, 60)
          .map((item) => ({ id: item.id, name: item.id }));
        return finalize(
          {
            agentId: agent.id,
            connected,
            status: check.status,
            version: check.version,
            resolvedPath: check.resolvedPath,
            source: 'live_api',
            defaultModel: agent.model || models[0]?.id,
            models,
            message: `CLI 已连通并从 ${baseUrl}/models 发现 ${models.length} 个模型`,
          },
          {
            status: 'discovered',
            source: 'live_api',
            models: models.map((m) => m.id),
            defaultModel: agent.model || models[0]?.id,
            message: `已从 ${baseUrl}/models 发现 ${models.length} 个模型`,
            checkedAt,
          },
        );
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return finalize(
          {
            agentId: agent.id,
            connected,
            status: check.status,
            version: check.version,
            resolvedPath: check.resolvedPath,
            source: 'live_api',
            models: [],
            error: errMsg,
            message: `CLI 状态：${check.message}；模型发现失败：${errMsg}`,
          },
          { status: 'failed', source: 'live_api', models: [], error: errMsg, message: `模型发现失败：${errMsg}`, checkedAt },
        );
      }
    }

    const fallbackModels: DiscoveredModel[] = (agent.availableModels ?? [])
      .filter((id) => isModelId(id))
      .map((id) => ({ id, name: id }));
    const versionPart = check.version ? ` (${check.version})` : '';
    const genericState: AgentReadinessDetail['modelDiscovery'] =
      fallbackModels.length > 0 || agent.model
        ? {
            status: 'configured_only',
            source: 'configured',
            models: Array.from(new Set([agent.model, ...fallbackModels.map((m) => m.id)].filter((x): x is string => Boolean(x)))),
            defaultModel: agent.model || fallbackModels[0]?.id,
            message: '当前驱动未暴露模型发现接口，仅显示手动配置模型',
            checkedAt,
          }
        : {
            status: 'not_applicable',
            models: [],
            message: '当前驱动未暴露自动模型列表接口',
            checkedAt,
          };
    return finalize(
      {
        agentId: agent.id,
        connected,
        status: check.status,
        version: check.version,
        resolvedPath: check.resolvedPath,
        source: 'configured',
        defaultModel: agent.model || fallbackModels[0]?.id,
        models: fallbackModels,
        message: connected
          ? `CLI 已连通${versionPart}（当前驱动未暴露自动模型列表接口，可手动维护下方可选模型）`
          : check.message,
      },
      genericState,
    );
  }

  private readCodexLocalModels(): { models: DiscoveredModel[]; defaultModel?: string } {
    const codexDir = path.join(os.homedir(), '.codex');
    let defaultModel: string | undefined;
    try {
      const configPath = path.join(codexDir, 'config.toml');
      if (fs.existsSync(configPath)) {
        const toml = fs.readFileSync(configPath, 'utf8');
        const match = toml.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
        if (match?.[1] && isModelId(match[1].trim())) {
          defaultModel = match[1].trim();
        }
      }
    } catch {
      // ignore config parse errors
    }

    try {
      const cachePath = path.join(codexDir, 'models_cache.json');
      if (!fs.existsSync(cachePath)) {
        return { models: [], defaultModel };
      }
      const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as {
        models?: Array<{
          slug?: string;
          id?: string;
          display_name?: string;
          description?: string;
          visibility?: string;
          priority?: number;
        }>;
      };
      const rawList = Array.isArray(parsed.models) ? parsed.models : [];
      const visible = rawList.filter((m) => !m.visibility || m.visibility === 'list');
      const sorted = (visible.length > 0 ? visible : rawList).sort(
        (a, b) => (a.priority ?? 999) - (b.priority ?? 999),
      );
      const seen = new Set<string>();
      const models: DiscoveredModel[] = [];
      for (const item of sorted) {
        const id = (item.slug || item.id || '').trim();
        if (!id || !isModelId(id) || seen.has(id)) continue;
        seen.add(id);
        models.push({
          id,
          name: item.display_name?.trim() || id,
          description: item.description?.trim() || undefined,
        });
      }
      return { models, defaultModel };
    } catch {
      return { models: [], defaultModel };
    }
  }

  private readClaudeDefaultModel(): string | undefined {
    try {
      const settingsPath = path.join(os.homedir(), '.claude', 'settings.json');
      if (!fs.existsSync(settingsPath)) return undefined;
      const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as { model?: unknown };
      if (typeof parsed.model === 'string' && isModelId(parsed.model.trim())) {
        return parsed.model.trim();
      }
    } catch {
      // ignore
    }
    return undefined;
  }

  private async readAntigravityCliModels(
    resolvedPath: string,
  ): Promise<{ models: DiscoveredModel[]; defaultModel?: string; error?: string }> {
    const models: DiscoveredModel[] = [];
    const seen = new Set<string>();
    let probeError: string | undefined;
    try {
      const isBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolvedPath);
      const { stdout } = await execFileAsync(resolvedPath, ['models'], {
        timeout: 35_000,
        env: await getAntigravityCliEnv(),
        windowsHide: true,
        shell: isBatch,
      });
      for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        const tabParts = line.split('\t');
        const slug = (tabParts.length >= 2 ? tabParts[0] : line.split(/\s{2,}/)[0] ?? '').trim();
        const displayName = (tabParts.length >= 2 ? tabParts.slice(1).join(' ') : line.split(/\s{2,}/).slice(1).join(' ')).trim();
        if (!slug || !isModelId(slug) || seen.has(slug)) continue;
        seen.add(slug);
        models.push({
          id: slug,
          name: displayName || slug,
        });
      }
    } catch (err) {
      const e = err as { stderr?: string; stdout?: string; killed?: boolean };
      const detail = [e.stderr, e.stdout].filter(Boolean).join('\n').split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !/^Fetching available models[.\s…]*$/i.test(line))
        .join('\n');
      if (/\b(?:no such host|eai_again|enotfound)\b/i.test(detail)) {
        probeError = 'agy 无法解析 Google 服务域名。请检查 DNS 或当前代理连接。';
      } else if (/TLS handshake timeout/i.test(detail)) {
        probeError = 'agy 连接 Google 服务时 TLS 握手超时。请检查当前网络或代理线路。';
      } else if (e.killed) {
        probeError = 'agy models 在 35 秒内未返回模型列表。请检查 Google 服务的网络或代理连接。';
      } else if (/\bplease sign in\b/i.test(detail)) {
        probeError = 'Antigravity CLI 当前需要登录。请在终端启动已配置的 agy，完成登录后重新探测。';
      } else {
        probeError = detail.slice(0, 200) || 'agy models 执行失败，CLI 未返回具体原因。';
      }
    }

    let defaultModel: string | undefined;
    try {
      const settingsPath = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json');
      if (fs.existsSync(settingsPath)) {
        const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as { model?: unknown };
        if (typeof parsed.model === 'string' && parsed.model.trim()) {
          const rawSetting = parsed.model.trim();
          const byLabel = models.find(
            (m) => m.id === rawSetting || (m.name && m.name.toLowerCase() === rawSetting.toLowerCase()),
          );
          if (byLabel) {
            defaultModel = byLabel.id;
          } else if (isModelId(rawSetting)) {
            defaultModel = rawSetting;
          }
        }
      }
    } catch {
      // ignore settings parse errors
    }

    return { models, defaultModel, error: probeError };
  }

  private async checkGit(): Promise<{ available: boolean; version?: string }> {
    try {
      const { stdout } = await execFileAsync('git', ['--version'], {
        timeout: 4000,
        windowsHide: true,
      });
      return {
        available: true,
        version: stdout.trim(),
      };
    } catch {
      return { available: false };
    }
  }

  private detectDesktopInstall(agentId: string): string | undefined {
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

    if (agentId === 'antigravity') {
      const agyDir = path.join(localAppData, 'Programs', 'antigravity');
      if (fs.existsSync(agyDir)) return agyDir;
      return undefined;
    }

    if (agentId === 'claude') {
      return this.findMatchingDir(path.join(localAppData, 'Packages'), 'Claude_');
    }

    if (agentId === 'codex') {
      return this.findMatchingDir(path.join(localAppData, 'Packages'), 'OpenAI.Codex_');
    }

    if (agentId === 'deepseek') {
      const updaterDir = path.join(localAppData, '@deepseek-aidsh-desktop-updater');
      if (fs.existsSync(updaterDir)) return updaterDir;
      return this.findMatchingDir(path.join(localAppData, 'Programs'), 'deepseek');
    }

    return undefined;
  }

  private findMatchingDir(parentDir: string, prefix: string): string | undefined {
    if (!fs.existsSync(parentDir)) return undefined;
    try {
      const entries = fs.readdirSync(parentDir, { withFileTypes: true });
      const lowerPrefix = prefix.toLowerCase();
      const match = entries.find(
        (e) => e.isDirectory() && e.name.toLowerCase().startsWith(lowerPrefix),
      );
      return match ? path.join(parentDir, match.name) : undefined;
    } catch {
      return undefined;
    }
  }

  private async checkAgent(
    agent: AgentConfig,
    runLiveTest = false,
  ): Promise<DoctorAgentCheck> {
    const installHint =
      INSTALL_HINTS[agent.id] ||
      (agent.driver === 'openai-compat'
        ? '请检查 API Base URL、模型名称与 API Key 环境变量配置。'
        : `请确保命令 "${agent.command}" 已安装并位于系统 PATH 中，或填写真实绝对路径。`);

    const desktopAppDetected = this.detectDesktopInstall(agent.id);
    const signature = this.buildAgentSignature(agent);
    const cacheCli = (
      cliInstall: AgentReadinessDetail['cliInstall'],
      status: DoctorAgentCheck['status'],
      message: string,
      version?: string,
      resolvedPath?: string,
    ) => {
      this.cliCache.set(agent.id, {
        signature,
        cliInstall,
        status,
        version,
        resolvedPath,
        message,
        checkedAt: new Date().toISOString(),
      });
      return this.assembleReadiness(agent, cliInstall);
    };

    if (agent.driver === 'standby-bridge') {
      const res = await this.registry.testConnectivity(agent);
      const cliInstall: AgentReadinessDetail['cliInstall'] = {
        status: 'not_applicable',
        message: res.ok ? '桌面待命模式已连接（无需 CLI）' : '桌面待命模式（等待桌面会话上线）',
      };
      const readiness = cacheCli(cliInstall, res.ok ? 'ready' : 'missing', res.message);
      return {
        agentId: agent.id,
        name: agent.name,
        driver: agent.driver,
        command: '本地桌面待命',
        status: res.ok ? 'ready' : 'missing',
        desktopAppDetected,
        message: res.message,
        installHint: '在 MCP 桥接页复制待命指令，并在桌面会话中运行。',
        readiness,
      };
    }

    if (agent.driver === 'openai-compat') {
      if (runLiveTest) {
        const res = await this.registry.testConnectivity(agent);
        const cliInstall: AgentReadinessDetail['cliInstall'] = {
          status: 'not_applicable',
          resolvedPath: res.resolvedPath,
          message: res.ok ? 'OpenAI 兼容 API 模式（无需本地 CLI）' : `API 端点不可达：${res.message}`,
        };
        const readiness = cacheCli(cliInstall, res.ok ? 'ready' : 'error', res.message, res.version, res.resolvedPath);
        return {
          agentId: agent.id,
          name: agent.name,
          driver: agent.driver,
          command: agent.apiBaseUrl || 'openai-compat',
          status: res.ok ? 'ready' : 'error',
          resolvedPath: res.resolvedPath,
          version: res.version,
          installHint,
          message: res.message,
          readiness,
        };
      }
      const hasUrl = Boolean(agent.apiBaseUrl?.trim());
      const cliInstall: AgentReadinessDetail['cliInstall'] = {
        status: 'not_applicable',
        resolvedPath: agent.apiBaseUrl,
        message: hasUrl ? 'OpenAI 兼容 API 模式（无需本地 CLI）' : '尚未配置 apiBaseUrl',
      };
      const msg = hasUrl ? 'OpenAI 兼容接口已配置（账户执行能力未验证）' : '尚未配置 apiBaseUrl';
      const readiness = cacheCli(cliInstall, hasUrl ? 'ready' : 'missing', msg, undefined, agent.apiBaseUrl);
      return {
        agentId: agent.id,
        name: agent.name,
        driver: agent.driver,
        command: agent.apiBaseUrl || 'openai-compat',
        status: hasUrl ? 'ready' : 'missing',
        resolvedPath: agent.apiBaseUrl,
        installHint,
        message: msg,
        readiness,
      };
    }

    const resolvedPath = await resolveCommandPath(agent.command);
    if (resolvedPath) {
      const probe = await this.registry.testConnectivity({
        ...agent,
        mode: 'real', // always probe actual binary in Doctor
      });
      // NOTE: --version only proves CLI is installed; accountExecution stays 'unverified' until explicitly verified!
      const cliInstall: AgentReadinessDetail['cliInstall'] = {
        status: probe.ok ? 'installed' : 'error',
        version: probe.version,
        resolvedPath,
        message: probe.ok
          ? `CLI 已安装 (${probe.version ?? 'detected'})`
          : probe.message,
      };
      const readiness = cacheCli(cliInstall, probe.ok ? 'ready' : 'error', probe.message, probe.version, resolvedPath);
      return {
        agentId: agent.id,
        name: agent.name,
        driver: agent.driver,
        command: agent.command,
        status: probe.ok ? 'ready' : 'error',
        resolvedPath,
        desktopAppDetected,
        version: probe.version,
        installHint,
        message: probe.ok
          ? `CLI 已安装 (${probe.version ?? 'detected'})，账户执行能力：${readiness.accountExecution.status === 'verified' ? '已验证' : '未验证'}`
          : probe.message,
        readiness,
      };
    }

    if (desktopAppDetected) {
      const msg = `检测到本机桌面端 (${desktopAppDetected})，但未找到 CLI 可执行文件 "${agent.command}"`;
      const cliInstall: AgentReadinessDetail['cliInstall'] = {
        status: 'desktop_only',
        message: msg,
      };
      const readiness = cacheCli(cliInstall, 'desktop_only', msg);
      return {
        agentId: agent.id,
        name: agent.name,
        driver: agent.driver,
        command: agent.command,
        status: 'desktop_only',
        desktopAppDetected,
        installHint,
        message: msg,
        readiness,
      };
    }

    const missingMsg = `未检测到 CLI 命令 "${agent.command}" 与对应桌面端目录`;
    const cliInstall: AgentReadinessDetail['cliInstall'] = {
      status: 'missing',
      message: missingMsg,
    };
    const readiness = cacheCli(cliInstall, 'missing', missingMsg);
    return {
      agentId: agent.id,
      name: agent.name,
      driver: agent.driver,
      command: agent.command,
      status: 'missing',
      installHint,
      message: missingMsg,
      readiness,
    };
  }
}
