import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, RotateCcw, Terminal } from 'lucide-react';
import type {
  AgentConfig,
  PreflightStepCheck,
  PreflightStepResolution,
  RunPreflightResponse,
} from '@agent-relay/shared';
import { CustomSelect } from '../ui/Select';

interface PreflightPanelProps {
  preflight: RunPreflightResponse | null;
  loading: boolean;
  error: string | null;
  simulationMode: boolean;
  agents: AgentConfig[];
  resolutions: Record<string, PreflightStepResolution>;
  onChangeResolutions: React.Dispatch<React.SetStateAction<Record<string, PreflightStepResolution>>>;
  onRefresh: () => void;
}

const UNVERIFIED_WARNING_RE = /当前账户实际执行能力未验证/;

function hasMeaningfulWarning(step: PreflightStepCheck): boolean {
  return (
    step.blockingReasons.length === 0 &&
    step.status !== 'skipped' &&
    step.warnings.some((w) => !UNVERIFIED_WARNING_RE.test(w))
  );
}

function condenseReason(raw: string): string {
  const trimmed = raw.trim();
  const desktopOnlyMatch = trimmed.match(/检测到本机桌面端.*?未找到\s*CLI\s*可执行文件\s*["“]?([^"”\s]+)["”]?/);
  if (desktopOnlyMatch) {
    return `未找到 ${desktopOnlyMatch[1]} CLI（仅检测到桌面端）`;
  }
  const missingCliMatch = trimmed.match(/未找到\s*(?:CLI\s*)?可执行文件\s*["“]?([^"”\s]+)["”]?/);
  if (missingCliMatch) {
    return `未找到 ${missingCliMatch[1]} CLI`;
  }
  if (UNVERIFIED_WARNING_RE.test(trimmed)) {
    return '账户未验证';
  }
  // Strip verbose absolute filesystem paths inside parentheses while preserving them in hover tooltip
  return trimmed
    .replace(/^CLI\s*未就绪[:：]\s*/, '')
    .replace(/\s*\([A-Za-z]:\\[^)]+\)/g, '')
    .replace(/\s*\(\/[^)]+\)/g, '')
    .trim();
}

function getStepSummaryText(step: PreflightStepCheck): {
  shortText: string;
  fullText: string;
  tone: 'danger' | 'warning' | 'muted' | 'success';
} {
  if (step.blockingReasons.length > 0) {
    const shortItems = step.blockingReasons.map(condenseReason);
    return {
      shortText: shortItems.join('；'),
      fullText: step.blockingReasons.join('\n'),
      tone: 'danger',
    };
  }
  if (step.status === 'skipped') {
    return { shortText: '已跳过', fullText: '已跳过该可选步骤', tone: 'muted' };
  }
  const meaningfulWarnings = step.warnings.filter((w) => !UNVERIFIED_WARNING_RE.test(w));
  if (meaningfulWarnings.length > 0) {
    return {
      shortText: meaningfulWarnings.map(condenseReason).join('；'),
      fullText: step.warnings.join('\n'),
      tone: 'warning',
    };
  }
  if (step.warnings.length > 0) {
    return {
      shortText: '可运行 · 账户未验证',
      fullText: step.warnings.join('\n'),
      tone: 'muted',
    };
  }
  return { shortText: '就绪', fullText: '环境与模型已就绪', tone: 'success' };
}

export const PreflightPanel: React.FC<PreflightPanelProps> = ({
  preflight,
  loading,
  error,
  simulationMode,
  agents,
  resolutions,
  onChangeResolutions,
  onRefresh,
}) => {
  const [expanded, setExpanded] = useState(false);

  const { visibleSteps, hiddenRunnableCount, blockedCount, meaningfulWarningCount } = useMemo(() => {
    const steps = preflight?.steps ?? [];
    const blocked = steps.filter((s) => s.status === 'blocked');
    const meaningfulWarnCount = steps.filter(hasMeaningfulWarning).length;
    if (expanded) {
      return {
        visibleSteps: steps,
        hiddenRunnableCount: 0,
        blockedCount: blocked.length,
        meaningfulWarningCount: meaningfulWarnCount,
      };
    }
    // Exception-first: hide routine ready / unverified-only steps, but keep blocked steps,
    // meaningful warnings (e.g. standby desktop worker offline), and steps with active resolutions.
    const focused = steps.filter(
      (s) => s.status === 'blocked' || hasMeaningfulWarning(s) || Boolean(resolutions[s.stepId]),
    );
    return {
      visibleSteps: focused,
      hiddenRunnableCount: Math.max(0, steps.length - focused.length),
      blockedCount: blocked.length,
      meaningfulWarningCount: meaningfulWarnCount,
    };
  }, [preflight, expanded, resolutions]);

  const totalSteps = preflight?.steps.length ?? 0;
  const canToggleExpand = totalSteps > 0 && (hiddenRunnableCount > 0 || expanded);
  const gatePlanSteps = useMemo(
    () => (preflight?.steps ?? []).filter((s) => s.status !== 'skipped' && Boolean(s.gate)),
    [preflight],
  );
  const stepBlockers = new Set(preflight?.steps.flatMap((step) =>
    step.blockingReasons.map((reason) => `步骤「${step.stepName}」：${reason}`),
  ));
  const globalBlockers = preflight?.blockingReasons.filter((reason) => !stepBlockers.has(reason)) ?? [];

  return (
    <div className="overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs shadow-[var(--shadow-card)]">
      {/* 单行紧凑顶栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              !preflight
                ? 'bg-[var(--text-disabled)]'
                : !preflight.canLaunch
                  ? 'bg-[var(--status-danger)]'
                  : meaningfulWarningCount > 0
                    ? 'bg-[var(--status-warning)]'
                    : 'bg-[var(--status-success)]'
            }`}
          />
          <span className="font-semibold text-[var(--text-primary)]">发车预检</span>

          {preflight && (
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                !preflight.canLaunch
                  ? 'bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
                  : meaningfulWarningCount > 0
                    ? 'bg-[var(--status-warning-soft)] text-[var(--status-warning)]'
                    : 'bg-[var(--status-success-soft)] text-[var(--status-success)]'
              }`}
            >
              {!preflight.canLaunch
                ? `${blockedCount + globalBlockers.length} 项阻塞`
                : meaningfulWarningCount > 0
                  ? `可发车 · ${meaningfulWarningCount} 项提示`
                  : totalSteps > 0
                    ? `${totalSteps} 步就绪`
                    : '可以发车'}
            </span>
          )}

          {!expanded && hiddenRunnableCount > 0 && visibleSteps.length > 0 && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="text-[11px] text-[var(--text-muted)] transition hover:text-[var(--text-primary)]"
            >
              另有 {hiddenRunnableCount} 步可运行
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {canToggleExpand && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex items-center gap-0.5 rounded px-2 py-0.5 text-[11px] text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              {expanded ? (
                <>
                  收起
                  <ChevronDown className="h-3 w-3" />
                </>
              ) : (
                <>
                  {visibleSteps.length > 0 ? '展开全部' : '详情'}
                  <ChevronRight className="h-3 w-3" />
                </>
              )}
            </button>
          )}

          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            title="重新检测各步骤就绪状态"
            className="inline-flex items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <RotateCcw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            {loading ? '检测中' : '刷新'}
          </button>
        </div>
      </div>

      {error && (
        <div className="border-t border-[var(--border-subtle)] px-3.5 py-2 text-[11px] text-[var(--status-danger)]">
          {error}
        </div>
      )}

      {globalBlockers.length > 0 && (
        <ul role="alert" className="space-y-1 border-t border-[var(--border-subtle)] px-3.5 py-2 text-[11px] text-[var(--status-danger)]">
          {globalBlockers.map((reason, index) => <li key={index}>{reason}</li>)}
        </ul>
      )}

      {expanded && preflight?.dynamicNote && (
        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 px-3.5 py-1.5 text-[11px] text-[var(--text-secondary)]">
          {preflight.dynamicNote}
        </div>
      )}

      {/* 实测门禁与自动返工计划（即使所有步骤就绪也常驻可见，发车前一眼确认） */}
      {gatePlanSteps.length > 0 && (
        <div className="space-y-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 px-3.5 py-2 text-[11px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
              <Terminal className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
              实测门禁计划
            </span>
            {simulationMode && (
              <span className="text-[10px] text-[var(--text-muted)]">
                演练模式也会执行已配置的实测命令
              </span>
            )}
          </div>
          <div className="space-y-1.5">
            {gatePlanSteps.map((step) => {
              const gate = step.gate!;
              const retryCount = gate.retry ? Math.max(1, gate.retry.maxRounds - 1) : 0;
              return (
                <div
                  key={`gate-${step.stepId}`}
                  className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5"
                >
                  <span className="font-medium text-[var(--text-primary)]">{step.stepName}</span>
                  <span
                    className={`rounded px-1.5 py-0.2 text-[10px] font-medium ${
                      gate.required
                        ? 'bg-[var(--status-info-soft)] text-[var(--status-info)]'
                        : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                    }`}
                  >
                    {gate.required ? '必测' : '选测'}
                  </span>
                  <code className="break-all whitespace-pre-wrap rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-primary)]">
                    {gate.command}
                  </code>
                  {gate.retry && (
                    <>
                      <span className="text-[var(--text-secondary)]">
                        返工目标：{gate.retry.targetStepName}
                      </span>
                      {gate.retry.enabled ? (
                        <span className="rounded-full bg-[var(--accent-primary-soft)] px-2 py-0.2 text-[10px] font-medium text-[var(--accent-primary)]">
                          最多 {retryCount} 次自动返工
                        </span>
                      ) : (
                        <span className="rounded-full bg-[var(--status-warning-soft)] px-2 py-0.2 text-[10px] font-medium text-[var(--status-warning)]">
                          自动交棒已关 · 失败将暂停人工处理
                        </span>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 极简分割线步骤行（默认仅显示阻塞项） */}
      {visibleSteps.length > 0 && (
        <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
          {visibleSteps.map((sc) => {
            const currentRes = resolutions[sc.stepId];
            const isSkipped = currentRes?.action === 'skip' || sc.status === 'skipped';
            const summary = getStepSummaryText(sc);
            const dotClass =
              summary.tone === 'danger'
                ? 'bg-[var(--status-danger)]'
                : summary.tone === 'warning'
                  ? 'bg-[var(--status-warning)]'
                  : summary.tone === 'success'
                    ? 'bg-[var(--status-success)]'
                    : 'bg-[var(--text-disabled)]';

            return (
              <div
                key={sc.stepId}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3.5 py-2 text-[11px]"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`} />
                  <span className="font-medium text-[var(--text-primary)]">{sc.stepName}</span>
                  <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.2 font-mono text-[10px] text-[var(--text-secondary)]">
                    {sc.effectiveAgentName}
                    {sc.effectiveAgentId !== sc.originalAgentId ? ` ← ${sc.originalAgentId}` : ''}
                  </span>
                  {sc.requestedModel && (
                    <span className="rounded bg-[var(--accent-primary-soft)] px-1.5 py-0.2 font-mono text-[10px] text-[var(--accent-primary)]">
                      {sc.requestedModel}
                      {sc.strictModel ? ' · 严格' : ''}
                    </span>
                  )}
                  {simulationMode && (
                    <span className="text-[10px] text-[var(--text-muted)]">演练</span>
                  )}
                </div>

                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span
                    title={summary.fullText}
                    className={`truncate text-[11px] ${
                      summary.tone === 'danger'
                        ? 'text-[var(--status-danger)]'
                        : summary.tone === 'warning'
                          ? 'text-[var(--status-warning)]'
                          : summary.tone === 'success'
                            ? 'text-[var(--status-success)]'
                            : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {summary.shortText}
                  </span>

                  {sc.optional && (
                    <button
                      type="button"
                      onClick={() =>
                        onChangeResolutions((prev) => {
                          const next = { ...prev };
                          if (isSkipped) {
                            delete next[sc.stepId];
                          } else {
                            next[sc.stepId] = { stepId: sc.stepId, action: 'skip' };
                          }
                          return next;
                        })
                      }
                      className="shrink-0 rounded border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                    >
                      {isSkipped ? '恢复' : '跳过'}
                    </button>
                  )}

                  {!isSkipped &&
                    sc.allowAgentSubstitution &&
                    sc.suggestedSubstituteAgentIds.length > 0 &&
                    (sc.status === 'blocked' || currentRes?.action === 'substitute') && (
                      <div className="w-36 shrink-0">
                        <CustomSelect
                          ariaLabel={`替换 ${sc.stepName} 的 Agent`}
                          value={currentRes?.action === 'substitute' ? currentRes.agentId ?? '' : ''}
                          onChange={(nextId) => {
                            onChangeResolutions((prev) => {
                              const next = { ...prev };
                              if (!nextId) {
                                delete next[sc.stepId];
                              } else {
                                next[sc.stepId] = {
                                  stepId: sc.stepId,
                                  action: 'substitute',
                                  agentId: nextId,
                                };
                              }
                              return next;
                            });
                          }}
                          className="py-0.5 text-[11px]"
                          options={[
                            { value: '', label: '替换 Agent…' },
                            ...sc.suggestedSubstituteAgentIds.map((aid) => {
                              const ag = agents.find((a) => a.id === aid);
                              return {
                                value: aid,
                                label: ag?.name ?? aid,
                              };
                            }),
                          ]}
                        />
                      </div>
                    )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
