import { normalizeTokenUsage, type AgentConfig } from '@agent-relay/shared';
import {
  type AdapterRunContext,
  type AdapterRunResult,
  type AgentAdapter,
  parseSafeCliJsonOrTextLine,
  probeCliVersion,
  spawnCliProcess,
} from './base.js';

export class ClaudeCliAdapter implements AgentAdapter {
  public readonly driver = 'claude-cli' as const;

  public async execute(ctx: AdapterRunContext): Promise<AdapterRunResult> {
    return spawnCliProcess({
      ctx,
      parseStdoutLine: (line) => {
        if (!line.startsWith('{')) {
          return parseSafeCliJsonOrTextLine(line, Boolean(ctx.discussionMode));
        }
        try {
          const obj = JSON.parse(line) as {
            type?: string;
            subtype?: string;
            session_id?: string;
            result?: string;
            usage?: {
              input_tokens?: unknown;
              output_tokens?: unknown;
              cache_read_input_tokens?: unknown;
              cache_creation_input_tokens?: unknown;
            };
            message?: { content?: Array<{ type?: string; text?: string; name?: string }> };
            content_block?: { type?: string; text?: string; name?: string };
          };
          const rawType = typeof obj.type === 'string' ? obj.type.toLowerCase() : '';
          // Strictly discard upstream thinking / reasoning / thought blocks
          if (
            rawType === 'thinking' ||
            rawType === 'reasoning' ||
            rawType === 'thought' ||
            rawType === 'redacted_thinking'
          ) {
            return null;
          }
          if (obj.type === 'result' && typeof obj.result === 'string') {
            const usage = obj.usage
              ? normalizeTokenUsage({
                  inputTokens: obj.usage.input_tokens,
                  cachedInputTokens: obj.usage.cache_read_input_tokens,
                  cacheCreationInputTokens: obj.usage.cache_creation_input_tokens,
                  outputTokens: obj.usage.output_tokens,
                  // Anthropic reports cache_read_input_tokens separately from non-cached input_tokens
                  cachedInputSeparate: true,
                  source: 'claude:result',
                })
              : undefined;
            return {
              type: 'message',
              text: obj.result,
              isFinalChunk: true,
              usage,
              usageEventKey: `claude:result:${obj.session_id || 'single'}`,
              isTerminalReceipt: true,
            };
          }
          if (obj.type === 'assistant' && Array.isArray(obj.message?.content)) {
            const texts = obj.message.content
              .filter((c) => c.type === 'text' && typeof c.text === 'string')
              .map((c) => c.text as string);
            if (texts.length > 0) {
              return { type: 'message', text: texts.join('\n'), isFinalChunk: true };
            }
            const tools = obj.message.content
              .filter((c) => c.type === 'tool_use' && c.name)
              .map((c) => `调用工具: ${c.name}`);
            if (tools.length > 0) {
              return { type: 'tool_call', text: tools.join(', '), isFinalChunk: false };
            }
            return null;
          }
          return parseSafeCliJsonOrTextLine(line, Boolean(ctx.discussionMode));
        } catch {
          return ctx.discussionMode ? null : { type: 'message', text: line, isFinalChunk: true };
        }
      },
    });
  }

  public testConnectivity(agent: AgentConfig) {
    return probeCliVersion(agent, ['--version']);
  }
}
