import React, { useState } from 'react';
import { ChevronDown, ChevronRight, FileText } from 'lucide-react';
import type { AgentConfig, RolePreset, StepExecution, TurnExecutionRecord } from '@agent-relay/shared';
import { getAgentVisual, STEP_STATUS_META } from '../../utils/agentStyle';
import { AgentAvatar } from '../ui/AgentAvatar';
import { StepRoleBadge } from './MissionWidgets';
import {
  EVIDENCE_SOURCE_LABEL,
  EVIDENCE_VERDICT_META,
  formatDuration,
  formatUsageLabel,
  HANDOFF_DELIVERY_LABEL,
  PROMPT_MODE_LABEL,
} from './missionUtils';

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1000) {
    const k = tokens / 1000;
    return `${k >= 100 ? Math.round(k) : Number(k.toFixed(1))}k`;
  }
  return String(tokens);
}

export const StepBriefCard: React.FC<{
  step: StepExecution;
  turns?: TurnExecutionRecord[];
  agents: AgentConfig[];
  roles: RolePreset[];
  onOpenHubFile?: (relPath: string) => void;
}> = ({ step, turns = [], agents, roles, onOpenHubFile }) => {
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const visual = getAgentVisual(step.agentId, agents);
  const statusMeta = STEP_STATUS_META[step.status];
  const evidences = step.evidences ?? [];
  const turnsWithContext = turns.filter((t) => Boolean(t.contextBreakdown));
  const hasSelfReport = evidences.some((e) => e.source === 'model_self_report');
  const handoffLinkPath = step.outputHandoffFilePath || step.handoffFilePath;

  return (
    <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3 text-xs shadow-[var(--shadow-card)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <AgentAvatar agentId={step.agentId} agents={agents} size="xs" />
          <span className="font-semibold text-[var(--text-primary)]">{step.name}</span>
          <span className="text-[11px] font-medium" style={{ color: visual.color }}>
            {visual.label}
          </span>
          {step.substitutedFromAgentId && (
            <span className="rounded bg-[var(--status-warning-soft)] px-1.5 py-0.5 text-[10px] text-[var(--status-warning)]">
              替换自 {step.substitutedFromAgentId}
            </span>
          )}
          <StepRoleBadge step={step} roles={roles} />
        </div>
        <span
          className="rounded-full px-2 py-0.5 text-[10px] font-medium"
          style={{
            backgroundColor: statusMeta.softBg,
            color: statusMeta.color,
          }}
        >
          {statusMeta.label}
        </span>
      </div>

      {step.skippedReason && (
        <div className="mt-1.5 text-[11px] text-[var(--text-muted)]">{step.skippedReason}</div>
      )}
      {(step.requestedModel || step.actualModel || step.reasoningEffort || step.partnerModel || step.partnerActualModel || step.partnerReasoningEffort) && (
        <div className="mt-2 text-[11px] text-[var(--text-secondary)]">
          {(step.requestedModel || step.actualModel || step.reasoningEffort) && (
            <div>
              指定 {step.requestedModel ?? '默认'} · 实际 {step.actualModel ?? '未回报'}
              {step.reasoningEffort ? ` · 思考 ${step.reasoningEffort}` : ''}
            </div>
          )}
          {(step.partnerModel || step.partnerActualModel || step.partnerReasoningEffort) && (
            <div>
              对端指定 {step.partnerModel ?? '默认'} · 实际 {step.partnerActualModel ?? '未回报'}
              {step.partnerReasoningEffort ? ` · 思考 ${step.partnerReasoningEffort}` : ''}
            </div>
          )}
        </div>
      )}
      {(step.turnCount !== undefined || step.durationMs !== undefined || step.usage || step.outcomeUnknown) && (() => {
        const stepUsage = formatUsageLabel(step.usage);
        return (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
            {step.outcomeUnknown && (
              <span className="rounded bg-[var(--status-warning-soft)] px-1.5 py-0.5 font-semibold text-[var(--status-warning)]">
                结果未知（缺少终态回执）
              </span>
            )}
            {step.turnCount !== undefined && (
              <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono">
                {step.turnCount} 回合
              </span>
            )}
            {(step.reconnectCount ?? 0) > 0 && (
              <span className="rounded bg-[var(--status-warning-soft)] px-1.5 py-0.5 font-mono text-[var(--status-warning)]">
                重连 {step.reconnectCount} 次
              </span>
            )}
            {step.durationMs !== undefined && (
              <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono">
                耗时 {formatDuration(step.durationMs)}
              </span>
            )}
            {step.usage && (
              <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono" title={stepUsage.detail}>
                用量：{stepUsage.badge} · {stepUsage.detail}
              </span>
            )}
          </div>
        );
      })()}
      {step.latestContextWaterline && (() => {
        const wl = step.latestContextWaterline;
        const pct = Math.min(100, Math.round(wl.ratio * 100));
        const barColor =
          wl.status === 'rotated' || wl.ratio >= 1
            ? 'bg-[var(--status-danger)]'
            : wl.status === 'warning'
              ? 'bg-[var(--status-warning)]'
              : 'bg-[var(--status-success)]';
        const optNum = (v: number | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
        const rawReported = optNum(wl.reportedInputTokens);
        const rawEstimated = optNum(wl.estimatedPromptTokens);
        const hasBoth = rawReported !== undefined && rawEstimated !== undefined;
        const isLegacyActual = wl.source === 'actual';
        const isLegacyEst = wl.source === 'estimated' && rawEstimated === undefined && rawReported === undefined;
        const reported = rawReported ?? (isLegacyActual ? wl.currentTokens : undefined);
        const estimated = rawEstimated ?? (isLegacyEst ? wl.currentTokens : undefined);
        const sourceLabel =
          wl.source === 'reported_input' ? '上报输入' : isLegacyActual ? '旧版上报' : isLegacyEst ? '旧版估算' : '提示词估算';
        const tooltip = [
          `保护水位：${wl.currentTokens.toLocaleString()} / ${wl.maxTokens.toLocaleString()} Token（采用：${sourceLabel}${hasBoth ? '，取两项较大值触发保护阈值' : '，用于保护阈值判断'}）`,
          `CLI 上报输入：${reported !== undefined ? `${reported.toLocaleString()} Token（${isLegacyActual ? '旧版上报值，语义不明确；' : ''}可能为累计或单次调用值）` : '未记录（可能为累计或单次调用值）'}`,
          `提示词估算：${estimated !== undefined ? `${estimated.toLocaleString()} Token（${isLegacyEst ? '旧版估算值，' : ''}按累计提示词字符数/3 向上取整）` : '未记录（按累计提示词字符数/3 向上取整）'}`,
          '说明：仅作会话轮换保护参考，不代表模型实际上下文占用。',
        ].join('\n');
        return (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[10px] text-[var(--text-secondary)]">
            <div
              className="flex min-w-[150px] flex-1 items-center gap-2"
              title={tooltip}
            >
              <span className="shrink-0 text-[var(--text-muted)]">保护水位·{sourceLabel}</span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                <div
                  className={`h-full rounded-full transition-all ${barColor}`}
                  style={{ width: `${Math.max(4, pct)}%` }}
                />
              </div>
              <span className="shrink-0 font-mono text-[10px] text-[var(--text-primary)]">
                {formatCompactTokens(wl.currentTokens)}/{formatCompactTokens(wl.maxTokens)} ({pct}%)
              </span>
            </div>
            {wl.rotatedReason && (
              <span
                title={wl.rotatedMessage}
                className="rounded bg-[var(--accent-primary-soft)] px-1.5 py-0.5 font-medium text-[var(--accent-primary)]"
              >
                {wl.rotatedReason === 'idle_ttl' ? '闲置已自动换新会话' : '水位熔断已换新会话'}
              </span>
            )}
          </div>
        );
      })()}
      {(step.intent || step.didWhat) && (
        <div className="mt-2 space-y-1.5">
          {step.intent && (
            <div className="flex items-start gap-1.5 text-[11px] leading-relaxed">
              <span className="mt-0.5 shrink-0 rounded bg-[var(--status-info-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--status-info)]">
                打算做什么
              </span>
              <span className="text-[var(--text-secondary)]">{step.intent}</span>
            </div>
          )}
          {step.didWhat && (
            <div className="flex items-start gap-1.5 text-[11px] leading-relaxed">
              <span className="mt-0.5 shrink-0 rounded bg-[var(--status-success-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--status-success)]">
                实际干了什么
              </span>
              <span className="text-[var(--text-primary)]">{step.didWhat}</span>
            </div>
          )}
        </div>
      )}

      {(evidences.length > 0 || turnsWithContext.length > 0 || step.latestGateStatus || handoffLinkPath) && (
        <div className="mt-2 space-y-1.5 border-t border-[var(--border-subtle)] pt-2 text-[11px]">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {step.latestGateStatus && (
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                    step.latestGateStatus === 'passed'
                      ? 'bg-[var(--status-success-soft)] text-[var(--status-success)]'
                      : step.latestGateStatus === 'timeout'
                        ? 'bg-[var(--status-warning-soft)] text-[var(--status-warning)]'
                        : step.latestGateStatus === 'not_run'
                          ? 'bg-[var(--bg-active)] text-[var(--text-secondary)]'
                          : 'bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
                  }`}
                >
                  {step.latestGateStatus === 'passed'
                    ? `门禁通过 (exit=${step.latestGateExitCode ?? 0})`
                    : step.latestGateStatus === 'timeout'
                      ? '门禁超时'
                      : step.latestGateStatus === 'not_run'
                        ? '测试未运行'
                        : `门禁失败 (exit=${step.latestGateExitCode ?? 'err'})`}
                </span>
              )}
              {hasSelfReport && (
                <span className="rounded bg-[var(--status-info-soft)] px-1.5 py-0.5 text-[10px] text-[var(--status-info)]">
                  含模型自述（不可替代实测）
                </span>
              )}
              {step.acceptanceStatus === 'unsatisfied' && (
                <span className="rounded bg-[var(--status-danger-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-danger)]">
                  验收未满足
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {step.gateLogFilePath && onOpenHubFile && (
                <button
                  type="button"
                  onClick={() => onOpenHubFile(step.gateLogFilePath!)}
                  className="inline-flex items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)]"
                >
                  <FileText className="h-2.5 w-2.5" />
                  完整门禁日志
                </button>
              )}
              {handoffLinkPath && onOpenHubFile && (
                <button
                  type="button"
                  onClick={() => onOpenHubFile(handoffLinkPath)}
                  className="inline-flex items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--accent-primary)] hover:border-[var(--accent-primary)]"
                >
                  <FileText className="h-2.5 w-2.5" />
                  交接原文
                </button>
              )}
              {turnsWithContext.length > 0 && (
                <button
                  type="button"
                  onClick={() => setContextOpen((v) => !v)}
                  className="inline-flex items-center gap-0.5 rounded border border-[var(--border-default)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  {contextOpen ? <ChevronDown className="h-2.5 w-2.5" /> : <ChevronRight className="h-2.5 w-2.5" />}
                  上下文构成 ({turnsWithContext.length})
                </button>
              )}
              {evidences.length > 0 && (
                <button
                  type="button"
                  onClick={() => setEvidenceOpen((v) => !v)}
                  className="inline-flex items-center gap-0.5 rounded border border-[var(--border-default)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  {evidenceOpen ? <ChevronDown className="h-2.5 w-2.5" /> : <ChevronRight className="h-2.5 w-2.5" />}
                  证据 ({evidences.length})
                </button>
              )}
            </div>
          </div>

          {step.acceptanceReason && (
            <div className="text-[10px] text-[var(--status-danger)]">{step.acceptanceReason}</div>
          )}

          {contextOpen && turnsWithContext.length > 0 && (
            <div className="space-y-1.5 pt-1">
              {turnsWithContext.map((turn, idx) => {
                const cb = turn.contextBreakdown!;
                return (
                  <div
                    key={turn.id}
                    className="rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/65 px-2 py-1.5 text-[10px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="rounded bg-[var(--bg-surface)] px-1 py-0.2 font-mono text-[9px] text-[var(--text-muted)]">
                          R{turn.round} · #{idx + 1}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.2 font-medium ${
                            cb.mode === 'resume_delta'
                              ? 'bg-[var(--status-success-soft)] text-[var(--status-success)]'
                              : cb.mode === 'lightweight'
                                ? 'bg-[var(--status-info-soft)] text-[var(--status-info)]'
                                : 'bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                          }`}
                        >
                          {PROMPT_MODE_LABEL[cb.mode]}
                        </span>
                        {cb.handoffDelivery && cb.handoffDelivery !== 'none' && (
                          <span className="rounded bg-[var(--bg-surface)] px-1 py-0.2 text-[9px] text-[var(--text-muted)]">
                            {HANDOFF_DELIVERY_LABEL[cb.handoffDelivery]}
                          </span>
                        )}
                        {(cb.dedupedItems ?? 0) > 0 && (
                          <span className="rounded bg-[var(--status-success-soft)] px-1 py-0.2 text-[9px] text-[var(--status-success)]">
                            已去重 {cb.dedupedItems} 项
                          </span>
                        )}
                        {cb.sessionWaterline?.status === 'rotated' && (
                          <span
                            title={cb.sessionWaterline.rotatedMessage}
                            className="rounded bg-[var(--accent-primary-soft)] px-1.5 py-0.2 text-[9px] font-medium text-[var(--accent-primary)]"
                          >
                            {cb.sessionWaterline.rotatedReason === 'idle_ttl'
                              ? '闲置自动换新会话'
                              : '水位熔断换新会话'}
                          </span>
                        )}
                        {cb.gateLogTrimmed && (
                          <button
                            type="button"
                            disabled={!cb.gateLogTrimmed.logFilePath || !onOpenHubFile}
                            onClick={() =>
                              cb.gateLogTrimmed?.logFilePath && onOpenHubFile?.(cb.gateLogTrimmed.logFilePath)
                            }
                            className="rounded bg-[var(--status-info-soft)] px-1.5 py-0.2 font-mono text-[9px] text-[var(--status-info)] hover:underline disabled:no-underline"
                          >
                            日志裁剪 {cb.gateLogTrimmed.originalChars}→{cb.gateLogTrimmed.trimmedChars}字
                          </button>
                        )}
                      </div>
                      <span className="font-mono font-semibold text-[var(--text-primary)]">
                        合计 {cb.totalChars} 字符
                      </span>
                    </div>

                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                      <span>固定说明 {cb.fixedChars}</span>
                      <span>交接正文 {cb.handoffChars}</span>
                      <span>运行记录 {cb.runRecordChars}</span>
                      <span>新增消息 {cb.deltaMessagesChars}</span>
                      <span>任务指令 {cb.taskMetaChars}</span>
                    </div>

                    {turn.usage && (
                      <div className="mt-1 font-mono text-[10px] text-[var(--text-muted)]">
                        真实用量：输入 {turn.usage.inputTokens}
                        {turn.usage.cachedInputTokens !== undefined
                          ? `（含缓存 ${turn.usage.cachedInputTokens}）`
                          : ''}
                        {' · '}输出 {turn.usage.outputTokens}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {evidenceOpen && evidences.length > 0 && (
            <div className="space-y-1.5 pt-1">
              {evidences.map((ev) => {
                const vMeta = EVIDENCE_VERDICT_META[ev.verdict];
                return (
                  <div
                    key={ev.id}
                    className="rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/65 px-2 py-1.5 text-[10px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="rounded bg-[var(--bg-surface)] px-1 py-0.2 font-mono text-[9px] text-[var(--text-muted)]">
                          R{ev.round}
                        </span>
                        <span className={`rounded px-1.5 py-0.2 font-semibold ${vMeta.className}`}>
                          {vMeta.label}
                        </span>
                        <span className="rounded bg-[var(--bg-surface)] px-1 py-0.2 text-[var(--text-secondary)]">
                          {EVIDENCE_SOURCE_LABEL[ev.source]}
                        </span>
                        {ev.exitCode !== undefined && ev.exitCode !== null && (
                          <span className="font-mono text-[var(--text-muted)]">exit={ev.exitCode}</span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {ev.logFilePath && onOpenHubFile && (
                          <button
                            type="button"
                            onClick={() => onOpenHubFile(ev.logFilePath!)}
                            className="font-mono text-[10px] text-[var(--status-info)] underline"
                          >
                            完整门禁日志
                          </button>
                        )}
                        {ev.handoffFilePath && onOpenHubFile && (
                          <button
                            type="button"
                            onClick={() => onOpenHubFile(ev.handoffFilePath!)}
                            className="font-mono text-[10px] text-[var(--accent-primary)] underline"
                          >
                            查看本轮原文
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="mt-1 text-[var(--text-primary)]">{ev.summary}</div>
                    {ev.command && (
                      <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--text-muted)]">
                        $ {ev.command}
                      </div>
                    )}
                    {ev.changedFiles && ev.changedFiles.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {ev.changedFiles.slice(0, 6).map((f) => (
                          <span
                            key={f}
                            className="rounded bg-[var(--bg-surface)] px-1 py-0.2 font-mono text-[9px] text-[var(--text-secondary)]"
                          >
                            {f}
                          </span>
                        ))}
                      </div>
                    )}
                    {ev.outputExcerpt && (
                      <pre className="mt-1 max-h-20 overflow-auto whitespace-pre-wrap rounded bg-[var(--bg-code)] p-1.5 font-mono text-[10px] text-[var(--text-secondary)]">
                        {ev.outputExcerpt}
                      </pre>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
