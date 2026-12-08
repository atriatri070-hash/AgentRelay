import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Clock,
  GitBranch,
  History,
  Loader2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Square,
  XCircle,
} from 'lucide-react';
import type { AgentConfig, RolePreset, RunRecord, StepExecution } from '@agent-relay/shared';
import {
  formatDateTime,
  getAgentVisual,
  RUN_STATUS_META,
  STEP_STATUS_META,
} from '../utils/agentStyle';
import { CustomSelect } from './ui/Select';
import { RoleIcon } from './ui/RoleIcon';

interface PipelineHeaderProps {
  runs: RunRecord[];
  activeRun: RunRecord | null;
  agents: AgentConfig[];
  roles: RolePreset[];
  onSelectRun: (runId: string) => void;
  onNewTaskClick: () => void;
  onPauseRun: (runId: string) => Promise<unknown>;
  onResumeRun: (runId: string) => Promise<unknown>;
  onCancelRun: (runId: string) => Promise<unknown>;
}

const STEP_KIND_LABEL: Record<string, string> = {
  handoff: '接力',
  review: '审查',
  negotiate: '对线',
};

export const PipelineHeader: React.FC<PipelineHeaderProps> = ({
  runs,
  activeRun,
  agents,
  roles,
  onSelectRun,
  onNewTaskClick,
  onPauseRun,
  onResumeRun,
  onCancelRun,
}) => {
  const runStatusMeta = activeRun ? RUN_STATUS_META[activeRun.status] : null;
  const canPause = activeRun?.status === 'running' || activeRun?.status === 'waiting_worker';
  const canResume = activeRun?.status === 'paused';
  const canCancel =
    activeRun?.status === 'running' ||
    activeRun?.status === 'waiting_worker' ||
    activeRun?.status === 'pausing' ||
    activeRun?.status === 'paused' ||
    activeRun?.status === 'waiting_human';

  return (
    <header className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-6 py-3">
      {/* 顶部控制栏：历史任务切换 + 状态 + 暂停/继续/急停 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
          <History className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />

          <div className="min-w-0 flex-1 max-w-72">
            <CustomSelect
              ariaLabel="切换历史任务"
              value={activeRun?.id ?? ''}
              onChange={(val) => val && onSelectRun(val)}
              placeholder={runs.length === 0 ? '暂无运行记录' : `历史任务（共 ${runs.length} 条）`}
              disabled={runs.length === 0}
              menuMinWidth={320}
              className="bg-[var(--bg-surface)] shadow-[var(--shadow-card)]"
              options={runs.map((r) => ({
                value: r.id,
                label: `[${RUN_STATUS_META[r.status].label}] ${r.pipelineName} — ${r.prompt.slice(0, 32)}`,
                sublabel: formatDateTime(r.updatedAt),
              }))}
            />
          </div>

          {activeRun && runStatusMeta && (
            <span
              className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
              style={{
                backgroundColor: runStatusMeta.softBg,
                color: runStatusMeta.color,
              }}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  activeRun.status === 'running' ? 'animate-ping' : ''
                }`}
                style={{ backgroundColor: runStatusMeta.color }}
              />
              {runStatusMeta.label}
            </span>
          )}

          {activeRun && (
            <span className="hidden items-center gap-2 text-[11px] text-[var(--text-muted)] @3xl:inline-flex">
              {activeRun.mode === 'dynamic' && (
                <span className="font-mono">
                  动态 {activeRun.hopsUsed}/{activeRun.maxHops} 跳
                </span>
              )}
              {activeRun.simulationMode && (
                <span className="rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]">
                  演练
                </span>
              )}
              {activeRun.autoApprove && (
                <span className="rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]">
                  自动交棒
                </span>
              )}
              <span className="font-mono">{formatDateTime(activeRun.updatedAt)}</span>
            </span>
          )}
        </div>

        {/* 右侧操作按钮 */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onNewTaskClick}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] shadow-[var(--shadow-card)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
          >
            <Plus className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
            新任务
          </button>

          {activeRun && canPause && (
            <button
              type="button"
              onClick={() => void onPauseRun(activeRun.id)}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-2.5 py-1.5 text-xs font-medium text-[var(--status-warning)] transition hover:brightness-105"
            >
              <Pause className="h-3.5 w-3.5" />
              暂停
            </button>
          )}

          {activeRun && canResume && (
            <button
              type="button"
              onClick={() => void onResumeRun(activeRun.id)}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--status-success)]/35 bg-[var(--status-success-soft)] px-2.5 py-1.5 text-xs font-medium text-[var(--status-success)] transition hover:brightness-105"
            >
              <Play className="h-3.5 w-3.5" />
              继续
            </button>
          )}

          {activeRun && canCancel && (
            <button
              type="button"
              onClick={() => void onCancelRun(activeRun.id)}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-2.5 py-1.5 text-xs font-medium text-[var(--status-danger)] transition hover:brightness-105"
            >
              <Square className="h-3 w-3 fill-current" />
              急停
            </button>
          )}
        </div>
      </div>

      {/* 步骤节点可视化进度条 */}
      {activeRun && activeRun.steps.length > 0 && (
        <div className="mt-3 flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {activeRun.steps.map((step, idx) => (
            <React.Fragment key={step.id}>
              <StepNodePill
                step={step}
                isCurrent={idx === activeRun.currentStepIndex && activeRun.status === 'running'}
                agents={agents}
                roles={roles}
              />
              {idx < activeRun.steps.length - 1 && (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-disabled)]" />
              )}
            </React.Fragment>
          ))}
        </div>
      )}

      {activeRun && activeRun.steps.length === 0 && activeRun.mode === 'dynamic' && (
        <div className="mt-2.5 flex items-center gap-2 text-xs text-[var(--text-muted)]">
          <GitBranch className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
          <span>动态路由</span>
          <span className="font-medium text-[var(--text-primary)]">
            {getAgentVisual(activeRun.entryAgentId || 'antigravity', agents).label}
          </span>
          <span className="font-mono text-[11px]">
            ({activeRun.hopsUsed}/{activeRun.maxHops})
          </span>
        </div>
      )}
    </header>
  );
};

const StepNodePill: React.FC<{
  step: StepExecution;
  isCurrent: boolean;
  agents: AgentConfig[];
  roles: RolePreset[];
}> = ({ step, isCurrent, agents, roles }) => {
  const visual = getAgentVisual(step.agentId, agents);
  const partnerVisual = step.partnerAgentId
    ? getAgentVisual(step.partnerAgentId, agents)
    : null;
  const meta = STEP_STATUS_META[step.status];
  const matchedRole = step.roleId ? roles.find((r) => r.id === step.roleId) : undefined;
  const roleIcon = step.roleIcon || matchedRole?.icon;
  const roleName = step.roleName || matchedRole?.name;

  return (
    <div
      className={`flex shrink-0 items-center gap-2 rounded-[var(--radius-sm)] border px-2.5 py-1.5 transition ${
        step.status === 'running' || isCurrent
          ? 'animate-pulse-ring border-[var(--accent-primary)]/50 bg-[var(--bg-surface)] shadow-[var(--shadow-card)]'
          : step.status === 'waiting_human'
            ? 'border-[var(--status-warning)]/50 bg-[var(--status-warning-soft)]'
            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
      }`}
    >
      <span
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-[10px] font-bold text-white"
        style={{ backgroundColor: visual.color }}
      >
        {visual.short}
      </span>

      <div className="min-w-0">
        <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
          <span className="max-w-[140px] truncate">{step.name}</span>
          <span className="rounded bg-[var(--bg-elevated)] px-1 py-0.2 text-[10px] text-[var(--text-muted)]">
            {STEP_KIND_LABEL[step.kind] ?? step.kind}
          </span>
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
          <span>{visual.label}</span>
          {partnerVisual && <span>⇄ {partnerVisual.short}</span>}
          {(roleIcon || roleName) && (
            <span className="inline-flex items-center gap-1 rounded bg-[var(--accent-primary-soft)] px-1.5 py-0.2 text-[10px] font-medium text-[var(--accent-primary)]">
              {(roleIcon || step.roleId) && (
                <RoleIcon icon={roleIcon} roleId={step.roleId} className="h-2.5 w-2.5 shrink-0" />
              )}
              {roleName && <span className="max-w-[100px] truncate">{roleName}</span>}
            </span>
          )}
          <span className="font-mono">
            R{step.round}/{step.maxRounds}
          </span>
        </div>
      </div>

      <span className="ml-1 shrink-0" title={meta.label} style={{ color: meta.color }}>
        {step.status === 'running' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
        {step.status === 'completed' && <CheckCircle2 className="h-3.5 w-3.5" />}
        {step.status === 'waiting_human' && <AlertTriangle className="h-3.5 w-3.5" />}
        {step.status === 'rejected' && <RotateCcw className="h-3.5 w-3.5" />}
        {step.status === 'failed' && <XCircle className="h-3.5 w-3.5" />}
        {(step.status === 'pending' || step.status === 'skipped') && (
          <Clock className="h-3.5 w-3.5 opacity-60" />
        )}
      </span>
    </div>
  );
};
