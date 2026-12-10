import type { AgentConfig } from '@agent-relay/shared';
import {
  type AdapterRunContext,
  type AdapterRunResult,
  type AgentAdapter,
  type CliParsedLine,
  parseSafeCliJsonOrTextLine,
  probeCliVersion,
  spawnCliProcess,
} from './base.js';

function parseHeadlessEvent(line: string): CliParsedLine | null {
  let event: { type?: string; text?: string; tool?: string; message?: string; reason?: { kind?: string } | null } | null;
  try {
    event = JSON.parse(line);
  } catch {
    return null;
  }

  switch (event?.type) {
    case 'session':
      return { type: 'status', text: 'DeepSeek Harness 会话已建立' };
    case 'tool_call':
      return typeof event.tool === 'string' ? { type: 'tool_call', text: `调用工具: ${event.tool}` } : null;
    case 'error':
      return { type: 'error', text: typeof event.message === 'string' ? event.message : 'DeepSeek Harness 执行失败' };
    case 'final':
      if (event.reason !== undefined && event.reason?.kind !== 'completed') {
        return { type: 'error', text: `DeepSeek Harness 执行未完成 (${event.reason?.kind ?? 'unknown'})`, isTerminalReceipt: true };
      }
      return typeof event.text === 'string' && event.text.trim()
        ? { type: 'message', text: event.text, isTerminalReceipt: true }
        : { type: 'status', text: 'DeepSeek Harness 已结束，未返回文本', isTerminalReceipt: true };
    default:
      // Incremental text is repeated in the final event. Thinking and tool payloads stay out of handoffs.
      return null;
  }
}

export class DeepSeekCliAdapter implements AgentAdapter {
  public readonly driver = 'deepseek-cli' as const;

  public async execute(ctx: AdapterRunContext): Promise<AdapterRunResult> {
    const separator = ctx.agent.argsTemplate.indexOf('--');
    const args = separator < 0 ? ctx.agent.argsTemplate : ctx.agent.argsTemplate.slice(0, separator);
    if (!args.includes('--json')) {
      return spawnCliProcess({ ctx, parseStdoutLine: parseSafeCliJsonOrTextLine });
    }

    let terminalError: string | undefined;
    const result = await spawnCliProcess({
      ctx,
      parseStdoutLine: (line) => {
        const parsed = parseHeadlessEvent(line);
        if (parsed?.type === 'error') terminalError = parsed.text;
        return parsed;
      },
      requireTerminalReceipt: true,
    });
    return terminalError && !result.error ? { ...result, error: terminalError } : result;
  }

  public testConnectivity(agent: AgentConfig) {
    return probeCliVersion(agent, ['--version']);
  }
}
