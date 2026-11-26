import type { AgentConfig } from '@agent-relay/shared';
import {
  type AdapterRunContext,
  type AdapterRunResult,
  type AgentAdapter,
  parseSafeCliJsonOrTextLine,
  probeCliVersion,
  spawnCliProcess,
} from './base.js';

export class CodexCliAdapter implements AgentAdapter {
  public readonly driver = 'codex-cli' as const;

  public async execute(ctx: AdapterRunContext): Promise<AdapterRunResult> {
    return spawnCliProcess({
      ctx,
      parseStdoutLine: (line) => {
        if (!line.startsWith('{')) {
          return parseSafeCliJsonOrTextLine(line);
        }
        try {
          const obj = JSON.parse(line) as {
            type?: string;
            thread_id?: string;
            item?: { type?: string; text?: string; command?: string; changes?: Array<{ path?: string }> };
            message?: string;
          };
          const eventType = obj.type ?? '';
          if (eventType === 'thread.started' && obj.thread_id) {
            return { type: 'status', text: `Codex 会话已建立 (${obj.thread_id.slice(0, 12)}…)`, isFinalChunk: false };
          }
          if (eventType === 'turn.started' || eventType === 'turn.completed') {
            return null;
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
          if (eventType === 'error' && obj.message) {
            return { type: 'error', text: obj.message, isFinalChunk: false };
          }
          return parseSafeCliJsonOrTextLine(line);
        } catch {
          return parseSafeCliJsonOrTextLine(line);
        }
      },
    });
  }

  public testConnectivity(agent: AgentConfig) {
    return probeCliVersion(agent, ['--version']);
  }
}
