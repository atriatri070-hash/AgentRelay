import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AgentConfig,
  AgentId,
  AgentModelDiscoveryResponse,
  DiscoveredModel,
  DoctorAgentCheck,
  DoctorReport,
} from '@agent-relay/shared';
import { isModelId } from '@agent-relay/shared';
import { resolveCommandPath } from '../adapters/base.js';
import type { AdapterRegistry } from '../adapters/registry.js';
import type { ConfigStore } from '../config/store.js';

const execFileAsync = promisify(execFile);

const INSTALL_HINTS: Record<string, string> = {
  antigravity:
    '请运行 `irm https://antigravity.google/cli/install.ps1 | iex`（Windows）或 `curl -fsSL https://antigravity.google/cli/install.sh | sh` 安装 Antigravity CLI (`agy`)，安装后运行一次 `agy` 完成登录。',
  claude:
    '请运行 `npm install -g @anthropic-ai/claude-code` 安装 Claude Code CLI，并执行 `claude login` 完成登录。',
  codex:
    '请运行 `npm install -g @openai/codex` 安装 Codex CLI，并配置 OpenAI 登录或 `OPENAI_API_KEY`。',
  deepseek:
    '请安装 DeepSeek Harness CLI 并将其加入系统 PATH，或通过编辑配置改为 `openai-compat` 接入 DeepSeek API (`https://api.deepseek.com/v1`)。',
};

export class EnvironmentDoctor {
  private readonly store: ConfigStore;
  private readonly registry: AdapterRegistry;

  constructor(store: ConfigStore, registry: AdapterRegistry) {
    this.store = store;
    this.registry = registry;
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
      return {
        agentId: agent.id,
        connected,
        status: check.status,
        source: workers.length > 0 ? 'standby_workers' : 'configured',
        defaultModel: agent.model || workerModels[0]?.id,
        models: workerModels,
        message: connected
          ? `桌面待命已连通（在线窗口 ${workers.length} 个），共识别 ${workerModels.length} 个模型标签`
          : check.message,
      };
    }

    // 2. OpenAI-Compatible API: live GET /models
    if (agent.driver === 'openai-compat') {
      const baseUrl = agent.apiBaseUrl?.trim().replace(/\/+$/, '');
      if (!baseUrl) {
        return {
          agentId: agent.id,
          connected: false,
          status: 'missing',
          source: 'live_api',
          models: [],
          message: '尚未填写 API Base URL',
        };
      }
      try {
        const apiKey = agent.apiKeyEnv ? process.env[agent.apiKeyEnv] || '' : '';
        const res = await fetch(`${baseUrl}/models`, {
          method: 'GET',
          headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) {
          return {
            agentId: agent.id,
            connected: false,
            status: 'error',
            resolvedPath: baseUrl,
            source: 'live_api',
            models: [],
            message: `接口连通失败 (HTTP ${res.status})`,
          };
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
        return {
          agentId: agent.id,
          connected: true,
          status: 'ready',
          resolvedPath: baseUrl,
          source: 'live_api',
          defaultModel: agent.model || models[0]?.id,
          models,
          message: `API 连通成功，实时拉取到 ${models.length} 个可用模型`,
        };
      } catch (err) {
        return {
          agentId: agent.id,
          connected: false,
          status: 'error',
          resolvedPath: baseUrl,
          source: 'live_api',
          models: [],
          message: `无法连接 ${baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    // 3. Codex CLI: verify binary + read ~/.codex/models_cache.json & config.toml default model
    if (agent.driver === 'codex-cli') {
      const discovered = this.readCodexLocalModels();
      const models = discovered.models.length > 0
        ? discovered.models
        : (agent.availableModels ?? []).map((id) => ({ id, name: id }));
      const versionPart = check.version ? ` (${check.version})` : '';
      return {
        agentId: agent.id,
        connected,
        status: check.status,
        version: check.version,
        resolvedPath: check.resolvedPath,
        source: discovered.models.length > 0 ? 'local_cache' : 'cli_probe',
        defaultModel: discovered.defaultModel || agent.model || models[0]?.id,
        models,
        message: connected
          ? discovered.models.length > 0
            ? `Codex CLI 已连通${versionPart}，已从本机 Codex 账号缓存识别到 ${discovered.models.length} 个可用模型`
            : `Codex CLI 已连通${versionPart}，但未在本机 ~/.codex/models_cache.json 找到缓存模型，可手动填写`
          : check.message,
      };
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
      return {
        agentId: agent.id,
        connected,
        status: check.status,
        version: check.version,
        resolvedPath: check.resolvedPath,
        source: claudeDefault ? 'local_cache' : 'cli_probe',
        defaultModel: claudeDefault || agent.model,
        models,
        message: connected
          ? `Claude Code CLI 已连通${versionPart}${claudeDefault ? `，检测到默认模型 ${claudeDefault}` : '（Claude CLI 未公开本地模型清单，可在下方按需填写模型别名如 sonnet / opus）'}`
          : check.message,
      };
    }

    // 5. Antigravity CLI (agy): verify binary + live `agy models` + ~/.gemini/antigravity-cli/settings.json
    if (agent.driver === 'antigravity-cli') {
      const versionPart = check.version ? ` (${check.version})` : '';
      const discovered =
        connected && check.resolvedPath
          ? await this.readAntigravityCliModels(check.resolvedPath)
          : { models: [] as DiscoveredModel[], defaultModel: undefined as string | undefined };
      const models =
        discovered.models.length > 0
          ? discovered.models
          : (agent.availableModels ?? []).filter((id) => isModelId(id)).map((id) => ({ id, name: id }));
      return {
        agentId: agent.id,
        connected,
        status: check.status,
        version: check.version,
        resolvedPath: check.resolvedPath,
        source: discovered.models.length > 0 ? 'cli_probe' : 'configured',
        defaultModel: discovered.defaultModel || agent.model,
        models,
        message: connected
          ? discovered.models.length > 0
            ? `Antigravity CLI (agy) 已连通${versionPart}，已实时拉取到 ${discovered.models.length} 个可用模型`
            : `Antigravity CLI (agy) 已连通${versionPart}，但未能拉取在线模型列表（可检查网络或先运行一次 agy 登录）`
          : check.message,
      };
    }

    // 6. Generic CLI (deepseek-cli / custom-cli)
    const fallbackModels: DiscoveredModel[] = (agent.availableModels ?? [])
      .filter((id) => isModelId(id))
      .map((id) => ({ id, name: id }));
    const versionPart = check.version ? ` (${check.version})` : '';
    return {
      agentId: agent.id,
      connected,
      status: check.status,
      version: check.version,
      resolvedPath: check.resolvedPath,
      source: 'cli_probe',
      defaultModel: agent.model || fallbackModels[0]?.id,
      models: fallbackModels,
      message: connected
        ? `CLI 已连通${versionPart}（当前驱动未暴露自动模型列表接口，可手动维护下方可选模型）`
        : check.message,
    };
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
  ): Promise<{ models: DiscoveredModel[]; defaultModel?: string }> {
    const models: DiscoveredModel[] = [];
    const seen = new Set<string>();
    try {
      const isBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolvedPath);
      const { stdout } = await execFileAsync(resolvedPath, ['models'], {
        timeout: 12_000,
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
    } catch {
      // Fall back gracefully when offline or not authenticated yet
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

    return { models, defaultModel };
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

    if (agent.driver === 'standby-bridge') {
      const res = await this.registry.testConnectivity(agent);
      return {
        agentId: agent.id, name: agent.name, driver: agent.driver, command: '本地桌面待命',
        status: res.ok ? 'ready' : 'missing', desktopAppDetected, message: res.message,
        installHint: '在 MCP 桥接页复制待命指令，并在桌面会话中运行。',
      };
    }

    if (agent.driver === 'openai-compat') {
      if (runLiveTest) {
        const res = await this.registry.testConnectivity(agent);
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
        };
      }
      const hasUrl = Boolean(agent.apiBaseUrl?.trim());
      return {
        agentId: agent.id,
        name: agent.name,
        driver: agent.driver,
        command: agent.apiBaseUrl || 'openai-compat',
        status: hasUrl ? 'ready' : 'missing',
        resolvedPath: agent.apiBaseUrl,
        installHint,
        message: hasUrl ? 'OpenAI 兼容接口已配置（点击单点测试可校验连通性）' : '尚未配置 apiBaseUrl',
      };
    }

    const resolvedPath = await resolveCommandPath(agent.command);
    if (resolvedPath) {
      const probe = await this.registry.testConnectivity({
        ...agent,
        mode: 'real', // always probe actual binary in Doctor
      });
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
        message: probe.message,
      };
    }

    if (desktopAppDetected) {
      return {
        agentId: agent.id,
        name: agent.name,
        driver: agent.driver,
        command: agent.command,
        status: 'desktop_only',
        desktopAppDetected,
        installHint,
        message: `检测到本机桌面端 (${desktopAppDetected})，但未找到 CLI 可执行文件 "${agent.command}"`,
      };
    }

    return {
      agentId: agent.id,
      name: agent.name,
      driver: agent.driver,
      command: agent.command,
      status: 'missing',
      installHint,
      message: `未检测到 CLI 命令 "${agent.command}" 与对应桌面端目录`,
    };
  }
}
