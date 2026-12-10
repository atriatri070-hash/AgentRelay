import { normalizeTokenUsage, type AgentConfig, type TokenUsage } from '@agent-relay/shared';
import {
  type AdapterRunContext,
  type AdapterRunResult,
  type AgentAdapter,
  type CliParsedLine,
  isReconnectLogLine,
  parseSafeCliJsonOrTextLine,
  probeCliVersion,
  spawnCliProcess,
} from './base.js';

interface CodexRawUsage {
  input_tokens?: unknown;
  cached_input_tokens?: unknown;
  output_tokens?: unknown;
  input_tokens_details?: { cached_tokens?: unknown };
}

export function extractCodexTurnUsage(raw: CodexRawUsage | undefined): TokenUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const cached =
    raw.cached_input_tokens !== undefined
      ? raw.cached_input_tokens
      : raw.input_tokens_details?.cached_tokens;
  return normalizeTokenUsage({
    inputTokens: raw.input_tokens,
    cachedInputTokens: cached,
    outputTokens: raw.output_tokens,
    // In Codex CLI / OpenAI Responses API, cached_input_tokens is a subset of input_tokens.
    cachedInputSeparate: false,
    source: 'codex:turn.completed',
  });
}

export function parseCodexCliLine(line: string, structuredOnly = false): CliParsedLine | null {
  if (!line.startsWith('{')) {
    if (isReconnectLogLine(line)) {
      return { type: 'reconnect', text: line, isFinalChunk: false, isReconnect: true };
    }
    return parseSafeCliJsonOrTextLine(line, structuredOnly);
  }
  try {
    const obj = JSON.parse(line) as {
      type?: string;
      thread_id?: string;
      turn_id?: string;
      response_id?: string;
      model?: string;
      usage?: CodexRawUsage;
      item?: { type?: string; text?: string; command?: string; changes?: Array<{ path?: string }> };
      message?: string;
      error?: { message?: string };
    };
    const eventType = obj.type ?? '';
    if (eventType === 'thread.started' && obj.thread_id) {
      return {
        type: 'status',
        text: `Codex 会话已建立 (${obj.thread_id.slice(0, 12)}…)`,
        isFinalChunk: false,
        actualModel: typeof obj.model === 'string' ? obj.model : undefined,
      };
    }
    if (eventType === 'turn.started') {
      return null;
    }
    if (eventType === 'turn.completed') {
      const usage = extractCodexTurnUsage(obj.usage);
      const usageKey =
        typeof obj.turn_id === 'string' && obj.turn_id.trim()
          ? `codex:turn:${obj.turn_id.trim()}`
          : typeof obj.response_id === 'string' && obj.response_id.trim()
            ? `codex:resp:${obj.response_id.trim()}`
            : 'codex:turn.completed';
      const usageSummary = usage
        ? `输入 ${usage.inputTokens}${usage.cachedInputTokens !== undefined ? `（含缓存 ${usage.cachedInputTokens}）` : ''} · 输出 ${usage.outputTokens} · 合计 ${usage.totalTokens}`
        : '无用量上报';
      return {
        type: 'status',
        text: `Codex 回合完成（${usageSummary}）`,
        isFinalChunk: false,
        usage,
        usageEventKey: usageKey,
        isTerminalReceipt: true,
        actualModel: typeof obj.model === 'string' ? obj.model : undefined,
      };
    }
    if (obj.item && typeof obj.item === 'object') {
      const itemType = (obj.item.type ?? '').toLowerCase();
      // Strictly drop upstream reasoning/CoT items
      if (itemType === 'reasoning' || itemType === 'thinking' || itemType === 'thought') {
        return null;
      }
      if (itemType === 'agent_message' && typeof obj.item.text === 'string' && obj.item.text.trim()) {
        return { type: 'message', text: obj.item.text, isFinalChunk: true };
      }
      if (itemType === 'command_execution' && obj.item.command) {
        return { type: 'tool_call', text: `执行命令: ${obj.item.command.slice(0, 120)}`, isFinalChunk: false };
      }
      if (itemType === 'file_change' && Array.isArray(obj.item.changes)) {
        const paths = obj.item.changes.map((c) => c.path).filter(Boolean).join(', ');
        return paths ? { type: 'file_changed', text: `修改文件: ${paths}`, isFinalChunk: false } : null;
      }
      return null;
    }
    if (eventType === 'error' || eventType === 'turn.failed') {
      const errText = obj.message || obj.error?.message || 'Codex 返回错误事件';
      if (isReconnectLogLine(errText)) {
        return { type: 'reconnect', text: errText, isFinalChunk: false, isReconnect: true };
      }
      return { type: 'error', text: errText, isFinalChunk: false };
    }
    return parseSafeCliJsonOrTextLine(line, structuredOnly);
  } catch {
    return parseSafeCliJsonOrTextLine(line, structuredOnly);
  }
}

export class CodexCliAdapter implements AgentAdapter {
  public readonly driver = 'codex-cli' as const;

  public async execute(ctx: AdapterRunContext): Promise<AdapterRunResult> {
    return spawnCliProcess({
      ctx,
      parseStdoutLine: (line) => parseCodexCliLine(line, Boolean(ctx.discussionMode)),
    });
  }

  public testConnectivity(agent: AgentConfig) {
    return probeCliVersion(agent, ['--version']);
  }
}
