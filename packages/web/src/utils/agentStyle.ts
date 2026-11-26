import type { AgentConfig, AgentId, RunStatus, StepStatus } from '@agent-relay/shared';

export interface AgentVisual {
  color: string;
  softBg: string;
  label: string;
  short: string;
}

const BUILTIN_VISUALS: Record<string, AgentVisual> = {
  antigravity: {
    color: 'var(--agent-antigravity)',
    softBg: 'var(--agent-antigravity-soft)',
    label: 'Antigravity',
    short: 'AG',
  },
  claude: {
    color: 'var(--agent-claude)',
    softBg: 'var(--agent-claude-soft)',
    label: 'Claude Code',
    short: 'CC',
  },
  codex: {
    color: 'var(--agent-codex)',
    softBg: 'var(--agent-codex-soft)',
    label: 'Codex',
    short: 'CX',
  },
  deepseek: {
    color: 'var(--agent-deepseek)',
    softBg: 'var(--agent-deepseek-soft)',
    label: 'DeepSeek',
    short: 'DS',
  },
  human: {
    color: '#eab308',
    softBg: 'rgba(234, 179, 8, 0.16)',
    label: '人类指挥官',
    short: 'HU',
  },
  system: {
    color: 'var(--status-neutral)',
    softBg: 'var(--status-neutral-soft)',
    label: '系统内核',
    short: 'SYS',
  },
};

export function getAgentVisual(
  agentId: AgentId | 'human' | 'system',
  agents?: AgentConfig[],
): AgentVisual {
  const matched = agents?.find((a) => a.id === agentId);
  const builtin = BUILTIN_VISUALS[agentId];
  if (matched) {
    const color = matched.color || builtin?.color || 'var(--agent-custom)';
    return {
      color,
      softBg: builtin?.softBg ?? `${color}26`,
      label: matched.name || builtin?.label || agentId,
      short: matched.badge || builtin?.short || agentId.slice(0, 2).toUpperCase(),
    };
  }
  if (builtin) return builtin;
  return {
    color: 'var(--agent-custom)',
    softBg: 'var(--agent-custom-soft)',
    label: String(agentId),
    short: String(agentId).slice(0, 2).toUpperCase(),
  };
}

export const RUN_STATUS_META: Record<
  RunStatus,
  { label: string; color: string; softBg: string }
> = {
  queued: {
    label: '排队中',
    color: 'var(--status-neutral)',
    softBg: 'var(--status-neutral-soft)',
  },
  running: {
    label: '执行中',
    color: 'var(--status-info)',
    softBg: 'var(--status-info-soft)',
  },
  waiting_human: {
    label: '等待人工介入',
    color: 'var(--status-warning)',
    softBg: 'var(--status-warning-soft)',
  },
  waiting_worker: {
    label: '等待桌面接棒',
    color: 'var(--status-info)',
    softBg: 'var(--status-info-soft)',
  },
  paused: {
    label: '已暂停',
    color: 'var(--status-warning)',
    softBg: 'var(--status-warning-soft)',
  },
  pausing: {
    label: '正在暂停',
    color: 'var(--status-warning)',
    softBg: 'var(--status-warning-soft)',
  },
  cancelling: {
    label: '正在停止',
    color: 'var(--status-danger)',
    softBg: 'var(--status-danger-soft)',
  },
  completed: {
    label: '已完成',
    color: 'var(--status-success)',
    softBg: 'var(--status-success-soft)',
  },
  failed: {
    label: '执行失败',
    color: 'var(--status-danger)',
    softBg: 'var(--status-danger-soft)',
  },
  cancelled: {
    label: '已急停取消',
    color: 'var(--status-neutral)',
    softBg: 'var(--status-neutral-soft)',
  },
};

export const STEP_STATUS_META: Record<
  StepStatus,
  { label: string; color: string; softBg: string }
> = {
  pending: {
    label: '等待中',
    color: 'var(--text-muted)',
    softBg: 'var(--status-neutral-soft)',
  },
  running: {
    label: '运行中',
    color: 'var(--status-info)',
    softBg: 'var(--status-info-soft)',
  },
  waiting_human: {
    label: '待审批',
    color: 'var(--status-warning)',
    softBg: 'var(--status-warning-soft)',
  },
  completed: {
    label: '已完成',
    color: 'var(--status-success)',
    softBg: 'var(--status-success-soft)',
  },
  rejected: {
    label: '已打回',
    color: 'var(--status-warning)',
    softBg: 'var(--status-warning-soft)',
  },
  failed: {
    label: '失败',
    color: 'var(--status-danger)',
    softBg: 'var(--status-danger-soft)',
  },
  skipped: {
    label: '已跳过',
    color: 'var(--text-muted)',
    softBg: 'var(--status-neutral-soft)',
  },
};

export function formatTime(iso?: string): string {
  if (!iso) return '--:--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('zh-CN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatDateTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function extractChannelLabel(channelId: string, agents?: AgentConfig[]): string {
  const parts = channelId.split('__');
  if (parts.length === 2) {
    const left = getAgentVisual(parts[0], agents).label;
    const right = getAgentVisual(parts[1], agents).label;
    return `${left} ⇄ ${right}`;
  }
  return channelId;
}
