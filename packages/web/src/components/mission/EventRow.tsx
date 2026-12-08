import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Compass,
  FileCode2,
  RotateCcw,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { AgentConfig, AgentEvent, RolePreset, StepExecution } from '@agent-relay/shared';
import { formatTime, getAgentVisual } from '../../utils/agentStyle';
import { StepRoleBadge } from './MissionWidgets';
import { PROTOCOL_TAG_REGEX } from './missionUtils';

export const EventRow: React.FC<{
  event: AgentEvent;
  agents: AgentConfig[];
  roles: RolePreset[];
  step?: StepExecution;
}> = ({ event, agents, roles, step }) => {
  const visual = getAgentVisual(event.agentId, agents);

  if (event.type === 'activity') {
    const phase = event.meta?.phase;
    const isIntent = phase === 'intent';
    const isDone = phase === 'done';

    return (
      <div
        className={`rounded-[var(--radius-md)] border px-3.5 py-2.5 text-xs ${
          isDone
            ? 'border-[var(--status-success)]/40 bg-[var(--status-success-soft)]/35'
            : isIntent
              ? 'border-[var(--status-info)]/40 bg-[var(--status-info-soft)]/35'
              : 'border-[var(--border-default)] bg-[var(--bg-elevated)]/70'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {isDone ? (
              <span className="inline-flex items-center gap-1 rounded bg-[var(--status-success-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--status-success)]">
                <CheckCircle2 className="h-3 w-3" />
                实际干了什么
              </span>
            ) : isIntent ? (
              <span className="inline-flex items-center gap-1 rounded bg-[var(--status-info-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--status-info)]">
                <Compass className="h-3 w-3" />
                打算做什么
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded bg-[var(--bg-active)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
                <ClipboardList className="h-3 w-3" />
                行动简报
              </span>
            )}
            <span className="font-semibold" style={{ color: visual.color }}>
              {visual.label}
            </span>
            <StepRoleBadge step={step} roles={roles} meta={event.meta} />
            {step && (
              <span className="text-[11px] text-[var(--text-muted)]">· {step.name}</span>
            )}
          </div>
          <span className="font-mono text-[10px] text-[var(--text-muted)]">
            {formatTime(event.timestamp)}
          </span>
        </div>

        <div className="mt-1.5 whitespace-pre-wrap leading-relaxed text-[var(--text-primary)]">
          {event.content}
        </div>
      </div>
    );
  }

  if (event.type === 'tool_call') {
    const toolName =
      typeof event.meta?.tool === 'string' ? event.meta.tool : '工具调用';
    return (
      <div className="flex items-start gap-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 px-3 py-2 text-xs">
        <Wrench className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-info)]" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium" style={{ color: visual.color }}>
                {visual.label}
              </span>
              <StepRoleBadge step={step} roles={roles} meta={event.meta} />
              <span className="rounded bg-[var(--status-info-soft)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--status-info)]">
                {toolName}
              </span>
            </div>
            <span className="font-mono text-[10px] text-[var(--text-muted)]">
              {formatTime(event.timestamp)}
            </span>
          </div>
          <div className="mt-1 break-all font-mono text-[11px] text-[var(--text-secondary)]">
            {event.content}
          </div>
        </div>
      </div>
    );
  }

  if (event.type === 'file_changed') {
    return (
      <div className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--status-success)]/30 bg-[var(--status-success-soft)] px-3 py-1.5 text-xs">
        <span className="flex items-center gap-2">
          <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
          <span className="font-medium" style={{ color: visual.color }}>
            {visual.label}
          </span>
          <span className="text-[var(--text-secondary)]">变更文件：</span>
          <code className="font-mono text-[11px] text-[var(--text-primary)]">
            {event.content}
          </code>
        </span>
        <span className="font-mono text-[10px] text-[var(--text-muted)]">
          {formatTime(event.timestamp)}
        </span>
      </div>
    );
  }

  if (event.type === 'need_human') {
    return (
      <div className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-[var(--status-warning)]/50 bg-[var(--status-warning-soft)] px-3.5 py-2.5 text-xs">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-warning)]" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-[var(--status-warning)]">
                {visual.label} 请求人工介入
              </span>
              <StepRoleBadge step={step} roles={roles} meta={event.meta} />
            </div>
            <span className="font-mono text-[10px] text-[var(--text-muted)]">
              {formatTime(event.timestamp)}
            </span>
          </div>
          <div className="mt-1 whitespace-pre-wrap text-[var(--text-primary)]">
            {event.content}
          </div>
        </div>
      </div>
    );
  }

  if (event.type === 'error') {
    return (
      <div className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-[var(--status-danger)]/50 bg-[var(--status-danger-soft)] px-3.5 py-2.5 text-xs">
        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-danger)]" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[var(--status-danger)]">
              {visual.label} 执行异常
            </span>
            <span className="font-mono text-[10px] text-[var(--text-muted)]">
              {formatTime(event.timestamp)}
            </span>
          </div>
          <pre className="mt-1 whitespace-pre-wrap font-mono text-[11px] text-[var(--text-primary)]">
            {event.content}
          </pre>
        </div>
      </div>
    );
  }

  if (event.type === 'reconnect') {
    return (
      <div className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)]/50 px-3 py-1.5 text-[11px] text-[var(--status-warning)]">
        <span className="flex min-w-0 items-center gap-2">
          <RotateCcw className="h-3.5 w-3.5 shrink-0" />
          <span className="font-semibold">底层重连</span>
          {event.turnId && (
            <span className="rounded bg-[var(--bg-canvas)]/70 px-1 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
              {event.turnId}
            </span>
          )}
          <span className="truncate text-[var(--text-primary)]">{event.content}</span>
        </span>
        <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
          {formatTime(event.timestamp)}
        </span>
      </div>
    );
  }

  if (event.type === 'status' || event.type === 'done') {
    return (
      <div className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px] text-[var(--text-secondary)]">
        <span className="flex items-center gap-2">
          <Terminal className="h-3.5 w-3.5 text-[var(--text-muted)]" />
          <span className="font-medium" style={{ color: visual.color }}>
            {visual.label}
          </span>
          <StepRoleBadge step={step} roles={roles} meta={event.meta} />
          <span>{event.content}</span>
        </span>
        <span className="font-mono text-[10px] text-[var(--text-muted)]">
          {formatTime(event.timestamp)}
        </span>
      </div>
    );
  }

  // 默认 message 气泡
  return (
    <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-card)]">
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="flex h-5 w-5 items-center justify-center rounded-md text-[10px] font-bold text-white"
            style={{ backgroundColor: visual.color }}
          >
            {visual.short}
          </span>
          <span className="text-xs font-semibold text-[var(--text-primary)]">
            {visual.label}
          </span>
          <StepRoleBadge step={step} roles={roles} meta={event.meta} />
        </div>
        <span className="font-mono text-[10px] text-[var(--text-muted)]">
          {formatTime(event.timestamp)}
        </span>
      </div>

      <div className="mt-2.5 whitespace-pre-wrap text-[13px] leading-relaxed text-[var(--text-primary)]">
        {renderHighlightedMessage(event.content)}
      </div>
    </div>
  );
};

function renderHighlightedMessage(text: string): React.ReactNode {
  const parts = text.split(PROTOCOL_TAG_REGEX);
  return parts.map((part, i) => {
    if (
      part === '[DONE]' ||
      part === '[LGTM]' ||
      part === '[CHANGES_REQUESTED]' ||
      part.startsWith('[HANDOFF ') ||
      part.startsWith('[NEED_HUMAN:') ||
      part.startsWith('[PUBLIC_NOTE:') ||
      part.startsWith('[INTENT:') ||
      part.startsWith('[DID:')
    ) {
      const isWarn =
        part === '[CHANGES_REQUESTED]' || part.startsWith('[NEED_HUMAN:');
      const isIntent = part.startsWith('[INTENT:');
      const isDid = part.startsWith('[DID:');
      return (
        <span
          key={i}
          className={`mx-0.5 inline-block rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold ${
            isWarn
              ? 'bg-[var(--status-warning-soft)] text-[var(--status-warning)]'
              : isIntent
                ? 'bg-[var(--status-info-soft)] text-[var(--status-info)]'
                : isDid
                  ? 'bg-[var(--status-success-soft)] text-[var(--status-success)]'
                  : 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
          }`}
        >
          {part}
        </span>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}
