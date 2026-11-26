import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Compass,
  FileCode2,
  FileText,
  GitBranch,
  Layers,
  Play,
  Plus,
  RotateCcw,
  Save,
  Send,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
  XCircle,
} from 'lucide-react';
import type {
  AgentConfig,
  AgentEvent,
  AgentEventType,
  CreateRunRequest,
  PipelineStepDef,
  PipelineStepKind,
  PipelineTemplate,
  ResumeRunRequest,
  RolePreset,
  RunMode,
  RunRecord,
  StepExecution,
} from '@agent-relay/shared';
import {
  supportsModelSelection,
  type ModelFallbackPolicy,
  type SessionResumeFallbackPolicy,
} from '@agent-relay/shared';
import { formatTime, getAgentVisual, STEP_STATUS_META } from '../utils/agentStyle';
import { apiClient } from '../api/client';

interface MissionControlProps {
  agents: AgentConfig[];
  roles: RolePreset[];
  pipelines: PipelineTemplate[];
  activeRun: RunRecord | null;
  workspacePath?: string;
  launcherExpanded: boolean;
  onToggleLauncher: (open: boolean) => void;
  onLaunchRun: (payload: CreateRunRequest) => Promise<RunRecord>;
  onResumeRun: (runId: string, payload: ResumeRunRequest) => Promise<RunRecord>;
  onSavePipeline?: (template: Omit<PipelineTemplate, 'builtin'>) => Promise<PipelineTemplate>;
  onDeletePipeline?: (id: string) => Promise<void>;
}

const STEP_KIND_OPTIONS: Array<{ value: PipelineStepKind; label: string }> = [
  { value: 'handoff', label: '普通交棒 (handoff)' },
  { value: 'review', label: '审查打回 (review)' },
  { value: 'negotiate', label: '双人对线 (negotiate)' },
];

function cloneSteps(steps: PipelineStepDef[]): PipelineStepDef[] {
  return steps.map((step) => ({ ...step }));
}

function normalizeStepForSubmit(step: PipelineStepDef): PipelineStepDef {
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
    instruction: step.instruction,
    maxRounds: step.maxRounds,
    gateCommand: step.gateCommand?.trim() || undefined,
    rejectTargetStepId: step.kind === 'review' ? step.rejectTargetStepId?.trim() || undefined : undefined,
    outputArtifact: step.outputArtifact?.trim() || undefined,
  };
}

function areStepsEqual(a: PipelineStepDef[], b: PipelineStepDef[]): boolean {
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
      (step.instruction || '') === (other.instruction || '') &&
      step.maxRounds === other.maxRounds &&
      (step.gateCommand || '') === (other.gateCommand || '') &&
      (step.rejectTargetStepId || '') === (other.rejectTargetStepId || '') &&
      (step.outputArtifact || '') === (other.outputArtifact || '')
    );
  });
}

function sanitizeReviewTargets(steps: PipelineStepDef[]): PipelineStepDef[] {
  const indexById = new Map<string, number>();
  steps.forEach((step, idx) => indexById.set(step.id, idx));
  return steps.map((step, idx) => {
    if (step.kind !== 'review') {
      return step.rejectTargetStepId ? { ...step, rejectTargetStepId: undefined } : step;
    }
    if (!step.rejectTargetStepId) return step;
    const targetIdx = indexById.get(step.rejectTargetStepId);
    if (targetIdx === undefined || targetIdx >= idx) {
      return { ...step, rejectTargetStepId: undefined };
    }
    return step;
  });
}

const PROTOCOL_TAG_REGEX =
  /(\[DONE\]|\[LGTM\]|\[CHANGES_REQUESTED\]|\[HANDOFF\s+@[^\]]+\]|\[NEED_HUMAN:[^\]]+\]|\[PUBLIC_NOTE:[^\]]+\]|\[INTENT:[^\]]+\]|\[DID:[^\]]+\])/g;

const CODEX_MODELS = [
  ['gpt-6.2-astra', 'GPT-6.2 Astra'],
  ['gpt-6.2-sol', 'GPT-6.2 Sol'],
  ['gpt-6-astra', 'GPT-6 Astra'],
  ['gpt-6.1-sol', 'GPT-6.1 Sol'],
];

function ModelInput({ agent, value, onChange, label, defaultModel }: {
  agent?: AgentConfig; value: string; onChange: (value: string) => void; label: string; defaultModel?: string;
}) {
  const id = React.useId();
  if (!agent || !supportsModelSelection(agent)) return null;
  const choices = agent.availableModels?.length ? agent.availableModels
    : agent.driver === 'codex-cli' ? CODEX_MODELS.map(([modelId]) => modelId) : [];
  return (
    <label className="block text-[11px] text-[var(--text-secondary)]">
      {label}
      <input list={id} value={value} onChange={(event) => onChange(event.target.value)}
        placeholder={defaultModel || agent.model || '跟随默认模型'}
        className="mt-1 w-full rounded border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-xs text-[var(--text-primary)] focus:border-[var(--border-focus)]" />
      <datalist id={id}>{choices.map((modelId) => <option key={modelId} value={modelId} />)}</datalist>
    </label>
  );
}

export const MissionControl: React.FC<MissionControlProps> = ({
  agents,
  roles,
  pipelines,
  activeRun,
  workspacePath,
  launcherExpanded,
  onToggleLauncher,
  onLaunchRun,
  onResumeRun,
  onSavePipeline,
  onDeletePipeline,
}) => {
  const [mode, setMode] = useState<RunMode>('pipeline');
  const [selectedPipelineId, setSelectedPipelineId] = useState<string>('');
  const [draftSteps, setDraftSteps] = useState<PipelineStepDef[]>([]);
  const [expandedInstructions, setExpandedInstructions] = useState<Record<string, boolean>>({});
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false);
  const [templateNameDraft, setTemplateNameDraft] = useState('');
  const [templateDescDraft, setTemplateDescDraft] = useState('');
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [deletingTemplateId, setDeletingTemplateId] = useState<string | null>(null);
  const [entryAgentId, setEntryAgentId] = useState<string>('antigravity');
  const [entryRoleId, setEntryRoleId] = useState<string>('');
  const [entryModel, setEntryModel] = useState('');
  const [modelFallbackPolicy, setModelFallbackPolicy] = useState<ModelFallbackPolicy>('strict');
  const [resumeFallbackPolicy, setResumeFallbackPolicy] = useState<SessionResumeFallbackPolicy>('pause_on_fail');
  const [maxHops, setMaxHops] = useState<number>(6);
  const [autoApprove, setAutoApprove] = useState<boolean>(true);
  const [simulationMode, setSimulationMode] = useState<boolean>(false);
  const [prompt, setPrompt] = useState<string>('');
  const [launching, setLaunching] = useState<boolean>(false);
  const [launchError, setLaunchError] = useState<string | null>(null);

  const [eventFilter, setEventFilter] = useState<'all' | AgentEventType>('all');
  const [earlierLog, setEarlierLog] = useState<{ runId: string; events: AgentEvent[]; before?: number }>();
  const [logLoading, setLogLoading] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);
  const [hitlFeedback, setHitlFeedback] = useState<string>('');
  const [hitlNextAgentId, setHitlNextAgentId] = useState<string>('');
  const [hitlSubmitting, setHitlSubmitting] = useState<boolean>(false);
  const [hitlError, setHitlError] = useState<string | null>(null);

  const streamEndRef = useRef<HTMLDivElement | null>(null);

  const selectedPipeline = useMemo(
    () => pipelines.find((p) => p.id === selectedPipelineId) ?? null,
    [pipelines, selectedPipelineId],
  );

  useEffect(() => {
    if (pipelines.length === 0) return;
    if (!selectedPipelineId) {
      const first = pipelines[0];
      setSelectedPipelineId(first.id);
      setDraftSteps(cloneSteps(first.steps));
      return;
    }
    if (!pipelines.some((p) => p.id === selectedPipelineId)) {
      const fallback = pipelines[0];
      setSelectedPipelineId(fallback.id);
      setDraftSteps(cloneSteps(fallback.steps));
      return;
    }
    if (selectedPipeline && draftSteps.length === 0) {
      setDraftSteps(cloneSteps(selectedPipeline.steps));
    }
  }, [pipelines, selectedPipelineId, selectedPipeline, draftSteps.length]);

  useEffect(() => {
    if (agents.length > 0 && !agents.some((a) => a.id === entryAgentId)) {
      setEntryAgentId(agents[0].id);
    }
  }, [agents, entryAgentId]);

  useEffect(() => {
    if (activeRun?.status === 'running') {
      streamEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [activeRun?.events.length, activeRun?.status]);

  const handleSelectPipeline = (pipelineId: string) => {
    setSelectedPipelineId(pipelineId);
    const tpl = pipelines.find((p) => p.id === pipelineId);
    setDraftSteps(tpl ? cloneSteps(tpl.steps) : []);
    setExpandedInstructions({});
    setSaveTemplateOpen(false);
    setTemplateError(null);
    setLaunchError(null);
  };

  const handleResetFormation = () => {
    if (!selectedPipeline) return;
    setDraftSteps(cloneSteps(selectedPipeline.steps));
    setExpandedInstructions({});
    setLaunchError(null);
  };

  const isDraftModified = useMemo(() => {
    if (!selectedPipeline) return draftSteps.length > 0;
    return !areStepsEqual(
      draftSteps.map(normalizeStepForSubmit),
      selectedPipeline.steps.map(normalizeStepForSubmit),
    );
  }, [draftSteps, selectedPipeline]);

  const updateDraftStep = (stepId: string, updater: (step: PipelineStepDef) => PipelineStepDef) => {
    setDraftSteps((prev) => sanitizeReviewTargets(prev.map((s) => (s.id === stepId ? updater(s) : s))));
  };

  const moveDraftStep = (index: number, delta: -1 | 1) => {
    setDraftSteps((prev) => {
      const targetIndex = index + delta;
      if (targetIndex < 0 || targetIndex >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(targetIndex, 0, moved);
      return sanitizeReviewTargets(next);
    });
  };

  const removeDraftStep = (stepId: string) => {
    setDraftSteps((prev) => {
      if (prev.length <= 1) return prev;
      return sanitizeReviewTargets(prev.filter((s) => s.id !== stepId));
    });
    setExpandedInstructions((prev) => {
      if (!(stepId in prev)) return prev;
      const next = { ...prev };
      delete next[stepId];
      return next;
    });
  };

  const addDraftStep = () => {
    setDraftSteps((prev) => {
      if (prev.length >= 12) return prev;
      const defaultAgentId = agents.find((a) => a.enabled)?.id ?? agents[0]?.id ?? 'antigravity';
      let seq = prev.length + 1;
      let candidateId = `step-${Date.now().toString(36)}-${seq}`;
      while (prev.some((s) => s.id === candidateId)) {
        seq += 1;
        candidateId = `step-${Date.now().toString(36)}-${seq}`;
      }
      return [
        ...prev,
        {
          id: candidateId,
          name: `新增步骤 ${prev.length + 1}`,
          kind: 'handoff',
          agentId: defaultAgentId,
          instruction: '',
        },
      ];
    });
  };

  const handleOpenSaveTemplate = () => {
    setTemplateError(null);
    setSaveTemplateOpen((open) => {
      if (!open) {
        setTemplateNameDraft((prev) => prev || `${selectedPipeline?.name ?? '自定义流水线'} (定制)`);
        setTemplateDescDraft((prev) => prev || selectedPipeline?.description || '');
      }
      return !open;
    });
  };

  const handleSaveTemplate = async () => {
    const trimmedName = templateNameDraft.trim();
    if (!trimmedName) {
      setTemplateError('请输入模板名称');
      return;
    }
    if (draftSteps.length === 0) {
      setTemplateError('流水线至少需要 1 个步骤');
      return;
    }
    for (let i = 0; i < draftSteps.length; i++) {
      const stepName = draftSteps[i].name.trim();
      if (!stepName || stepName.length > 80) {
        setTemplateError(`第 ${i + 1} 步名称不能为空且不能超过 80 个字符`);
        return;
      }
    }
    setSavingTemplate(true);
    setTemplateError(null);
    try {
      const slug = trimmedName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
      const id = `${slug || 'custom-flow'}-${Date.now().toString(36)}`;
      const payload: Omit<PipelineTemplate, 'builtin'> = {
        id,
        name: trimmedName,
        description: templateDescDraft.trim() || `自定义 ${draftSteps.length} 步协作流水线`,
        steps: sanitizeReviewTargets(draftSteps).map(normalizeStepForSubmit),
      };
      const saved = onSavePipeline
        ? await onSavePipeline(payload)
        : await apiClient.createPipeline(payload);
      setSelectedPipelineId(saved.id);
      setDraftSteps(cloneSteps(saved.steps));
      setSaveTemplateOpen(false);
      setTemplateNameDraft('');
      setTemplateDescDraft('');
    } catch (err) {
      setTemplateError(err instanceof Error ? err.message : '保存模板失败');
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleDeleteTemplate = async (tpl: PipelineTemplate, e: React.MouseEvent) => {
    e.stopPropagation();
    if (tpl.builtin) return;
    setDeletingTemplateId(tpl.id);
    try {
      if (onDeletePipeline) {
        await onDeletePipeline(tpl.id);
      } else {
        await apiClient.deletePipeline(tpl.id);
      }
      if (selectedPipelineId === tpl.id) {
        const remaining = pipelines.filter((p) => p.id !== tpl.id);
        const nextTpl = remaining[0] ?? null;
        setSelectedPipelineId(nextTpl?.id ?? '');
        setDraftSteps(nextTpl ? cloneSteps(nextTpl.steps) : []);
      }
    } catch (err) {
      setLaunchError(err instanceof Error ? err.message : '删除模板失败');
    } finally {
      setDeletingTemplateId(null);
    }
  };

  const handleLaunch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim()) {
      setLaunchError('请输入要交给 AI 团队协作完成的任务描述');
      return;
    }
    if (mode === 'pipeline') {
      if (draftSteps.length < 1 || draftSteps.length > 12) {
        setLaunchError('流水线步骤数量必须在 1 到 12 之间');
        return;
      }
      for (let i = 0; i < draftSteps.length; i++) {
        const name = draftSteps[i].name.trim();
        if (!name || name.length > 80) {
          setLaunchError(`第 ${i + 1} 步名称不能为空且不能超过 80 个字符`);
          return;
        }
      }
    }
    setLaunching(true);
    setLaunchError(null);
    try {
      const normalizedDraft = mode === 'pipeline'
        ? sanitizeReviewTargets(draftSteps).map(normalizeStepForSubmit)
        : [];
      await onLaunchRun({
        mode,
        pipelineId: mode === 'pipeline' ? selectedPipelineId || undefined : undefined,
        customSteps: mode === 'pipeline' && isDraftModified ? normalizedDraft : undefined,
        entryAgentId: mode === 'dynamic' ? entryAgentId : undefined,
        entryRoleId: mode === 'dynamic' && entryRoleId ? entryRoleId : undefined,
        entryModel: mode === 'dynamic' ? entryModel.trim() || undefined : undefined,
        modelFallbackPolicy,
        resumeFallbackPolicy,
        maxHops: mode === 'dynamic' ? maxHops : undefined,
        prompt: prompt.trim(),
        workspacePath,
        simulationMode,
        autoApprove,
      });
      setPrompt('');
      setEntryModel('');
      onToggleLauncher(false);
    } catch (err) {
      setLaunchError(err instanceof Error ? err.message : '发起任务失败');
    } finally {
      setLaunching(false);
    }
  };

  const handleHitlAction = async (action: 'approve' | 'reject' | 'inject') => {
    if (!activeRun) return;
    setHitlSubmitting(true);
    setHitlError(null);
    try {
      await onResumeRun(activeRun.id, {
        action,
        feedback: action === 'approve' ? undefined : hitlFeedback.trim() || undefined,
        nextAgentId: action === 'inject' ? hitlNextAgentId || undefined : undefined,
      });
      setHitlFeedback('');
      setHitlNextAgentId('');
    } catch (err) {
      setHitlError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setHitlSubmitting(false);
    }
  };

  const disabledDraftAgents = useMemo(() => {
    const warnings: Array<{ stepName: string; agentName: string }> = [];
    for (const step of draftSteps) {
      const primary = agents.find((a) => a.id === step.agentId);
      if (primary && !primary.enabled) {
        warnings.push({ stepName: step.name.trim() || '未命名步骤', agentName: primary.name });
      }
      if (step.kind === 'negotiate' && step.partnerAgentId) {
        const partner = agents.find((a) => a.id === step.partnerAgentId);
        if (partner && !partner.enabled) {
          warnings.push({ stepName: `${step.name.trim() || '未命名步骤'}(对端)`, agentName: partner.name });
        }
      }
    }
    return warnings;
  }, [agents, draftSteps]);

  const earlier = earlierLog?.runId === activeRun?.id ? earlierLog : undefined;
  const logEvents = useMemo(() => {
    const events = [...(earlier?.events ?? []), ...(activeRun?.events ?? [])];
    return [...new Map(events.map((event) => [event.id, event])).values()].filter((ev) => ev.type !== 'thinking');
  }, [earlier, activeRun?.events]);
  const filteredEvents = eventFilter === 'all' ? logEvents : logEvents.filter((ev) => ev.type === eventFilter);
  const canLoadEarlier = earlier ? earlier.before !== undefined : activeRun?.hasEarlierEvents;

  const loadEarlier = async () => {
    if (!activeRun) return;
    const runId = activeRun.id;
    setLogLoading(true);
    setLogError(null);
    try {
      const page = await apiClient.getRunEvents(runId, earlier?.before);
      setEarlierLog({ runId, events: [...page.events, ...(earlier?.events ?? [])], before: page.before });
    } catch (err) {
      setLogError(err instanceof Error ? err.message : '日志加载失败');
    } finally {
      setLogLoading(false);
    }
  };

  const enabledAgents = useMemo(() => agents.filter((a) => a.enabled), [agents]);

  const resolveRole = (roleId?: string) =>
    roleId ? roles.find((r) => r.id === roleId) : undefined;

  const entryAgentDefaultRole = useMemo(() => {
    const ag = agents.find((a) => a.id === entryAgentId);
    return ag?.defaultRoleId ? roles.find((r) => r.id === ag.defaultRoleId) : undefined;
  }, [agents, entryAgentId, roles]);

  const waitingStepSummary = useMemo(() => {
    if (!activeRun || activeRun.status !== 'waiting_human') return null;
    const step =
      activeRun.steps.find((s) => s.status === 'waiting_human') ??
      activeRun.steps[activeRun.currentStepIndex] ??
      activeRun.steps[activeRun.steps.length - 1] ??
      null;
    const stepEvents = step
      ? activeRun.events.filter((e) => e.stepId === step.id && e.type === 'activity')
      : activeRun.events.filter((e) => e.type === 'activity');
    const latestIntentEvent = [...stepEvents]
      .reverse()
      .find((e) => e.meta?.phase === 'intent');
    const latestDoneEvent = [...stepEvents]
      .reverse()
      .find((e) => e.meta?.phase === 'done');

    const intent = step?.intent || latestIntentEvent?.content;
    const didWhat = step?.didWhat || latestDoneEvent?.content;
    return {
      step,
      intent,
      didWhat,
    };
  }, [activeRun]);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* 可折叠任务发起台 */}
      <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/70">
        <button
          type="button"
          onClick={() => onToggleLauncher(!launcherExpanded)}
          className="flex w-full items-center justify-between px-5 py-2.5 text-left transition hover:bg-[var(--bg-hover)]/40"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <Sparkles className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
            <span>任务发起台（Mission Launcher）</span>
            {!launcherExpanded && activeRun && (
              <span className="ml-2 truncate font-normal text-[var(--text-muted)]">
                当前查看：{activeRun.pipelineName} · {activeRun.prompt.slice(0, 48)}
                {activeRun.codexModel && ` · Codex 模型设置 ${activeRun.codexModel}`}
              </span>
            )}
          </div>
          <span className="flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
            {launcherExpanded ? '收起发起面板' : '展开发起新任务'}
            {launcherExpanded ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </span>
        </button>

        {launcherExpanded && (
          <form onSubmit={handleLaunch} className="space-y-4 border-t border-[var(--border-subtle)] px-5 py-4">
            {/* 模式切换 + 运行开关 */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] p-0.5">
                <button
                  type="button"
                  onClick={() => setMode('pipeline')}
                  className={`flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition ${
                    mode === 'pipeline'
                      ? 'bg-[var(--accent-primary)] text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Layers className="h-3.5 w-3.5" />
                  预设流水线
                </button>
                <button
                  type="button"
                  onClick={() => setMode('dynamic')}
                  className={`flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition ${
                    mode === 'dynamic'
                      ? 'bg-[var(--accent-primary)] text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <GitBranch className="h-3.5 w-3.5" />
                  AI 动态委派
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-4">
                <ToggleSwitch
                  checked={autoApprove}
                  onChange={setAutoApprove}
                  label="完成后自动交棒"
                  hint="关闭后，每个步骤完成时都需要审批"
                />
                <ToggleSwitch
                  checked={simulationMode}
                  onChange={setSimulationMode}
                  label="演练模式（Simulation Mode）"
                  hint="不调用真实外部 CLI，高保真模拟多轮行动简报、打回及外交官纠偏流程"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--text-secondary)]">
              <label className="flex items-center gap-2">
                <span>同步骤会话续接失败时</span>
                <select
                  value={resumeFallbackPolicy}
                  onChange={(event) => setResumeFallbackPolicy(event.target.value as SessionResumeFallbackPolicy)}
                  className="rounded border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                >
                  <option value="pause_on_fail">重要任务：暂停等我决定（推荐）</option>
                  <option value="fallback_fresh">轻量任务：自动带交接记录新开会话继续</option>
                </select>
              </label>

              {enabledAgents.some((agent) => agent.driver === 'standby-bridge') && (
                <label className="flex items-center gap-2">
                  <span>桌面待命模型匹配</span>
                  <select
                    value={modelFallbackPolicy}
                    onChange={(event) => setModelFallbackPolicy(event.target.value as ModelFallbackPolicy)}
                    className="rounded border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                  >
                    <option value="strict">只派给指定模型</option>
                    <option value="fallback_same_agent">允许同一 Agent 的其它模型接棒</option>
                  </select>
                </label>
              )}
            </div>

            {/* 预设流水线卡片选择 + 本轮可视化步骤编辑器 */}
            {mode === 'pipeline' ? (
              <div className="space-y-3">
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                  {pipelines.map((tpl) => {
                    const selected = tpl.id === selectedPipelineId;
                    const previewSteps = selected && draftSteps.length > 0 ? draftSteps : tpl.steps;
                    return (
                      <div
                        key={tpl.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => handleSelectPipeline(tpl.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleSelectPipeline(tpl.id);
                          }
                        }}
                        className={`flex cursor-pointer flex-col justify-between rounded-[var(--radius-md)] border p-3 text-left transition ${
                          selected
                            ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                            : 'border-[var(--border-default)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                              {tpl.name}
                            </span>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {!tpl.builtin && (
                                <button
                                  type="button"
                                  title="删除自定义模板"
                                  aria-label={`删除模板 ${tpl.name}`}
                                  disabled={deletingTemplateId === tpl.id}
                                  onClick={(e) => void handleDeleteTemplate(tpl, e)}
                                  className="rounded p-0.5 text-[var(--text-muted)] transition hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] disabled:opacity-40"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              )}
                              {selected && (
                                <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                              )}
                            </div>
                          </div>
                          <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                            {tpl.description}
                          </p>
                        </div>
                        <div className="mt-2.5 flex flex-wrap items-center gap-1">
                          {previewSteps.map((s, idx) => {
                            const vis = getAgentVisual(s.agentId, agents);
                            const roleObj = resolveRole(s.defaultRoleId);
                            return (
                              <React.Fragment key={s.id}>
                                <span
                                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium"
                                  style={{
                                    backgroundColor: vis.softBg,
                                    color: vis.color,
                                  }}
                                >
                                  {roleObj?.icon && <span>{roleObj.icon}</span>}
                                  <span>
                                    {vis.short}·{s.name.trim() || '未命名步骤'}
                                  </span>
                                </span>
                                {idx < previewSteps.length - 1 && (
                                  <ArrowRight className="h-2.5 w-2.5 text-[var(--text-disabled)]" />
                                )}
                              </React.Fragment>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* 本轮 Agent、模型与角色（可视化步骤编辑器） */}
                {draftSteps.length > 0 && (
                  <div className="rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-elevated)]/80 p-3">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                        <span>本轮 Agent、模型与角色</span>
                        <span className="rounded-full bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                          共 {draftSteps.length} 步
                        </span>
                        {isDraftModified && (
                          <span className="rounded-full bg-[var(--accent-primary-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent-primary)]">
                            已定制编排
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={handleOpenSaveTemplate}
                          className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                        >
                          <Save className="h-3 w-3" />
                          另存为模板
                        </button>
                        <button
                          type="button"
                          onClick={handleResetFormation}
                          disabled={!isDraftModified}
                          className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          <RotateCcw className="h-3 w-3" />
                          重置默认阵型
                        </button>
                      </div>
                    </div>

                    {saveTemplateOpen && (
                      <div className="mb-2.5 space-y-2 rounded-[var(--radius-sm)] border border-[var(--accent-primary)]/40 bg-[var(--bg-surface)] p-2.5">
                        <div className="grid grid-cols-1 gap-2 md:grid-cols-[1fr_1.4fr_auto]">
                          <input
                            type="text"
                            maxLength={80}
                            value={templateNameDraft}
                            onChange={(e) => setTemplateNameDraft(e.target.value)}
                            placeholder="新模板名称（必填）"
                            className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                          />
                          <input
                            type="text"
                            maxLength={200}
                            value={templateDescDraft}
                            onChange={(e) => setTemplateDescDraft(e.target.value)}
                            placeholder="模板简介（可选）"
                            className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                          />
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={savingTemplate}
                              onClick={() => void handleSaveTemplate()}
                              className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
                            >
                              <Check className="h-3 w-3" />
                              {savingTemplate ? '保存中...' : '保存'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setSaveTemplateOpen(false);
                                setTemplateError(null);
                              }}
                              className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                              取消
                            </button>
                          </div>
                        </div>
                        {templateError && (
                          <p className="text-[11px] text-[var(--status-danger)]">{templateError}</p>
                        )}
                      </div>
                    )}

                    <div className="space-y-1.5">
                      {draftSteps.map((s, idx) => {
                        const effectiveAgent = agents.find((a) => a.id === s.agentId);
                        const defaultRoleId = s.defaultRoleId ?? '';
                        const vis = getAgentVisual(s.agentId, agents);
                        const selectableAgents = agents.filter(
                          (a) => a.enabled || a.id === s.agentId,
                        );
                        const partnerSelectableAgents = agents.filter(
                          (a) => a.enabled || a.id === (s.partnerAgentId || 'codex'),
                        );
                        const isInstructionExpanded = Boolean(expandedInstructions[s.id]);
                        const earlierSteps = draftSteps.slice(0, idx);

                        return (
                          <div
                            key={s.id}
                            className="space-y-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2"
                          >
                            <div className="grid grid-cols-1 items-center gap-2 md:grid-cols-[minmax(170px,1.4fr)_minmax(130px,0.9fr)_minmax(140px,1fr)_minmax(160px,1.1fr)_auto]">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-[var(--bg-elevated)] font-mono text-[10px] text-[var(--text-muted)]">
                                  {idx + 1}
                                </span>
                                <span
                                  className="h-2 w-2 shrink-0 rounded-full"
                                  style={{ backgroundColor: vis.color }}
                                />
                                <input
                                  type="text"
                                  maxLength={80}
                                  aria-label={`第 ${idx + 1} 步名称`}
                                  value={s.name}
                                  placeholder="输入步骤名称"
                                  onChange={(e) =>
                                    updateDraftStep(s.id, (step) => ({ ...step, name: e.target.value }))
                                  }
                                  className="min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-xs font-medium text-[var(--text-primary)] outline-none placeholder:text-[var(--text-disabled)] focus:border-[var(--border-focus)]"
                                />
                              </div>

                              <select
                                aria-label={`${s.name || `第 ${idx + 1} 步`} 类型`}
                                value={s.kind}
                                onChange={(e) => {
                                  const nextKind = e.target.value as PipelineStepKind;
                                  updateDraftStep(s.id, (step) => {
                                    const fallbackPartner =
                                      step.partnerAgentId ||
                                      agents.find((a) => a.enabled && a.id === 'codex')?.id ||
                                      agents.find((a) => a.enabled && a.id !== step.agentId)?.id ||
                                      'codex';
                                    return {
                                      ...step,
                                      kind: nextKind,
                                      partnerAgentId:
                                        nextKind === 'negotiate'
                                          ? fallbackPartner
                                          : nextKind === 'handoff'
                                            ? undefined
                                            : step.partnerAgentId,
                                      partnerModel: nextKind === 'negotiate' ? step.partnerModel : undefined,
                                      rejectTargetStepId:
                                        nextKind === 'review' ? step.rejectTargetStepId : undefined,
                                    };
                                  });
                                }}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                              >
                                {STEP_KIND_OPTIONS.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>

                              <select
                                aria-label={`${s.name || `第 ${idx + 1} 步`} 执行 Agent`}
                                value={s.agentId}
                                onChange={(e) => {
                                  const nextId = e.target.value;
                                  updateDraftStep(s.id, (step) => ({
                                    ...step,
                                    agentId: nextId,
                                    defaultModel: undefined,
                                  }));
                                }}
                                className={`w-full rounded-[var(--radius-sm)] border bg-[var(--bg-input)] px-2 py-1 text-xs outline-none focus:border-[var(--border-focus)] ${
                                  effectiveAgent && !effectiveAgent.enabled
                                    ? 'border-amber-500/60 text-amber-300'
                                    : 'border-[var(--border-default)] text-[var(--text-primary)]'
                                }`}
                              >
                                {selectableAgents.map((ag) => (
                                  <option key={ag.id} value={ag.id}>
                                    {ag.name}
                                    {!ag.enabled ? ' (未启用)' : ''}
                                  </option>
                                ))}
                              </select>

                              <select
                                aria-label={`${s.name || `第 ${idx + 1} 步`} 所戴角色帽子`}
                                value={defaultRoleId}
                                onChange={(e) => {
                                  const nextRole = e.target.value;
                                  updateDraftStep(s.id, (step) => ({
                                    ...step,
                                    defaultRoleId: nextRole || undefined,
                                  }));
                                }}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                              >
                                <option value="">跟随 Agent 默认帽子</option>
                                {roles.map((r) => (
                                  <option key={r.id} value={r.id}>
                                    {r.icon} {r.name}
                                  </option>
                                ))}
                              </select>

                              <div className="flex items-center justify-end gap-1">
                                <button
                                  type="button"
                                  title="上移"
                                  aria-label={`上移 ${s.name || `第 ${idx + 1} 步`}`}
                                  disabled={idx === 0}
                                  onClick={() => moveDraftStep(idx, -1)}
                                  className="rounded border border-[var(--border-default)] bg-[var(--bg-input)] p-1 text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
                                >
                                  <ArrowUp className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  title="下移"
                                  aria-label={`下移 ${s.name || `第 ${idx + 1} 步`}`}
                                  disabled={idx === draftSteps.length - 1}
                                  onClick={() => moveDraftStep(idx, 1)}
                                  className="rounded border border-[var(--border-default)] bg-[var(--bg-input)] p-1 text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
                                >
                                  <ArrowDown className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  title="展开/收起步骤指令"
                                  aria-label={`编辑 ${s.name || `第 ${idx + 1} 步`} 指令`}
                                  onClick={() =>
                                    setExpandedInstructions((prev) => ({
                                      ...prev,
                                      [s.id]: !prev[s.id],
                                    }))
                                  }
                                  className={`inline-flex items-center gap-1 rounded border px-1.5 py-1 text-[10px] transition ${
                                    isInstructionExpanded || s.instruction.trim()
                                      ? 'border-[var(--accent-primary)]/50 bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                                      : 'border-[var(--border-default)] bg-[var(--bg-input)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                                  }`}
                                >
                                  <FileText className="h-3 w-3" />
                                  <span>指令</span>
                                </button>
                                <button
                                  type="button"
                                  title={draftSteps.length <= 1 ? '至少保留 1 个步骤' : '删除此步'}
                                  aria-label={`删除 ${s.name || `第 ${idx + 1} 步`}`}
                                  disabled={draftSteps.length <= 1}
                                  onClick={() => removeDraftStep(s.id)}
                                  className="rounded border border-[var(--border-default)] bg-[var(--bg-input)] p-1 text-[var(--text-secondary)] transition hover:border-[var(--status-danger)]/50 hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] disabled:cursor-not-allowed disabled:opacity-35"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-end gap-3 pl-6 empty:hidden">
                              <ModelInput
                                agent={effectiveAgent}
                                label="执行模型"
                                value={s.defaultModel ?? ''}
                                onChange={(model) =>
                                  updateDraftStep(s.id, (step) => ({
                                    ...step,
                                    defaultModel: model || undefined,
                                  }))
                                }
                              />

                              {s.kind === 'negotiate' && (
                                <>
                                  <label className="block text-[11px] text-[var(--text-secondary)]">
                                    对端 Agent
                                    <select
                                      value={s.partnerAgentId || 'codex'}
                                      onChange={(e) =>
                                        updateDraftStep(s.id, (step) => ({
                                          ...step,
                                          partnerAgentId: e.target.value,
                                          partnerModel: undefined,
                                        }))
                                      }
                                      className="mt-1 block w-full rounded border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-xs text-[var(--text-primary)] focus:border-[var(--border-focus)]"
                                    >
                                      {partnerSelectableAgents.map((ag) => (
                                        <option key={ag.id} value={ag.id}>
                                          {ag.name}
                                          {!ag.enabled ? ' (未启用)' : ''}
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                  <ModelInput
                                    agent={agents.find((item) => item.id === (s.partnerAgentId || 'codex'))}
                                    label="对端模型"
                                    value={s.partnerModel ?? ''}
                                    onChange={(model) =>
                                      updateDraftStep(s.id, (step) => ({
                                        ...step,
                                        partnerModel: model || undefined,
                                      }))
                                    }
                                  />
                                </>
                              )}

                              {s.kind === 'review' && (
                                <label className="block text-[11px] text-[var(--text-secondary)]">
                                  打回目标步
                                  <select
                                    value={s.rejectTargetStepId ?? ''}
                                    onChange={(e) =>
                                      updateDraftStep(s.id, (step) => ({
                                        ...step,
                                        rejectTargetStepId: e.target.value || undefined,
                                      }))
                                    }
                                    className="mt-1 block rounded border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-xs text-[var(--text-primary)] focus:border-[var(--border-focus)]"
                                  >
                                    <option value="">自动打回上一棒</option>
                                    {earlierSteps.map((prevStep, pIdx) => (
                                      <option key={prevStep.id} value={prevStep.id}>
                                        第 {pIdx + 1} 步 · {prevStep.name.trim() || '未命名步骤'}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              )}
                            </div>

                            {isInstructionExpanded && (
                              <div className="pl-6">
                                <textarea
                                  rows={2}
                                  value={s.instruction}
                                  onChange={(e) =>
                                    updateDraftStep(s.id, (step) => ({
                                      ...step,
                                      instruction: e.target.value,
                                    }))
                                  }
                                  placeholder="可选：输入本步的细分要求或协议提示（留空则沿用任务总目标或默认审查指令）"
                                  className="w-full resize-y rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[11px] leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-disabled)] focus:border-[var(--border-focus)]"
                                />
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    <div className="mt-2.5 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        disabled={draftSteps.length >= 12}
                        onClick={addDraftStep}
                        className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-dashed border-[var(--accent-primary)]/60 bg-[var(--accent-primary-soft)]/50 px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] transition hover:border-[var(--accent-primary)] hover:bg-[var(--accent-primary-soft)] disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        添加一步
                      </button>
                      <span className="text-[11px] text-[var(--text-muted)]">
                        支持 1~12 步；可直接改名、调序或删减为精简短流程
                      </span>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              /* AI 动态委派设置 */
              <div className="grid grid-cols-1 gap-3 rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-elevated)] p-3.5 md:grid-cols-2">
                <div className="space-y-2.5">
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                      起始负责 Agent（首棒路由）
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {enabledAgents.map((ag) => {
                        const vis = getAgentVisual(ag.id, agents);
                        const active = ag.id === entryAgentId;
                        return (
                          <button
                            key={ag.id}
                            type="button"
                            onClick={() => { setEntryAgentId(ag.id); setEntryModel(''); }}
                            className={`flex items-center gap-1.5 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs transition ${
                              active
                                ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--text-primary)]'
                                : 'border-[var(--border-default)] bg-[var(--bg-input)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                            }`}
                          >
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: vis.color }}
                            />
                            {ag.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                      🎭 所戴角色帽子（首棒身份）
                    </label>
                    <select
                      value={entryRoleId}
                      onChange={(e) => setEntryRoleId(e.target.value)}
                      className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                    >
                      <option value="">
                        {entryAgentDefaultRole
                          ? `跟随 Agent 默认（${entryAgentDefaultRole.icon} ${entryAgentDefaultRole.name}）`
                          : '跟随 Agent 默认角色'}
                      </option>
                      {roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.icon} {r.name} — {r.summary}
                        </option>
                      ))}
                    </select>
                    <ModelInput agent={agents.find((item) => item.id === entryAgentId)} label="首棒模型"
                      value={entryModel} onChange={setEntryModel} />
                  </div>
                </div>
                <div>
                  <label className="mb-1.5 flex items-center justify-between text-xs font-medium text-[var(--text-secondary)]">
                    <span>最大委派跳数熔断 (maxHops)</span>
                    <span className="font-mono text-[var(--accent-primary)]">{maxHops} 跳</span>
                  </label>
                  <input
                    type="range"
                    min={1}
                    max={15}
                    value={maxHops}
                    onChange={(e) => setMaxHops(Number(e.target.value))}
                    className="w-full accent-[var(--accent-primary)]"
                  />
                  <div className="mt-1 flex justify-between text-[10px] text-[var(--text-muted)]">
                    <span>1 跳（单步）</span>
                    <span>防止死循环与 Token 失控</span>
                    <span>15 跳</span>
                  </div>
                </div>
              </div>
            )}

            {mode === 'pipeline' && disabledDraftAgents.length > 0 && (
              <div className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>
                  提示：步骤{' '}
                  {disabledDraftAgents.map((w) => `「${w.stepName}」(${w.agentName})`).join('、')}{' '}
                  当前未启用，建议切换为已启用 Agent 或删除该步骤。
                </span>
              </div>
            )}

            {/* 任务 Prompt 输入框 */}
            <div className="flex flex-col gap-2 md:flex-row">
              <textarea
                rows={2}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="输入开发/重构/审查需求，例如：请为认证模块补齐 JWT 刷新接口与单元测试，并由 Codex 严格逐行审查安全边界..."
                className="flex-1 resize-none rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-input)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-disabled)] focus:border-[var(--border-focus)]"
              />
              <button
                type="submit"
                disabled={launching}
                className="inline-flex shrink-0 items-center justify-center gap-2 rounded-[var(--radius-md)] bg-[var(--accent-primary)] px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                {launching ? '启动中...' : '发起协同任务'}
              </button>
            </div>

            {launchError && (
              <div className="rounded-[var(--radius-sm)] border border-[var(--status-danger)]/40 bg-[var(--status-danger-soft)] px-3 py-2 text-xs text-[var(--status-danger)]">
                {launchError}
              </div>
            )}
          </form>
        )}
      </div>

      {/* 实时事件流过滤栏 */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-5 py-2">
        <div className="flex items-center gap-1.5 overflow-x-auto text-xs">
          {(
            [
              ['all', '全部事件'],
              ['activity', '行动简报'],
              ['message', '对话消息'],
              ['tool_call', '工具调用'],
              ['file_changed', '文件变更'],
              ['need_human', '人工介入'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setEventFilter(key)}
              className={`rounded-full px-2.5 py-1 text-[11px] transition ${
                eventFilter === key
                  ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {activeRun && (
          <div className="font-mono text-[11px] text-[var(--text-muted)]">
            事件数：{filteredEvents.length} / {logEvents.length}
          </div>
        )}
      </div>

      {/* 实时执行事件流 + 人工介入审批卡 */}
      <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
        {!activeRun ? (
          <div className="flex h-full flex-col items-center justify-center py-12 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--bg-elevated)] text-[var(--accent-primary)]">
              <Bot className="h-6 w-6" />
            </div>
            <h3 className="mt-3 text-sm font-semibold text-[var(--text-primary)]">
              控制塔已就绪，等待发起首个协同任务
            </h3>
            <p className="mt-1 max-w-md text-xs leading-relaxed text-[var(--text-muted)]">
              上方可选择「预设流水线」或「AI 动态委派」，开启演练模式即可零成本体验多 Agent 接力、打回与外交官纠偏。
            </p>
          </div>
        ) : (
          <>
            {/* 任务指令头卡片 */}
            <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
              <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                <span className="font-mono">RUN #{activeRun.id}</span>
                <span>{formatTime(activeRun.createdAt)}</span>
              </div>
              <div className="mt-1.5 text-xs leading-relaxed text-[var(--text-primary)]">
                <span className="mr-2 rounded bg-[var(--accent-primary-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-primary)]">
                  任务目标
                </span>
                {activeRun.prompt}
              </div>
            </div>

            {/* 步骤执行与帽子/行动简报概览卡片 */}
            {activeRun.steps.length > 0 && (
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                {activeRun.steps.map((step) => (
                  <StepBriefCard
                    key={step.id}
                    step={step}
                    agents={agents}
                    roles={roles}
                  />
                ))}
              </div>
            )}

            {activeRun.status === 'waiting_worker' && activeRun.humanPrompt && (
              <p role="status" className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] p-3 text-xs">
                {activeRun.humanPrompt}
              </p>
            )}
            {canLoadEarlier && (
              <button type="button" onClick={() => void loadEarlier()} disabled={logLoading}
                className="rounded border border-[var(--border-default)] px-3 py-1 text-xs disabled:opacity-50">
                {logLoading ? '加载中' : '加载更早的日志'}
              </button>
            )}
            {logError && <p role="alert" className="text-xs text-[var(--status-danger)]">{logError}</p>}
            {filteredEvents.length === 0 ? (
              <div className="rounded-[var(--radius-md)] border border-dashed border-[var(--border-default)] py-10 text-center text-xs text-[var(--text-muted)]">
                暂无匹配的实时事件，等待 Agent 输出中...
              </div>
            ) : (
              filteredEvents.map((ev) => {
                const matchedStep = activeRun.steps.find((s) => s.id === ev.stepId);
                return (
                  <EventRow
                    key={ev.id}
                    event={ev}
                    agents={agents}
                    roles={roles}
                    step={matchedStep}
                  />
                );
              })
            )}

            {/* 人工介入审批卡片（waiting_human） */}
            {activeRun.status === 'waiting_human' && (
              <div className="space-y-2.5">
                {waitingStepSummary && (
                  <div className="rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3.5">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                        <ClipboardList className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                        当前步骤行动简报汇总
                        {waitingStepSummary.step && (
                          <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[11px] font-normal text-[var(--text-secondary)]">
                            {waitingStepSummary.step.name}
                          </span>
                        )}
                      </span>
                      {waitingStepSummary.step && (
                        <StepRoleBadge step={waitingStepSummary.step} roles={roles} />
                      )}
                    </div>

                    <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                      <div className="rounded-[var(--radius-sm)] border border-[var(--status-info)]/30 bg-[var(--status-info-soft)]/40 px-3 py-2 text-xs">
                        <span className="inline-flex items-center gap-1 rounded bg-[var(--status-info-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--status-info)]">
                          <Compass className="h-3 w-3" />
                          打算做什么
                        </span>
                        <p className="mt-1.5 whitespace-pre-wrap leading-relaxed text-[var(--text-primary)]">
                          {waitingStepSummary.intent || '当前步骤暂未汇报前置计划'}
                        </p>
                      </div>

                      <div className="rounded-[var(--radius-sm)] border border-[var(--status-success)]/30 bg-[var(--status-success-soft)]/40 px-3 py-2 text-xs">
                        <span className="inline-flex items-center gap-1 rounded bg-[var(--status-success-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--status-success)]">
                          <CheckCircle2 className="h-3 w-3" />
                          实际干了什么
                        </span>
                        <p className="mt-1.5 whitespace-pre-wrap leading-relaxed text-[var(--text-primary)]">
                          {waitingStepSummary.didWhat || '尚未生成完成简报（等待当前节点进一步执行或人类决策）'}
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                <div className="rounded-[var(--radius-lg)] border-2 border-[var(--status-warning)]/70 bg-[var(--status-warning-soft)] p-4 shadow-[var(--shadow-panel)]">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[var(--status-warning)]">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    需要人工介入决策（HITL 审批点）
                  </div>
                  <span className="rounded bg-[var(--bg-canvas)]/70 px-2 py-0.5 font-mono text-[10px] text-[var(--status-warning)]">
                    WAITING_HUMAN
                  </span>
                </div>

                {activeRun.humanPrompt && (
                  <p className="mt-2 rounded-[var(--radius-sm)] bg-[var(--bg-canvas)]/75 px-3 py-2 text-xs leading-relaxed text-[var(--text-primary)]">
                    {activeRun.humanPrompt}
                  </p>
                )}

                <div className="mt-3 space-y-2.5">
                  <textarea
                    rows={2}
                    value={hitlFeedback}
                    onChange={(e) => setHitlFeedback(e.target.value)}
                    placeholder="输入重试指令或终止原因（可选）"
                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--status-warning)]"
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-[var(--text-secondary)]">
                        重新执行时更换 Agent（可选）
                      </span>
                      <select
                        value={hitlNextAgentId}
                        onChange={(e) => setHitlNextAgentId(e.target.value)}
                        className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-xs text-[var(--text-primary)] outline-none"
                      >
                          <option value="">使用当前步骤的 Agent</option>
                        {enabledAgents.map((ag) => (
                          <option key={ag.id} value={ag.id}>
                            {ag.name} ({ag.id})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={hitlSubmitting}
                        onClick={() => void handleHitlAction('approve')}
                        className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--status-success)] px-3 py-1.5 text-xs font-semibold text-black transition hover:brightness-110 disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" />
                        批准继续
                      </button>
                      <button
                        type="button"
                        disabled={hitlSubmitting}
                        onClick={() => void handleHitlAction('reject')}
                        className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--status-danger)] px-3 py-1.5 text-xs font-semibold text-white transition hover:brightness-110 disabled:opacity-50"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        终止任务
                      </button>
                      <button
                        type="button"
                        disabled={hitlSubmitting}
                        onClick={() => void handleHitlAction('inject')}
                        className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--accent-primary)] bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
                      >
                        <Send className="h-3.5 w-3.5" />
                        {hitlFeedback.trim() ? '补充指令并重试' : '重新执行当前步骤'}
                      </button>
                    </div>
                    {hitlError && <p role="alert" className="text-xs text-[var(--status-danger)]">{hitlError}</p>}
                  </div>
                </div>
              </div>
              </div>
            )}

            <div ref={streamEndRef} />
          </>
        )}
      </div>
    </div>
  );
};

const ToggleSwitch: React.FC<{
  checked: boolean;
  onChange: (val: boolean) => void;
  label: string;
  hint: string;
}> = ({ checked, onChange, label, hint }) => (
  <label className="group relative flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition ${
        checked ? 'bg-[var(--accent-primary)]' : 'bg-[var(--bg-active)]'
      }`}
    >
      <span
        className={`inline-block h-3 w-3 transform rounded-full bg-white transition ${
          checked ? 'translate-x-3.5' : 'translate-x-0.5'
        }`}
      />
    </button>
    <span className="font-medium text-[var(--text-primary)]">{label}</span>
    <span
      title={hint}
      className="hidden rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] 2xl:inline"
    >
      {hint}
    </span>
  </label>
);

const StepRoleBadge: React.FC<{
  step?: StepExecution;
  roles: RolePreset[];
  meta?: Record<string, unknown>;
}> = ({ step, roles, meta }) => {
  const metaRoleId = typeof meta?.roleId === 'string' ? meta.roleId : undefined;
  const roleId = step?.roleId || metaRoleId;
  const matched = roleId ? roles.find((r) => r.id === roleId) : undefined;
  const icon =
    step?.roleIcon ||
    (typeof meta?.roleIcon === 'string' ? meta.roleIcon : undefined) ||
    matched?.icon;
  const name =
    step?.roleName ||
    (typeof meta?.roleName === 'string' ? meta.roleName : undefined) ||
    matched?.name;

  if (!icon && !name) return null;

  return (
    <span className="inline-flex items-center gap-1 rounded bg-[var(--accent-primary-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-primary)]">
      {icon && <span>{icon}</span>}
      {name && <span>{name}</span>}
    </span>
  );
};

const StepBriefCard: React.FC<{
  step: StepExecution;
  agents: AgentConfig[];
  roles: RolePreset[];
}> = ({ step, agents, roles }) => {
  const visual = getAgentVisual(step.agentId, agents);
  const statusMeta = STEP_STATUS_META[step.status];

  return (
    <div
      className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 text-xs"
      style={{ borderLeftWidth: '3px', borderLeftColor: visual.color }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="font-semibold text-[var(--text-primary)]">{step.name}</span>
          <span className="text-[11px] font-medium" style={{ color: visual.color }}>
            {visual.label}
          </span>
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

      {(step.requestedModel || step.actualModel || step.partnerModel || step.partnerActualModel) && (
        <div className="mt-2 text-[11px] text-[var(--text-secondary)]">
          {(step.requestedModel || step.actualModel) && (
            <div>指定 {step.requestedModel ?? '默认'} · 实际 {step.actualModel ?? '未回报'}</div>
          )}
          {(step.partnerModel || step.partnerActualModel) && (
            <div>对端指定 {step.partnerModel ?? '默认'} · 实际 {step.partnerActualModel ?? '未回报'}</div>
          )}
        </div>
      )}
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
    </div>
  );
};

const EventRow: React.FC<{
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
    <div
      className="rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3.5"
      style={{ borderLeftWidth: '3px', borderLeftColor: visual.color }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="flex h-5 w-5 items-center justify-center rounded text-[10px] font-bold text-white"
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

      <div className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-[var(--text-primary)]">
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
