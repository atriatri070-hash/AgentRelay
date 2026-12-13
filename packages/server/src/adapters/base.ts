import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AdapterDriverType,
  AgentConfig,
  AgentEvent,
  AgentEventType,
  AgentId,
  CodexReasoningEffort,
  HandoffTask,
  ModelFallbackPolicy,
  PipelineStepKind,
  TokenUsage,
} from '@agent-relay/shared';

const execFileAsync = promisify(execFile);

export interface AdapterRunContext {
  runId: string;
  stepId: string;
  /** Parent Agent turn ID for attributing stderr, reconnects, and logs */
  turnId?: string;
  workspacePath: string;
  prompt: string;
  agent: AgentConfig;
  modelOverride?: string;
  reasoningEffortOverride?: CodexReasoningEffort;
  modelFallbackPolicy?: ModelFallbackPolicy;
  /** When set, instructs compatible CLI adapters to resume this exact session/thread ID */
  resumeSessionId?: string;
  /** Called immediately when a CLI session/thread ID is observed in stdout */
  onSessionId?: (sessionId: string) => void;
  handoffTaskId?: string;
  onHandoffChanged?: (task: HandoffTask) => void;
  signal?: AbortSignal;
  round?: number;
  kind?: PipelineStepKind;
  role?: 'primary' | 'partner' | 'diplomat' | 'counterpart';
  roleId?: string;
  roleName?: string;
  roleIcon?: string;
  partnerAgentId?: AgentId;
  mode?: 'pipeline' | 'dynamic';
  discussionMode?: 'turn' | 'distill' | 'independent';
  userPrompt?: string;
  forceLgtmInSim?: boolean;
  onEvent: (event: Omit<AgentEvent, 'id' | 'timestamp'>) => void;
}

export interface AdapterRunResult {
  output: string;
  summary?: string;
  handoffContent?: string;
  artifactPaths?: string[];
  actualModel?: string;
  sessionId?: string;
  resumeFailed?: boolean;
  /** Normalized task-level token usage (cachedInputTokens is a subset of inputTokens) */
  usage?: TokenUsage;
  /** Underlying transport/CLI reconnect count within this single turn */
  reconnectCount?: number;
  /** Raw log event count within this single turn */
  logEventCount?: number;
  /** Wall-clock execution duration of this turn in ms */
  durationMs?: number;
  /** True when stream/process disconnected without a terminal completion receipt */
  missingTerminalReceipt?: boolean;
  error?: string;
  exitCode?: number;
}

export class DiscussionAdapterError extends Error {}

export interface AgentAdapter {
  readonly driver: AdapterDriverType;
  execute(ctx: AdapterRunContext): Promise<AdapterRunResult>;
  testConnectivity?(agent: AgentConfig): Promise<{
    ok: boolean;
    message: string;
    version?: string;
    resolvedPath?: string;
  }>;
}

export async function resolveCommandPath(command: string): Promise<string | undefined> {
  const trimmed = command.trim();
  if (!trimmed) return undefined;

  if (path.isAbsolute(trimmed) || trimmed.includes('\\') || trimmed.includes('/')) {
    return fs.existsSync(trimmed) ? trimmed : undefined;
  }

  const locator = process.platform === 'win32' ? 'where.exe' : 'which';
  try {
    const { stdout } = await execFileAsync(locator, [trimmed], {
      timeout: 5000,
      windowsHide: true,
    });
    const candidates = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (candidates.length === 0) return undefined;
    // Prefer .exe over .cmd/.bat on Windows if both exist
    const exeMatch = candidates.find((c) => c.toLowerCase().endsWith('.exe'));
    return exeMatch ?? candidates[0];
  } catch {
    // Fallback to standard Antigravity CLI install paths if PATH has not refreshed yet
    const lower = trimmed.toLowerCase();
    if (lower === 'agy' || lower === 'agy.exe' || lower === 'antigravity') {
      const candidates =
        process.platform === 'win32'
          ? [
              path.join(
                process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
                'agy',
                'bin',
                'agy.exe',
              ),
            ]
          : [
              path.join(os.homedir(), '.local', 'bin', 'agy'),
              '/usr/local/bin/agy',
            ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }
    return undefined;
  }
}

const CODEX_GLOBAL_OPTIONS_WITH_VALUE = new Set([
  '-c', '--config', '--enable', '--disable', '--remote', '--remote-auth-token-env', '--env',
  '-i', '--image', '-m', '--model', '--local-provider', '-p', '--profile', '-s', '--sandbox',
  '-C', '--cd', '--add-dir', '-a', '--ask-for-approval',
]);

function findCodexExecIndex(args: string[]): number {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--' || arg === '-') return -1;
    if (!arg.startsWith('-')) return arg === 'exec' || arg === 'e' ? i : -1;
    if (CODEX_GLOBAL_OPTIONS_WITH_VALUE.has(arg)) i += 1;
  }
  return -1;
}

function codexConfigOverride(arg: string, nextArg: string | undefined): string | undefined {
  if (arg === '-c' || arg === '--config') return nextArg;
  return arg.match(/^(?:--config=|-c=?)([^=].*)$/)?.[1];
}

function isMxcFeatureFlag(arg: string, nextArg: string | undefined): boolean {
  return ((arg === '--enable' || arg === '--disable') && nextArg === 'prefer_mxc') ||
    arg === '--enable=prefer_mxc' || arg === '--disable=prefer_mxc';
}

export function preferWindowsCodexSandbox(args: string[], platform = process.platform, insertAt = 0): string[] {
  if (platform !== 'win32') return args;
  for (let i = 0; i < args.length && args[i] !== '--'; i += 1) {
    const value = codexConfigOverride(args[i], args[i + 1]);
    if (isMxcFeatureFlag(args[i], args[i + 1]) ||
        (value && /^\s*features(?:\.prefer_mxc\s*=|\s*=.*\bprefer_mxc\s*=)/.test(value))) return args;
  }
  return [...args.slice(0, insertAt), '-c', 'features.prefer_mxc=true', ...args.slice(insertAt)];
}

export function windowsBatchArgs(args: string[]): string[] {
  return args.map((arg) => `"${arg.replace(/"/g, '\\"').replace(/\r?\n/g, ' ')}"`);
}

function isCodexSandboxConfigArg(value: string | undefined): boolean {
  return value !== undefined && /^\s*(sandbox_mode|approval_policy)\s*=/.test(value);
}

function stripBeforeDoubleDash(
  template: string[],
  shouldStrip: (arg: string, nextArg: string | undefined) => number,
): string[] {
  const separator = template.indexOf('--');
  const limit = separator < 0 ? template.length : separator;
  const kept: string[] = [];
  for (let i = 0; i < limit; i += 1) {
    const skipCount = shouldStrip(template[i], i + 1 < limit ? template[i + 1] : undefined);
    if (skipCount > 0) {
      i += skipCount - 1;
    } else {
      kept.push(template[i]);
    }
  }
  return separator < 0 ? kept : [...kept, ...template.slice(separator)];
}

export function buildCliArgs(
  agent: AgentConfig,
  prompt: string,
  workspacePath: string,
  model?: string,
  resumeSessionId?: string,
  reasoningEffort?: CodexReasoningEffort,
): { args: string[]; passPromptViaStdin: boolean } {
  const rawTemplate = Array.isArray(agent.argsTemplate) ? agent.argsTemplate : [];
  const effectiveEffort = agent.driver === 'codex-cli' ? reasoningEffort ?? agent.reasoningEffort : undefined;
  let template = effectiveEffort && (resumeSessionId || findCodexExecIndex(rawTemplate) >= 0)
    ? stripBeforeDoubleDash(rawTemplate, (arg, nextArg) => {
        const value = codexConfigOverride(arg, nextArg);
        if (value === undefined || !/^\s*model_reasoning_effort\s*=/.test(value)) return 0;
        return arg === '-c' || arg === '--config' ? 2 : 1;
      })
    : [...rawTemplate];

  const permissionLevel = agent.permissionLevel;
  const hasExplicitPermission = Boolean(permissionLevel && permissionLevel !== 'default');

  // Codex explicit session resume: codex exec resume [OPTIONS] <SESSION_ID> <PROMPT>
  if (resumeSessionId && agent.driver === 'codex-cli') {
    const resumeArgs: string[] = ['exec', 'resume'];
    const preserveFlags = new Set([
      '--skip-git-repo-check',
      '--dangerously-bypass-hook-trust',
      '--trust',
      '--all',
      '--strict-config',
      '--ignore-user-config',
      '--ignore-rules',
    ]);
    let manualSandboxMode: string | undefined;
    let hasManualSandboxConfig = false;
    let hasManualFullBypass = false;

    for (let i = 0; i < template.length; i += 1) {
      const arg = template[i];
      if (arg === '--') break;
      const nextArg = template[i + 1] === '--' ? undefined : template[i + 1];
      const configValue = codexConfigOverride(arg, nextArg);
      if (preserveFlags.has(arg)) {
        resumeArgs.push(arg);
      } else if (arg === '--dangerously-bypass-approvals-and-sandbox') {
        if (!hasExplicitPermission) {
          resumeArgs.push(arg);
          hasManualFullBypass = true;
        }
      } else if (configValue !== undefined) {
        if (arg === '-c' || arg === '--config') i += 1;
        if (hasExplicitPermission && isCodexSandboxConfigArg(configValue)) {
          continue;
        }
        if (/^\s*sandbox_mode\s*=/.test(configValue)) {
          hasManualSandboxConfig = true;
        }
        resumeArgs.push('-c', configValue);
      } else if (isMxcFeatureFlag(arg, nextArg) || arg === '-p' || arg === '--profile') {
        resumeArgs.push(arg);
        if (!arg.includes('=') && nextArg !== undefined) resumeArgs.push(template[++i]);
      } else if (arg.startsWith('--profile=') || /^-p=?[^-]/.test(arg)) {
        resumeArgs.push(arg);
      } else if (!hasExplicitPermission) {
        if ((arg === '-s' || arg === '--sandbox') && nextArg) {
          manualSandboxMode = nextArg;
          i += 1;
        } else if (arg.startsWith('--sandbox=')) {
          manualSandboxMode = arg.slice('--sandbox='.length);
        } else if (arg.startsWith('-s') && arg.length > 2) {
          manualSandboxMode = arg.slice(arg.startsWith('-s=') ? 3 : 2);
        } else if (arg === '--full-auto' || arg === '--approve-for-me') {
          if (!manualSandboxMode) manualSandboxMode = 'workspace-write';
        }
      }
    }

    if (hasExplicitPermission) {
      if (permissionLevel === 'full') {
        resumeArgs.push('--dangerously-bypass-approvals-and-sandbox');
      } else if (permissionLevel === 'workspace') {
        resumeArgs.push('-c', 'sandbox_mode="workspace-write"');
      } else if (permissionLevel === 'readonly') {
        resumeArgs.push('-c', 'sandbox_mode="read-only"');
      }
    } else if (!hasManualFullBypass && !hasManualSandboxConfig && manualSandboxMode) {
      resumeArgs.push('-c', `sandbox_mode=${JSON.stringify(manualSandboxMode)}`);
    }

    if (effectiveEffort) resumeArgs.push('-c', `model_reasoning_effort="${effectiveEffort}"`);
    resumeArgs.push('--json');
    if (model) {
      resumeArgs.push('-m', model);
    }
    resumeArgs.push(resumeSessionId, prompt);
    return {
      args: resumeArgs,
      passPromptViaStdin: false,
    };
  }

  let codexExecIndex = agent.driver === 'codex-cli' ? findCodexExecIndex(template) : -1;

  // When an explicit permissionLevel is selected (full / workspace / readonly), strip conflicting
  // permission/sandbox flags from argsTemplate so stale flags never silently override the chosen level.
  // Only `permissionLevel === 'default'` (or undefined) leaves argsTemplate permission flags untouched.
  if (hasExplicitPermission) {
    if (codexExecIndex >= 0) {
      template = stripBeforeDoubleDash(template, (arg, nextArg) => {
        if (
          arg === '--dangerously-bypass-approvals-and-sandbox' ||
          arg === '--full-auto' ||
          arg === '--approve-for-me' ||
          arg.startsWith('--sandbox=') ||
          (arg.startsWith('-s') && arg.length > 2)
        ) {
          return 1;
        }
        if ((arg === '--sandbox' || arg === '-s') && nextArg !== undefined) {
          return 2;
        }
        if (isCodexSandboxConfigArg(codexConfigOverride(arg, nextArg))) {
          return arg === '-c' || arg === '--config' ? 2 : 1;
        }
        return 0;
      });
      codexExecIndex = findCodexExecIndex(template);
      if (permissionLevel === 'full') {
        template.splice(codexExecIndex + 1, 0, '--dangerously-bypass-approvals-and-sandbox');
      } else if (permissionLevel === 'workspace') {
        template.splice(codexExecIndex + 1, 0, '-s', 'workspace-write');
      } else if (permissionLevel === 'readonly') {
        template.splice(codexExecIndex + 1, 0, '-s', 'read-only');
      }
    } else if (agent.driver === 'claude-cli') {
      template = stripBeforeDoubleDash(template, (arg, nextArg) => {
        if (
          arg === '--dangerously-skip-permissions' ||
          arg === '--allow-dangerously-skip-permissions' ||
          arg.startsWith('--permission-mode=')
        ) {
          return 1;
        }
        if (arg === '--permission-mode' && nextArg !== undefined) {
          return 2;
        }
        return 0;
      });
      const separator = template.indexOf('--');
      const limit = separator < 0 ? template.length : separator;
      const permFlags =
        permissionLevel === 'full'
          ? ['--dangerously-skip-permissions']
          : permissionLevel === 'workspace'
            ? ['--permission-mode', 'acceptEdits']
            : permissionLevel === 'readonly'
              ? ['--permission-mode', 'plan']
              : [];
      if (permFlags.length > 0) {
        template = [...template.slice(0, limit), ...permFlags, ...template.slice(limit)];
      }
    } else if (agent.driver === 'antigravity-cli') {
      template = stripBeforeDoubleDash(template, (arg, nextArg) => {
        if (
          arg === '--dangerously-skip-permissions' ||
          arg === '--sandbox' ||
          arg.startsWith('--mode=')
        ) {
          return 1;
        }
        if (arg === '--mode' && nextArg !== undefined) {
          return 2;
        }
        return 0;
      });
      const separator = template.indexOf('--');
      const limit = separator < 0 ? template.length : separator;
      const permFlags =
        permissionLevel === 'full'
          ? ['--dangerously-skip-permissions']
          : permissionLevel === 'workspace'
            ? ['--mode', 'accept-edits']
            : permissionLevel === 'readonly'
              ? ['--mode', 'plan', '--sandbox']
              : [];
      if (permFlags.length > 0) {
        template = [...template.slice(0, limit), ...permFlags, ...template.slice(limit)];
      }
    }
  }
  // Capture thread IDs from Codex exec even when global options come before it.
  if (codexExecIndex >= 0) {
    if (effectiveEffort) template.splice(codexExecIndex + 1, 0, '-c', `model_reasoning_effort="${effectiveEffort}"`);
    const separator = template.indexOf('--');
    const options = separator < 0 ? template : template.slice(0, separator);
    if (!options.includes('--json')) template.splice(codexExecIndex + 1, 0, '--json');
  }
  // For claude-cli explicit resume, inject `--resume <sessionId>`
  if (resumeSessionId && agent.driver === 'claude-cli') {
    const filtered: string[] = [];
    for (let i = 0; i < template.length; i += 1) {
      if (template[i] === '--resume' || template[i] === '-r') {
        i += 1;
      } else if (!template[i].startsWith('--resume=')) {
        filtered.push(template[i]);
      }
    }
    template = ['--resume', resumeSessionId, ...filtered];
  }

  // For antigravity-cli (agy) explicit resume, inject `--conversation <conversationId>`
  if (resumeSessionId && agent.driver === 'antigravity-cli') {
    const filtered: string[] = [];
    for (let i = 0; i < template.length; i += 1) {
      const arg = template[i];
      if (arg === '--conversation' || arg === '--resume' || arg === '-r') {
        i += 1;
      } else if (
        arg === '--continue' ||
        arg === '-c' ||
        arg.startsWith('--conversation=') ||
        arg.startsWith('--resume=')
      ) {
        // strip conflicting conversation/resume flags
      } else {
        filtered.push(arg);
      }
    }
    template = ['--conversation', resumeSessionId, ...filtered];
  }

  const hasPlaceholder = template.some((arg) => arg.includes('{{model}}'));
  if (hasPlaceholder && !model) throw new Error('参数模板要求模型，请设置默认模型或为此步骤选择模型');
  if (
    model &&
    !hasPlaceholder &&
    (agent.driver === 'codex-cli' || agent.driver === 'claude-cli' || agent.driver === 'antigravity-cli')
  ) {
    const separator = template.indexOf('--');
    const limit = separator < 0 ? template.length : separator;
    const options: string[] = [];
    for (let i = 0; i < limit; i += 1) {
      const arg = template[i];
      const isCodex = agent.driver === 'codex-cli';
      if (arg === '--model' || (isCodex && arg === '-m')) {
        i += 1;
      } else if (!arg.startsWith('--model=') && !(isCodex && arg.startsWith('-m'))) {
        options.push(arg);
      }
    }
    template = [...options, '--model', model, ...template.slice(limit)];
  }
  let usedPromptPlaceholder = false;

  const args = template.map((item) => {
    let replaced = item.replace(/\{\{workspace\}\}/g, () => workspacePath);
    if (model) replaced = replaced.replaceAll('{{model}}', model);
    if (replaced.includes('{{prompt}}')) {
      usedPromptPlaceholder = true;
      replaced = replaced.replace(/\{\{prompt\}\}/g, () => prompt);
    }
    return replaced;
  });

  return {
    args,
    passPromptViaStdin: !usedPromptPlaceholder,
  };
}

export async function killProcessTree(pid: number | undefined): Promise<void> {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      await execFileAsync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, timeout: 2000 });
    } catch {
      // The process may already have exited, or taskkill may lack process-tree access.
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Nothing else to terminate.
      }
    }
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // ignore
      }
    }
  }
}

export interface CliParsedLine {
  type?: AgentEventType;
  text: string;
  isFinalChunk?: boolean;
  actualModel?: string;
  /** Normalized token usage reported by this line */
  usage?: TokenUsage;
  /** Stable deduplication key so duplicate terminal events are counted only once */
  usageEventKey?: string;
  /** True when this line represents a terminal completion receipt (e.g. turn.completed / result) */
  isTerminalReceipt?: boolean;
  /** True when this line represents an underlying reconnect/retry attempt */
  isReconnect?: boolean;
}

export interface CliSpawnOptions {
  ctx: AdapterRunContext;
  env?: NodeJS.ProcessEnv;
  parseStdoutLine?: (line: string) => CliParsedLine | null;
  requireTerminalReceipt?: boolean;
}

const RECONNECT_LINE_PATTERN =
  /\b(?:re-?connect(?:ing|ed|ion)?|retry(?:ing)?\s+(?:connection|stream|request|transport)|stream\s+(?:disconnected|interrupted|dropped)|connection\s+(?:lost|reset|dropped|closed\s+unexpectedly)|econnreset|etimedout|socket\s+hang\s+up)\b|重连|断开重试|重新连接/i;

const DISCONNECT_ERROR_PATTERN =
  /\b(?:stream\s+(?:disconnected|interrupted|closed|ended\s+unexpectedly)|connection\s+(?:lost|reset|dropped|closed)|econnreset|socket\s+hang\s+up|unexpected\s+eof|network\s+error|re-?connect(?:ing|ion)?\s+failed)\b|断线|连接中断|网络中断|重连失败/i;

export function isReconnectLogLine(line: string): boolean {
  return RECONNECT_LINE_PATTERN.test(line);
}

export function isDisconnectErrorText(text: string): boolean {
  return DISCONNECT_ERROR_PATTERN.test(text);
}

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\x1B\[[0-9;]*[a-zA-Z]/g;

function normalizeReconnectSignature(line: string): { sig: string; attemptKey?: string } {
  const cleaned = line
    .replace(ANSI_ESCAPE_RE, '')
    .replace(/^\[(?:stderr|stdout|warn|warning|error|info|debug|重连\s*#\d+)\]\s*/gi, '')
    .replace(/^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\s*/i, '')
    .replace(/^(?:warn|warning|error|info|debug)\s*[:\-|]?\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  const attemptMatch = cleaned.match(/\b(\d+\s*\/\s*\d+)\b/) || cleaned.match(/\b(?:attempt|retry)\s*#?\s*(\d+)\b/);
  const attemptKey = attemptMatch ? attemptMatch[1].replace(/\s+/g, '') : undefined;
  return { sig: cleaned, attemptKey };
}

const THINKING_JSON_TYPES = new Set([
  'thinking',
  'reasoning',
  'thought',
  'redacted_thinking',
  'thinking_delta',
  'reasoning_delta',
]);

/**
 * Drop upstream CoT / thinking / reasoning JSON blocks so raw internal reasoning
 * is never emitted, stored, or forwarded across agents.
 */
export function parseSafeCliJsonOrTextLine(
  line: string,
  structuredOnly = false,
): { type?: AgentEventType; text: string; isFinalChunk?: boolean } | null {
  if (structuredOnly) return null;
  if (!line.startsWith('{')) {
    return { type: 'message', text: line, isFinalChunk: true };
  }
  try {
    const obj = JSON.parse(line) as Record<string, unknown>;
    const rawType = typeof obj.type === 'string' ? obj.type.toLowerCase() : '';
    if (THINKING_JSON_TYPES.has(rawType)) {
      return null;
    }

    const contentBlock = obj.content_block as { type?: unknown } | undefined;
    if (
      contentBlock &&
      typeof contentBlock.type === 'string' &&
      THINKING_JSON_TYPES.has(contentBlock.type.toLowerCase())
    ) {
      return null;
    }

    const delta = obj.delta as { type?: unknown; text?: unknown } | undefined;
    if (delta && typeof delta.type === 'string') {
      const deltaType = delta.type.toLowerCase();
      if (THINKING_JSON_TYPES.has(deltaType)) {
        return null;
      }
      if (deltaType === 'text_delta' && typeof delta.text === 'string' && delta.text.trim()) {
        return { type: 'message', text: delta.text, isFinalChunk: true };
      }
    }

    const textCandidate =
      typeof obj.result === 'string'
        ? obj.result
        : typeof obj.text === 'string'
          ? obj.text
          : typeof obj.content === 'string'
            ? obj.content
            : undefined;
    if (textCandidate !== undefined) {
      return textCandidate.trim()
        ? { type: 'message', text: textCandidate, isFinalChunk: true }
        : null;
    }

    // Drop pure thinking/reasoning/thought payloads with no public text
    if ('thinking' in obj || 'reasoning' in obj || 'reasoning_content' in obj || 'thought' in obj) {
      return null;
    }

    return { type: 'message', text: line, isFinalChunk: true };
  } catch {
    return { type: 'message', text: line, isFinalChunk: true };
  }
}

export function extractSessionIdFromLine(line: string): string | undefined {
  if (!line.startsWith('{')) return undefined;
  try {
    const obj = JSON.parse(line) as Record<string, unknown>;
    const nestedResult = obj.result && typeof obj.result === 'object' ? (obj.result as Record<string, unknown>) : undefined;
    const nestedStep = obj.step_update && typeof obj.step_update === 'object' ? (obj.step_update as Record<string, unknown>) : undefined;
    const candidate =
      typeof obj.thread_id === 'string'
        ? obj.thread_id
        : typeof obj.conversation_id === 'string'
          ? obj.conversation_id
          : typeof obj.conversationId === 'string'
            ? obj.conversationId
            : typeof obj.session_id === 'string'
              ? obj.session_id
              : typeof obj.sessionId === 'string'
                ? obj.sessionId
                : typeof nestedResult?.conversation_id === 'string'
                  ? nestedResult.conversation_id
                  : typeof nestedStep?.conversation_id === 'string'
                    ? nestedStep.conversation_id
                    : undefined;
    return candidate?.trim() || undefined;
  } catch {
    return undefined;
  }
}

const SESSION_RESUME_ERROR_PATTERNS: RegExp[] = [
  /\b(?:sessions?|threads?|conversations?)(?:[_\s-]+id)?\b[^.!?\r\n]{0,40}\b(?:not\s+found|invalid|expired|unknown|missing|does\s+not\s+exist|do\s+not\s+exist|doesn't\s+exist|no\s+such|corrupt(?:ed)?|unavailable)\b/i,
  /\b(?:not\s+found|invalid|expired|unknown|missing|no\s+such|corrupt(?:ed)?|unavailable)\b[^.!?\r\n]{0,40}\b(?:sessions?|threads?|conversations?)(?:[_\s-]+id)?\b/i,
  /\bno\s+(?:sessions?|threads?|conversations?)\b[^.!?\r\n]{0,40}\bfound\b/i,
  /\b(?:failed\s+to\s+resume|cannot\s+resume|can't\s+resume|unable\s+to\s+resume|could\s+not\s+resume)\b/i,
  /\bresume(?:\s+(?:session|thread|conversation|id))?\b[^.!?\r\n]{0,30}\b(?:not\s+found|invalid|expired|missing|does\s+not\s+exist|do\s+not\s+exist|doesn't\s+exist|no\s+such|corrupt(?:ed)?|failed)\b/i,
  /(?:会话|线程|对话|续接)[^\r\n。！？]{0,20}(?:无法找到|找不到|未找到|已失效|失效|已过期|过期|不存在|无效|损坏)/,
  /(?:无法找到|找不到|未找到|无效|损坏)[^\r\n。！？]{0,20}(?:会话|线程|对话)/,
];

/**
 * Determine whether CLI stderr/error text explicitly indicates a broken/missing
 * session or thread rather than a generic auth, rate-limit, network, or flag/model error.
 */
export function isSessionResumeError(errText: string): boolean {
  const trimmed = errText.trim();
  if (!trimmed) return false;
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean) continue;
    if (SESSION_RESUME_ERROR_PATTERNS.some((re) => re.test(clean))) {
      return true;
    }
  }
  return false;
}

export async function spawnCliProcess(options: CliSpawnOptions): Promise<AdapterRunResult> {
  const { ctx, parseStdoutLine, requireTerminalReceipt } = options;
  const { agent, workspacePath, prompt, signal, runId, stepId, turnId, onEvent } = ctx;
  const startedAtMs = Date.now();

  const resolved = await resolveCommandPath(agent.command);
  if (signal?.aborted) return { output: '', error: '任务已取消', exitCode: -1, durationMs: Date.now() - startedAtMs };
  if (!resolved) {
    const msg = `未找到 CLI 可执行文件 "${agent.command}"，请在 Doctor 中检查安装或切换为演练模式 (simulate)。`;
    onEvent({
      runId,
      stepId,
      turnId,
      agentId: agent.id,
      type: 'error',
      content: msg,
    });
    return { output: '', error: msg, exitCode: -1, durationMs: Date.now() - startedAtMs };
  }

  const isWindowsBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolved);
  let cliAgent = agent;
  if (ctx.discussionMode) {
    if (isWindowsBatch) {
      throw new DiscussionAdapterError('圆桌需要原生 CLI 可执行文件，无法通过 Windows 批处理启动。');
    }
    const argsTemplate = stripBeforeDoubleDash(agent.argsTemplate, (arg) => {
      if (arg.startsWith('--dangerously-') || arg === '--continue') return 1;
      if (agent.driver === 'claude-cli' || agent.driver === 'antigravity-cli') {
        if (['-r', '--resume', '--conversation', '--session-id'].includes(arg)) return 2;
        if (/^--(?:resume|conversation|session-id)=/.test(arg) || arg === '-c') return 1;
      }
      return 0;
    });
    if (agent.driver === 'codex-cli' &&
      (findCodexExecIndex(argsTemplate) < 0 || argsTemplate.includes('resume'))) {
      throw new DiscussionAdapterError('圆桌 Codex 参数模板必须使用 exec，由圆桌管理会话续接。');
    }
    cliAgent = { ...agent, argsTemplate };
  }
  const { args, passPromptViaStdin } = buildCliArgs(
    cliAgent,
    prompt,
    workspacePath,
    ctx.modelOverride,
    ctx.resumeSessionId,
    ctx.reasoningEffortOverride,
  );
  // On Windows, .cmd/.bat shims cannot be spawned without shell (CVE-2024-27980);
  // if prompt is multiline and using .cmd, pass sanitized single-line or stdin when supported.
  const execIndex = agent.driver === 'codex-cli' ? findCodexExecIndex(args) : -1;
  const cliArgs = execIndex >= 0
    ? preferWindowsCodexSandbox(args, process.platform, execIndex + (args[execIndex + 1] === 'resume' ? 2 : 1))
    : args;
  const spawnArgs = isWindowsBatch ? windowsBatchArgs(cliArgs) : cliArgs;

  onEvent({
    runId,
    stepId,
    turnId,
    agentId: agent.id,
    type: 'tool_call',
    content: ctx.resumeSessionId
      ? `续接 CLI 会话 (${ctx.resumeSessionId.slice(0, 12)}…): ${path.basename(resolved)}`
      : `启动 CLI: ${path.basename(resolved)} (${agent.driver})`,
    meta: { command: resolved, resumed: Boolean(ctx.resumeSessionId), turnId },
  });
  if (signal?.aborted) return { output: '', error: '任务已取消', exitCode: -1 };

  return new Promise<AdapterRunResult>((resolve) => {
    const child = spawn(resolved, spawnArgs, {
      cwd: workspacePath,
      shell: isWindowsBatch,
      windowsHide: true,
      detached: process.platform !== 'win32',
      env: options.env ?? { ...process.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stdoutLines: string[] = [];
    const stderrLines: string[] = [];
    const stdoutErrorLines: string[] = [];
    const textOutputParts: string[] = [];
    const seenUsageKeys = new Set<string>();
    const recentReconnects: Array<{
      stream: 'stdout' | 'stderr';
      sig: string;
      attemptKey?: string;
      ts: number;
    }> = [];
    let capturedSessionId: string | undefined = ctx.resumeSessionId;
    let capturedActualModel: string | undefined;
    let capturedUsage: TokenUsage | undefined;
    let reconnectCount = 0;
    let logEventCount = 1; // includes initial tool_call launch event
    let sawStructuredStream = false;
    let sawTerminalReceipt = false;
    let sawDisconnectSignal = false;
    let hasSideEffectOrOutput = false;
    let stdoutBuf = '';
    let stderrBuf = '';
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let termination: Promise<void> | undefined;

    const registerReconnect = (stream: 'stdout' | 'stderr', rawText: string): boolean => {
      const now = Date.now();
      const { sig, attemptKey } = normalizeReconnectSignature(rawText);
      const DEDUPE_WINDOW_MS = 1500;
      // Prune stale entries
      while (recentReconnects.length > 0 && now - recentReconnects[0].ts > DEDUPE_WINDOW_MS) {
        recentReconnects.shift();
      }
      // Deduplicate mirrored reconnect emitted on both stdout and stderr within short window
      const isCrossStreamMirror = recentReconnects.some((entry) => {
        if (entry.stream === stream) return false;
        if (attemptKey && entry.attemptKey && attemptKey === entry.attemptKey) return true;
        if (sig && entry.sig) {
          if (sig === entry.sig) return true;
          const minLen = Math.min(sig.length, entry.sig.length);
          if (minLen >= 12 && (sig.includes(entry.sig) || entry.sig.includes(sig))) return true;
        }
        return false;
      });
      recentReconnects.push({ stream, sig, attemptKey, ts: now });
      if (isCrossStreamMirror) {
        return false;
      }
      reconnectCount += 1;
      return true;
    };

    const recordUsage = (usage: TokenUsage, key?: string, isTerminal?: boolean) => {
      const dedupeKey = key || (isTerminal ? '__terminal_usage__' : undefined);
      if (dedupeKey && seenUsageKeys.has(dedupeKey)) {
        return;
      }
      if (dedupeKey) {
        seenUsageKeys.add(dedupeKey);
      }
      if (!capturedUsage) {
        capturedUsage = { ...usage };
        return;
      }
      const nextInput = capturedUsage.inputTokens + usage.inputTokens;
      const nextOutput = capturedUsage.outputTokens + usage.outputTokens;
      const hasCached =
        capturedUsage.cachedInputTokens !== undefined || usage.cachedInputTokens !== undefined;
      const nextCached = hasCached
        ? Math.min((capturedUsage.cachedInputTokens ?? 0) + (usage.cachedInputTokens ?? 0), nextInput)
        : undefined;
      capturedUsage = {
        inputTokens: nextInput,
        ...(nextCached !== undefined ? { cachedInputTokens: nextCached } : {}),
        outputTokens: nextOutput,
        totalTokens: nextInput + nextOutput,
        cachedInputSemantics: 'included_in_input',
        source: capturedUsage.source || usage.source,
      };
    };

    const finish = (result: AdapterRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutHandle);
      signal?.removeEventListener('abort', onAbort);
      resolve({
        ...result,
        durationMs: result.durationMs ?? Date.now() - startedAtMs,
        reconnectCount,
        logEventCount,
        usage: result.usage ?? capturedUsage,
      });
    };

    const onAbort = () => {
      aborted = true;
      termination ??= killProcessTree(child.pid);
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    const timeoutMs = agent.timeoutMs > 0 ? agent.timeoutMs : 180_000;
    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      termination ??= killProcessTree(child.pid);
    }, timeoutMs);

    const handleStdoutLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      stdoutLines.push(trimmed);
      if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        sawStructuredStream = true;
      }
      const foundSession = extractSessionIdFromLine(trimmed);
      if (foundSession && foundSession !== capturedSessionId) {
        capturedSessionId = foundSession;
        ctx.onSessionId?.(foundSession);
      }

      if (parseStdoutLine) {
        const parsed = parseStdoutLine(trimmed);
        if (parsed) {
          if (parsed.actualModel && !capturedActualModel) {
            capturedActualModel = parsed.actualModel;
          }
          if (parsed.isTerminalReceipt) {
            sawTerminalReceipt = true;
          }
          if (parsed.usage) {
            recordUsage(parsed.usage, parsed.usageEventKey, parsed.isTerminalReceipt);
          }
          // Hard guard: never emit raw thinking events
          if (parsed.type === 'thinking') {
            return;
          }
          const isReconnect = parsed.isReconnect || parsed.type === 'reconnect';
          if (parsed.type === 'error' || isReconnect) {
            if (isDisconnectErrorText(parsed.text)) {
              sawDisconnectSignal = true;
            }
            if (parsed.type === 'error') {
              stdoutErrorLines.push(parsed.text);
            }
          }
          let countedAsReconnect = false;
          if (isReconnect) {
            countedAsReconnect = registerReconnect('stdout', parsed.text);
          }
          if (
            parsed.type === 'message' ||
            parsed.type === 'tool_call' ||
            parsed.type === 'file_changed' ||
            parsed.isFinalChunk
          ) {
            hasSideEffectOrOutput = true;
          }
          if (parsed.type === 'message' || parsed.isFinalChunk) {
            textOutputParts.push(parsed.text);
          }
          logEventCount += 1;
          onEvent({
            runId,
            stepId,
            turnId,
            agentId: agent.id,
            type: countedAsReconnect ? 'reconnect' : isReconnect ? 'status' : parsed.type ?? 'message',
            content: parsed.text,
            meta: countedAsReconnect
              ? { stream: 'stdout', attempt: reconnectCount, turnId }
              : isReconnect
                ? { stream: 'stdout', turnId, duplicateOfReconnect: true }
                : { turnId },
          });
          return;
        }
        return;
      }

      hasSideEffectOrOutput = true;
      textOutputParts.push(trimmed);
      logEventCount += 1;
      onEvent({
        runId,
        stepId,
        turnId,
        agentId: agent.id,
        type: 'message',
        content: trimmed,
        meta: { turnId },
      });
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? '';
      for (const line of lines) {
        handleStdoutLine(line);
      }
    });

    const handleStderrLine = (rawLine: string) => {
      const t = rawLine.trim();
      if (!t) return;
      stderrLines.push(t);
      if (isDisconnectErrorText(t)) {
        sawDisconnectSignal = true;
      }
      const isReconnect = isReconnectLogLine(t);
      const countedAsReconnect = isReconnect ? registerReconnect('stderr', t) : false;
      logEventCount += 1;
      onEvent({
        runId,
        stepId,
        turnId,
        agentId: agent.id,
        type: countedAsReconnect ? 'reconnect' : 'status',
        content: countedAsReconnect ? `[重连 #${reconnectCount}] ${t}` : `[stderr] ${t}`,
        meta: countedAsReconnect
          ? { stream: 'stderr', attempt: reconnectCount, turnId }
          : isReconnect
            ? { stream: 'stderr', turnId, duplicateOfReconnect: true }
            : { stream: 'stderr', turnId },
      });
    };

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
      const lines = stderrBuf.split(/\r?\n/);
      stderrBuf = lines.pop() ?? '';
      for (const line of lines) {
        handleStderrLine(line);
      }
    });

    child.on('error', (err) => {
      const msg = `CLI 进程启动失败: ${err.message}`;
      logEventCount += 1;
      onEvent({ runId, stepId, turnId, agentId: agent.id, type: 'error', content: msg, meta: { turnId } });
      finish({ output: textOutputParts.join('\n'), error: msg, exitCode: -1 });
    });

    child.on('close', async (code) => {
      if (termination) await termination;
      if (stdoutBuf.trim()) handleStdoutLine(stdoutBuf);
      if (stderrBuf.trim()) handleStderrLine(stderrBuf);

      // When a structured parser is configured, never fall back to raw unfiltered stdoutLines
      // so filtered thinking/reasoning JSON lines can never leak into output.
      const output = parseStdoutLine
        ? textOutputParts.join('\n')
        : textOutputParts.length > 0
          ? textOutputParts.join('\n')
          : stdoutLines.join('\n');

      if (aborted) {
        finish({ output, actualModel: capturedActualModel, sessionId: capturedSessionId, error: '执行被用户中止', exitCode: code ?? -1 });
        return;
      }
      if (timedOut) {
        const msg = `CLI 执行超时 (${timeoutMs}ms)`;
        logEventCount += 1;
        onEvent({ runId, stepId, turnId, agentId: agent.id, type: 'error', content: msg, meta: { turnId } });
        finish({
          output,
          actualModel: capturedActualModel,
          sessionId: capturedSessionId,
          missingTerminalReceipt: sawStructuredStream && !sawTerminalReceipt,
          error: msg,
          exitCode: code ?? -1,
        });
        return;
      }
      if (code !== 0) {
        const stderrDetail = stderrLines.slice(-5).join('\n');
        const stdoutErrDetail = stdoutErrorLines.slice(-5).join('\n');
        const fallbackStdout = !hasSideEffectOrOutput && !requireTerminalReceipt ? stdoutLines.slice(-5).join('\n') : '';
        const errDetail = stderrDetail || stdoutErrDetail || fallbackStdout || `进程退出码 ${code}`;
        const missingTerminalReceipt =
          !sawTerminalReceipt &&
          (sawDisconnectSignal ||
            reconnectCount > 0 ||
            isDisconnectErrorText(errDetail) ||
            (sawStructuredStream && hasSideEffectOrOutput));
        const msg = missingTerminalReceipt
          ? `CLI 断线且缺少终态回执 (exit=${code})，结果未知: ${errDetail}`
          : `CLI 执行失败 (exit=${code}): ${errDetail}`;
        logEventCount += 1;
        onEvent({ runId, stepId, turnId, agentId: agent.id, type: 'error', content: msg, meta: { turnId, missingTerminalReceipt } });
        finish({
          output,
          actualModel: capturedActualModel,
          sessionId: capturedSessionId,
          missingTerminalReceipt,
          // Only treat as resume failure when no progress occurred and the error explicitly indicates session/thread invalidity
          resumeFailed: Boolean(ctx.resumeSessionId) && !hasSideEffectOrOutput && isSessionResumeError(errDetail),
          error: msg,
          exitCode: code ?? 1,
        });
        return;
      }

      const combinedErrDetail = [...stderrLines.slice(-5), ...stdoutErrorLines.slice(-5)].join('\n');
      const missingTerminalOnZero =
        !sawTerminalReceipt &&
        (sawDisconnectSignal ||
          isDisconnectErrorText(combinedErrDetail) ||
          (reconnectCount > 0 && (sawStructuredStream || !hasSideEffectOrOutput)));
      if (missingTerminalOnZero || (requireTerminalReceipt && !sawTerminalReceipt)) {
        const reason = missingTerminalOnZero ? 'CLI 断线且缺少终态回执' : 'CLI 未返回终态回执';
        const msg = `${reason} (exit=0)，结果未知${combinedErrDetail ? `: ${combinedErrDetail}` : ''}`;
        logEventCount += 1;
        onEvent({ runId, stepId, turnId, agentId: agent.id, type: 'error', content: msg, meta: { turnId, missingTerminalReceipt: true } });
        finish({
          output,
          actualModel: capturedActualModel,
          sessionId: capturedSessionId,
          missingTerminalReceipt: true,
          error: msg,
          exitCode: 0,
        });
        return;
      }

      finish({
        output,
        summary: output.split(/\r?\n/).slice(-3).join(' ').slice(0, 200),
        actualModel: capturedActualModel,
        sessionId: capturedSessionId,
        exitCode: 0,
      });
    });

    if (passPromptViaStdin && child.stdin) {
      child.stdin.write(prompt, 'utf8');
      child.stdin.end();
    } else {
      child.stdin?.end();
    }
  });
}

export async function probeCliVersion(
  agent: AgentConfig,
  versionArgs: string[] = ['--version'],
): Promise<{ ok: boolean; message: string; version?: string; resolvedPath?: string }> {
  const resolved = await resolveCommandPath(agent.command);
  if (!resolved) {
    return {
      ok: false,
      message: `未在 PATH 或指定路径找到 "${agent.command}"`,
    };
  }

  try {
    const isBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolved);
    const { stdout, stderr } = await execFileAsync(resolved, versionArgs, {
      timeout: 6000,
      windowsHide: true,
      shell: isBatch,
    });
    const version = (stdout || stderr).trim().split(/\r?\n/)[0]?.slice(0, 80);
    return {
      ok: true,
      resolvedPath: resolved,
      version: version || 'detected',
      message: version ? `CLI 连通正常 (${version})` : 'CLI 连通正常',
    };
  } catch (err) {
    const e = err as { message?: string };
    return {
      ok: false,
      resolvedPath: resolved,
      message: `已找到二进制 (${resolved})，但执行版本检测失败: ${e.message ?? 'unknown error'}`,
    };
  }
}
