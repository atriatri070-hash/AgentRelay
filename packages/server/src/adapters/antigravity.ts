import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { normalizeTokenUsage, type AgentConfig } from '@agent-relay/shared';
import {
  type AdapterRunContext,
  type AdapterRunResult,
  type AgentAdapter,
  type CliParsedLine,
  parseSafeCliJsonOrTextLine,
  probeCliVersion,
  spawnCliProcess,
} from './base.js';

const execFileAsync = promisify(execFile);
const WINDOWS_PROXY_QUERY = `
$proxy = [System.Net.WebRequest]::GetSystemWebProxy()
foreach ($target in @('https://oauth2.googleapis.com/', 'https://daily-cloudcode-pa.googleapis.com/')) {
  $uri = [uri]$target
  if ($proxy.IsBypassed($uri)) { return }
  $resolved = $proxy.GetProxy($uri)
  if (-not $resolved.IsLoopback -or $resolved.Scheme -ne 'http') { return }
  $resolved.GetLeftPart([System.UriPartial]::Authority)
}
`;

export async function getAntigravityCliEnv(): Promise<NodeJS.ProcessEnv> {
  const env = { ...process.env };
  if (process.platform !== 'win32' || !env.SystemRoot || env.HTTPS_PROXY?.trim() || env.https_proxy?.trim()) return env;

  try {
    // agy reads HTTPS_PROXY. Mirror Windows' local HTTP proxy only when both Google services use it.
    const powershell = path.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const { stdout } = await execFileAsync(powershell, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', WINDOWS_PROXY_QUERY,
    ], { timeout: 2500, windowsHide: true });
    const [authProxy, modelsProxy] = stdout.trim().split(/\r?\n/);
    if (authProxy && authProxy === modelsProxy) env.HTTPS_PROXY = authProxy;
  } catch {
    // Existing environment remains usable when system proxy discovery is unavailable.
  }
  return env;
}

const FILE_EDIT_TOOLS = new Set([
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'sed_file',
  'notebook_edit',
  'write_file',
  'edit_file',
]);

const THINKING_STEP_TYPES = new Set([
  'thinking',
  'reasoning',
  'thought',
  'redacted_thinking',
]);

function extractTargetPath(params: Record<string, unknown> | undefined): string | undefined {
  if (!params) return undefined;
  for (const key of ['TargetFile', 'AbsolutePath', 'Path', 'path', 'file_path', 'FilePath']) {
    const val = params[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return undefined;
}

function parseResultPayload(payload: Record<string, unknown>): CliParsedLine | null {
  const status = typeof payload.status === 'string' ? payload.status.toUpperCase() : '';
  const errorText = typeof payload.error === 'string' ? payload.error.trim() : '';
  const responseText = typeof payload.response === 'string' ? payload.response.trimEnd() : '';
  const convId = typeof payload.conversation_id === 'string' ? payload.conversation_id.trim() : '';
  const numTurns = typeof payload.num_turns === 'number' ? payload.num_turns : undefined;
  const rawUsage = (payload.usage && typeof payload.usage === 'object'
    ? payload.usage
    : undefined) as Record<string, unknown> | undefined;
  const usage = rawUsage
    ? normalizeTokenUsage({
        inputTokens: rawUsage.input_tokens,
        cachedInputTokens: rawUsage.cache_read_tokens,
        outputTokens: rawUsage.output_tokens,
        // agy CLI reports total_tokens = input_tokens + output_tokens (cache_read_tokens is a subset of input_tokens)
        cachedInputSeparate: false,
        source: 'antigravity:result',
      })
    : undefined;
  const usageEventKey = `agy:result:${convId || 'single'}:${numTurns ?? 1}`;

  if (status && status !== 'SUCCESS') {
    return {
      type: 'error',
      text: errorText || `Antigravity CLI 执行异常 (${status})`,
      isFinalChunk: false,
      usage,
      usageEventKey,
      isTerminalReceipt: true,
    };
  }
  if (responseText.trim()) {
    return {
      type: 'message',
      text: responseText,
      isFinalChunk: true,
      usage,
      usageEventKey,
      isTerminalReceipt: true,
    };
  }
  if (errorText) {
    return {
      type: 'error',
      text: errorText,
      isFinalChunk: false,
      usage,
      usageEventKey,
      isTerminalReceipt: true,
    };
  }
  return null;
}

/**
 * Parse Antigravity CLI (`agy`) stdout lines across `--output-format stream-json`,
 * `--output-format json`, and plain text modes. Strictly drops any upstream
 * thinking/reasoning/thought events and avoids duplicating incremental `text_delta`
 * chunks against the terminal `result.response` payload.
 */
export function parseAntigravityCliLine(line: string, structuredOnly = false): CliParsedLine | null {
  if (!line.startsWith('{')) {
    return parseSafeCliJsonOrTextLine(line, structuredOnly);
  }
  try {
    const obj = JSON.parse(line) as Record<string, unknown>;
    const eventName = typeof obj.event === 'string' ? obj.event.toLowerCase() : '';

    if (eventName === 'init') {
      const initObj = (obj.init && typeof obj.init === 'object' ? obj.init : {}) as Record<string, unknown>;
      const convId = typeof obj.conversation_id === 'string' ? obj.conversation_id.trim() : '';
      const model = typeof initObj.model === 'string' && initObj.model.trim() ? initObj.model.trim() : undefined;
      return {
        type: 'status',
        text: convId
          ? `Antigravity 会话已建立 (${convId.slice(0, 12)}…)`
          : 'Antigravity 会话已建立',
        isFinalChunk: false,
        actualModel: model,
      };
    }

    if (eventName === 'step_update') {
      const su = (obj.step_update && typeof obj.step_update === 'object'
        ? obj.step_update
        : {}) as Record<string, unknown>;
      const stepType = typeof su.step_type === 'string' ? su.step_type.toLowerCase() : '';

      // Strictly discard upstream reasoning / thinking / thought steps
      if (THINKING_STEP_TYPES.has(stepType)) {
        return null;
      }

      // Skip incremental text_delta fragments and non-action steps; final response arrives in `result`
      if (stepType === 'agent_response' || stepType === 'user_input' || stepType === 'checkpoint') {
        return null;
      }

      if (stepType === 'tool') {
        const state = typeof su.state === 'string' ? su.state.toUpperCase() : '';
        if (state && state !== 'DONE') {
          return null;
        }
        const toolName = typeof su.tool_name === 'string' ? su.tool_name.trim() : '';
        const toolInfo = (su.tool_info && typeof su.tool_info === 'object'
          ? su.tool_info
          : undefined) as Record<string, unknown> | undefined;
        const params = (toolInfo?.parameters && typeof toolInfo.parameters === 'object'
          ? toolInfo.parameters
          : undefined) as Record<string, unknown> | undefined;

        if (toolName && FILE_EDIT_TOOLS.has(toolName.toLowerCase())) {
          const targetPath = extractTargetPath(params);
          return {
            type: 'file_changed',
            text: targetPath ? `修改文件: ${targetPath}` : `修改文件 (${toolName})`,
            isFinalChunk: false,
          };
        }
        if (toolName === 'run_command') {
          const cmd =
            typeof params?.CommandLine === 'string'
              ? params.CommandLine
              : typeof params?.command === 'string'
                ? params.command
                : '';
          return {
            type: 'tool_call',
            text: cmd ? `执行命令: ${cmd.slice(0, 120)}` : '执行命令',
            isFinalChunk: false,
          };
        }
        if (toolName) {
          return {
            type: 'tool_call',
            text: `调用工具: ${toolName}`,
            isFinalChunk: false,
          };
        }
      }
      return null;
    }

    if (eventName === 'result') {
      const resObj = (obj.result && typeof obj.result === 'object'
        ? obj.result
        : obj) as Record<string, unknown>;
      return parseResultPayload(resObj);
    }

    // Single-object `--output-format json` envelope (no outer `event` key)
    if (!eventName && ('response' in obj || 'status' in obj) && ('conversation_id' in obj || 'num_turns' in obj || 'status' in obj)) {
      return parseResultPayload(obj);
    }

    return parseSafeCliJsonOrTextLine(line, structuredOnly);
  } catch {
    return parseSafeCliJsonOrTextLine(line, structuredOnly);
  }
}

export class AntigravityCliAdapter implements AgentAdapter {
  public readonly driver = 'antigravity-cli' as const;

  public async execute(ctx: AdapterRunContext): Promise<AdapterRunResult> {
    return spawnCliProcess({
      ctx,
      env: await getAntigravityCliEnv(),
      parseStdoutLine: (line) => parseAntigravityCliLine(line, Boolean(ctx.discussionMode)),
    });
  }

  public testConnectivity(agent: AgentConfig) {
    return probeCliVersion(agent, ['--version']);
  }
}
