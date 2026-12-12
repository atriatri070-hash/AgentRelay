import type { AcceptanceEvidence, PipelineStepDef, PipelineStepKind, UsageSummary } from '@agent-relay/shared';

export const STEP_KIND_OPTIONS: Array<{ value: PipelineStepKind; label: string }> = [
  { value: 'handoff', label: '普通交棒 (handoff)' },
  { value: 'review', label: '审查打回 (review)' },
  { value: 'negotiate', label: '双人对线 (negotiate)' },
];

export function cloneSteps(steps: PipelineStepDef[]): PipelineStepDef[] {
  return steps.map((step) => ({ ...step }));
}

export function normalizeStepForSubmit(step: PipelineStepDef): PipelineStepDef {
  return {
    id: step.id.trim(),
    name: step.name.trim(),
    kind: step.kind,
    agentId: step.agentId.trim(),
    partnerAgentId: step.partnerAgentId?.trim() || undefined,
    defaultRoleId: step.defaultRoleId?.trim() || undefined,
    partnerRoleId: step.partnerRoleId?.trim() || undefined,
    defaultModel: step.defaultModel?.trim() || undefined,
    partnerModel: step.partnerModel?.trim() || undefined,
    reasoningEffort: step.reasoningEffort || undefined,
    partnerReasoningEffort: step.partnerReasoningEffort || undefined,
    instruction: step.instruction,
    maxRounds: step.maxRounds,
    gateCommand: step.gateCommand?.trim() || undefined,
    gateTimeoutMs: step.gateTimeoutMs,
    retryOnGateFailure: step.kind === 'review' && step.retryOnGateFailure ? true : undefined,
    acceptance: step.acceptance,
    optional: step.optional,
    allowAgentSubstitution: step.allowAgentSubstitution,
    fallbackAgentIds: step.fallbackAgentIds,
    strictModel: step.strictModel,
    rejectTargetStepId: step.kind === 'review' ? step.rejectTargetStepId?.trim() || undefined : undefined,
    outputArtifact: step.outputArtifact?.trim() || undefined,
  };
}

export function areStepsEqual(a: PipelineStepDef[], b: PipelineStepDef[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((step, idx) => {
    const other = b[idx];
    return (
      step.id === other.id &&
      step.name === other.name &&
      step.kind === other.kind &&
      step.agentId === other.agentId &&
      (step.partnerAgentId || '') === (other.partnerAgentId || '') &&
      (step.defaultRoleId || '') === (other.defaultRoleId || '') &&
      (step.partnerRoleId || '') === (other.partnerRoleId || '') &&
      (step.defaultModel || '') === (other.defaultModel || '') &&
      (step.partnerModel || '') === (other.partnerModel || '') &&
      (step.reasoningEffort || '') === (other.reasoningEffort || '') &&
      (step.partnerReasoningEffort || '') === (other.partnerReasoningEffort || '') &&
      (step.instruction || '') === (other.instruction || '') &&
      step.maxRounds === other.maxRounds &&
      (step.gateCommand || '') === (other.gateCommand || '') &&
      (step.gateTimeoutMs ?? 0) === (other.gateTimeoutMs ?? 0) &&
      Boolean(step.retryOnGateFailure) === Boolean(other.retryOnGateFailure) &&
      Boolean(step.acceptance?.requireGatePass) === Boolean(other.acceptance?.requireGatePass) &&
      Boolean(step.optional) === Boolean(other.optional) &&
      step.allowAgentSubstitution === other.allowAgentSubstitution &&
      Boolean(step.strictModel) === Boolean(other.strictModel) &&
      (step.rejectTargetStepId || '') === (other.rejectTargetStepId || '') &&
      (step.outputArtifact || '') === (other.outputArtifact || '')
    );
  });
}

export function sanitizeReviewTargets(steps: PipelineStepDef[]): PipelineStepDef[] {
  const indexById = new Map<string, number>();
  steps.forEach((step, idx) => indexById.set(step.id, idx));
  return steps.map((step, idx) => {
    if (step.kind !== 'review') {
      return step.rejectTargetStepId || step.retryOnGateFailure
        ? { ...step, rejectTargetStepId: undefined, retryOnGateFailure: undefined }
        : step;
    }
    if (!step.rejectTargetStepId) return step;
    const targetIdx = indexById.get(step.rejectTargetStepId);
    if (targetIdx === undefined || targetIdx >= idx) {
      return { ...step, rejectTargetStepId: undefined };
    }
    return step;
  });
}

export const PROTOCOL_TAG_REGEX =
  /(\[DONE\]|\[LGTM\]|\[CHANGES_REQUESTED\]|\[HANDOFF\s+@[^\]]+\]|\[NEED_HUMAN:[^\]]+\]|\[PUBLIC_NOTE:[^\]]+\]|\[INTENT:[^\]]+\]|\[DID:[^\]]+\])/g;

export function formatDuration(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '未知';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const min = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${min}m ${rem}s`;
}

export function formatUsageLabel(usage?: UsageSummary): { badge: string; detail: string; tone: 'neutral' | 'info' | 'warning' | 'success' } {
  if (!usage) {
    return { badge: '未知', detail: '未上报任务用量', tone: 'neutral' };
  }
  if (usage.coverage === 'historical') {
    return { badge: '历史缺数据', detail: usage.note || '历史记录未采集用量', tone: 'neutral' };
  }
  if (usage.coverage === 'simulated') {
    return { badge: '演练模式', detail: '未调用真实模型', tone: 'info' };
  }
  if (usage.coverage === 'unknown') {
    return { badge: '未知', detail: usage.note || '适配器未上报用量', tone: 'neutral' };
  }
  const inputPart = `输入 ${(usage.inputTokens ?? 0).toLocaleString()}${
    usage.cachedInputTokens !== undefined ? `（含缓存 ${usage.cachedInputTokens.toLocaleString()}）` : ''
  }`;
  const outputPart = `输出 ${(usage.outputTokens ?? 0).toLocaleString()}`;
  const totalPart = `合计 ${(usage.totalTokens ?? 0).toLocaleString()}`;
  if (usage.coverage === 'partial') {
    return {
      badge: `部分统计 (${usage.turnsWithUsage}/${usage.totalTurns})`,
      detail: `${inputPart} · ${outputPart} · ${totalPart}`,
      tone: 'warning',
    };
  }
  return {
    badge: '完整统计',
    detail: `${inputPart} · ${outputPart} · ${totalPart}`,
    tone: 'success',
  };
}

export const CODEX_MODELS = [
  ['gpt-6.2-astra', 'GPT-6.2 Astra'],
  ['gpt-6.2-sol', 'GPT-6.2 Sol'],
  ['gpt-6-astra', 'GPT-6 Astra'],
  ['gpt-6.1-sol', 'GPT-6.1 Sol'],
];

export const EVIDENCE_VERDICT_META: Record<
  AcceptanceEvidence['verdict'],
  { label: string; className: string }
> = {
  passed: { label: '通过', className: 'bg-[var(--status-success-soft)] text-[var(--status-success)]' },
  approved: { label: '人工放行', className: 'bg-[var(--status-success-soft)] text-[var(--status-success)]' },
  failed: { label: '失败', className: 'bg-[var(--status-danger-soft)] text-[var(--status-danger)]' },
  rejected: { label: '打回/拒绝', className: 'bg-[var(--status-danger-soft)] text-[var(--status-danger)]' },
  timeout: { label: '超时', className: 'bg-[var(--status-warning-soft)] text-[var(--status-warning)]' },
  not_run: { label: '未运行', className: 'bg-[var(--bg-active)] text-[var(--text-secondary)]' },
  claimed: { label: '模型自述', className: 'bg-[var(--status-info-soft)] text-[var(--status-info)]' },
};

export const EVIDENCE_SOURCE_LABEL: Record<AcceptanceEvidence['source'], string> = {
  gate_command: '实测门禁',
  review_agent: '代码审查',
  model_self_report: '模型自述',
  human_approval: '人工审批',
  output_protocol: '输出验收',
};

export const PROMPT_MODE_LABEL: Record<'full' | 'lightweight' | 'resume_delta', string> = {
  full: '完整上下文',
  lightweight: '轻量上下文',
  resume_delta: '续接增量',
};

export const HANDOFF_DELIVERY_LABEL: Record<'none' | 'inline' | 'file_ref', string> = {
  none: '无交接',
  inline: '内联原文',
  file_ref: '文件路径引用',
};
