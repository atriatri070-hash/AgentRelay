import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Compass,
  ExternalLink,
  GitBranch,
  Layers,
  Loader2,
  MessagesSquare,
  Pause,
  Play,
  RotateCcw,
  Send,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AgentConfig,
  AgentEvent,
  AgentEventType,
  CodexReasoningEffort,
  ContextMode,
  CreateRunRequest,
  DiscussionRoom,
  DiscussionRoomSummary,
  DiscussionSource,
  DiscussionTaskDraft,
  PipelineStepDef,
  PipelineTemplate,
  PreflightStepResolution,
  ResumeRunRequest,
  RolePreset,
  RunMode,
  RunPreflightResponse,
  RunRecord,
} from '@agent-relay/shared';
import {
  computeRunTelemetrySummary,
  type ModelFallbackPolicy,
  type SessionResumeFallbackPolicy,
} from '@agent-relay/shared';
import { formatTime, getAgentVisual } from '../utils/agentStyle';
import { apiClient } from '../api/client';
import { CustomSelect } from './ui/Select';
import { RoleIcon } from './ui/RoleIcon';
import { EventRow } from './mission/EventRow';
import { ModelInput, StepRoleBadge, ToggleSwitch } from './mission/MissionWidgets';
import { PipelineStepEditor } from './mission/PipelineStepEditor';
import { PreflightPanel } from './mission/PreflightPanel';
import { StepBriefCard } from './mission/StepBriefCard';
import {
  areStepsEqual,
  cloneSteps,
  formatDuration,
  formatUsageLabel,
  normalizeStepForSubmit,
  sanitizeReviewTargets,
} from './mission/missionUtils';

export type MissionSeed =
  | { id: number; kind: 'blank' }
  | { id: number; kind: 'plan'; text: string }
  | { id: number; kind: 'discussion'; draft: DiscussionTaskDraft };

interface MissionControlProps {
  agents: AgentConfig[];
  roles: RolePreset[];
  pipelines: PipelineTemplate[];
  discussions: DiscussionRoomSummary[];
  activeRun: RunRecord | null;
  workspacePath?: string;
  launcherExpanded: boolean;
  focusPromptSignal?: number;
  missionSeed?: MissionSeed | null;
  onConsumeMissionSeed?: () => void;
  onToggleLauncher: (open: boolean) => void;
  onCloseRun?: () => void;
  onLaunchRun: (payload: CreateRunRequest) => Promise<RunRecord>;
  onResumeRun: (runId: string, payload: ResumeRunRequest) => Promise<RunRecord>;
  onDiscussRun: (
    runId: string,
    payload?: { roomId?: string; question?: string },
  ) => Promise<DiscussionRoom>;
  onJumpToDiscussion: (roomId: string) => void;
  onSavePipeline?: (template: Omit<PipelineTemplate, 'builtin'>) => Promise<PipelineTemplate>;
  onDeletePipeline?: (id: string) => Promise<void>;
}

export const MissionControl: React.FC<MissionControlProps> = ({
  agents,
  roles,
  pipelines,
  discussions,
  activeRun,
  workspacePath,
  launcherExpanded,
  focusPromptSignal = 0,
  missionSeed = null,
  onConsumeMissionSeed,
  onToggleLauncher,
  onCloseRun,
  onLaunchRun,
  onResumeRun,
  onDiscussRun,
  onJumpToDiscussion,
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
  const [codexReasoningEffort, setCodexReasoningEffort] = useState<CodexReasoningEffort | ''>('');
  const [modelFallbackPolicy, setModelFallbackPolicy] = useState<ModelFallbackPolicy>('strict');
  const [resumeFallbackPolicy, setResumeFallbackPolicy] = useState<SessionResumeFallbackPolicy>('pause_on_fail');
  const [maxHops, setMaxHops] = useState<number>(6);
  const [autoApprove, setAutoApprove] = useState<boolean>(true);
  const [simulationMode, setSimulationMode] = useState<boolean>(false);
  const [contextMode, setContextMode] = useState<ContextMode>('standard');
  const [advancedOptionsOpen, setAdvancedOptionsOpen] = useState<boolean>(false);
  const [prompt, setPrompt] = useState<string>('');
  const [pendingDiscussionSource, setPendingDiscussionSource] = useState<DiscussionSource | null>(null);
  const [pendingDiscussionWarning, setPendingDiscussionWarning] = useState<string | null>(null);
  const [aiPlannedSteps, setAiPlannedSteps] = useState<PipelineStepDef[] | null>(null);
  const [usingAiSteps, setUsingAiSteps] = useState<boolean>(() =>
    Boolean(missionSeed?.kind === 'discussion' && missionSeed.draft.steps?.length),
  );
  const [launching, setLaunching] = useState<boolean>(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [preflight, setPreflight] = useState<RunPreflightResponse | null>(null);
  const [preflightLoading, setPreflightLoading] = useState<boolean>(false);
  const [preflightError, setPreflightError] = useState<string | null>(null);
  const [preflightResolutions, setPreflightResolutions] = useState<Record<string, PreflightStepResolution>>({});
  const [preflightRefreshTick, setPreflightRefreshTick] = useState<number>(0);

  const [discussModalOpen, setDiscussModalOpen] = useState<boolean>(false);
  const [discussRoomId, setDiscussRoomId] = useState<string>('');
  const [discussQuestion, setDiscussQuestion] = useState<string>('');
  const [discussSubmitting, setDiscussSubmitting] = useState<boolean>(false);
  const [discussError, setDiscussError] = useState<string | null>(null);

  const [eventFilter, setEventFilter] = useState<'all' | AgentEventType>('all');
  const [runDetailTab, setRunDetailTab] = useState<'overview' | 'logs'>('overview');
  const [earlierLog, setEarlierLog] = useState<{ runId: string; events: AgentEvent[]; before?: number }>();
  const [logLoading, setLogLoading] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);
  const [hitlFeedback, setHitlFeedback] = useState<string>('');
  const [hitlNextAgentId, setHitlNextAgentId] = useState<string>('');
  const [hitlSubmitting, setHitlSubmitting] = useState<boolean>(false);
  const [hitlError, setHitlError] = useState<string | null>(null);
  const [viewerFile, setViewerFile] = useState<{ relPath: string; content: string; loading?: boolean; error?: string } | null>(null);

  const openHubFilePreview = async (relPath: string) => {
    setViewerFile({ relPath, content: '', loading: true });
    try {
      const res = await apiClient.getHubFile(relPath);
      setViewerFile({ relPath: res.relPath, content: res.content, loading: false });
    } catch (err) {
      setViewerFile({
        relPath,
        content: '',
        loading: false,
        error: err instanceof Error ? err.message : '读取交接原文失败',
      });
    }
  };

  const streamEndRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const prevWorkspacePathRef = useRef<string | undefined>(workspacePath);

  useEffect(() => {
    if (focusPromptSignal <= 0) return;
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    window.requestAnimationFrame(() => {
      promptTextareaRef.current?.focus();
    });
  }, [focusPromptSignal]);

  useEffect(() => {
    if (!missionSeed) return;
    setLaunchError(null);
    setPreflightResolutions({});
    setExpandedInstructions({});
    if (missionSeed.kind === 'blank') {
      setPendingDiscussionSource(null);
      setPendingDiscussionWarning(null);
      setAiPlannedSteps(null);
      setUsingAiSteps(false);
      onConsumeMissionSeed?.();
      return;
    }
    if (missionSeed.kind === 'plan') {
      setPendingDiscussionSource(null);
      setPendingDiscussionWarning(null);
      setAiPlannedSteps(null);
      setUsingAiSteps(false);
      setPrompt(missionSeed.text);
      onConsumeMissionSeed?.();
      return;
    }
    const { draft } = missionSeed;
    setPrompt(draft.prompt);
    setPendingDiscussionSource(draft.source);
    setPendingDiscussionWarning(draft.warning ?? null);
    if (draft.steps && draft.steps.length > 0) {
      const cloned = cloneSteps(draft.steps);
      setMode('pipeline');
      setAiPlannedSteps(cloned);
      setUsingAiSteps(true);
      setSelectedPipelineId('');
      setDraftSteps(cloned);
    } else {
      setAiPlannedSteps(null);
      setUsingAiSteps(false);
    }
    onConsumeMissionSeed?.();
  }, [missionSeed, onConsumeMissionSeed]);

  useEffect(() => {
    if (prevWorkspacePathRef.current === workspacePath) return;
    prevWorkspacePathRef.current = workspacePath;
    setPendingDiscussionSource(null);
    setPendingDiscussionWarning(null);
    setAiPlannedSteps(null);
    setUsingAiSteps(false);
    setDiscussModalOpen(false);
  }, [workspacePath]);

  useEffect(() => {
    setDiscussModalOpen(false);
    setDiscussError(null);
  }, [activeRun?.id]);

  const selectedPipeline = useMemo(
    () => (usingAiSteps ? null : pipelines.find((p) => p.id === selectedPipelineId) ?? null),
    [pipelines, selectedPipelineId, usingAiSteps],
  );

  useEffect(() => {
    if (
      pipelines.length === 0 ||
      usingAiSteps ||
      (missionSeed?.kind === 'discussion' && Boolean(missionSeed.draft.steps?.length))
    ) {
      return;
    }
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
  }, [pipelines, selectedPipelineId, selectedPipeline, draftSteps.length, usingAiSteps, missionSeed]);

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
    setUsingAiSteps(false);
    setSelectedPipelineId(pipelineId);
    const tpl = pipelines.find((p) => p.id === pipelineId);
    setDraftSteps(tpl ? cloneSteps(tpl.steps) : []);
    setPreflightResolutions({});
    setExpandedInstructions({});
    setSaveTemplateOpen(false);
    setTemplateError(null);
    setLaunchError(null);
  };

  const handleSelectAiSteps = () => {
    if (!aiPlannedSteps || aiPlannedSteps.length === 0) return;
    setUsingAiSteps(true);
    setSelectedPipelineId('');
    setDraftSteps(cloneSteps(aiPlannedSteps));
    setPreflightResolutions({});
    setExpandedInstructions({});
    setSaveTemplateOpen(false);
    setTemplateError(null);
    setLaunchError(null);
  };

  const handleResetFormation = () => {
    if (usingAiSteps && aiPlannedSteps) {
      setDraftSteps(cloneSteps(aiPlannedSteps));
      setPreflightResolutions({});
      setExpandedInstructions({});
      setLaunchError(null);
      return;
    }
    if (!selectedPipeline) return;
    setDraftSteps(cloneSteps(selectedPipeline.steps));
    setPreflightResolutions({});
    setExpandedInstructions({});
    setLaunchError(null);
  };

  const isDraftModified = useMemo(() => {
    if (usingAiSteps) return draftSteps.length > 0;
    if (!selectedPipeline) return draftSteps.length > 0;
    return !areStepsEqual(
      draftSteps.map(normalizeStepForSubmit),
      selectedPipeline.steps.map(normalizeStepForSubmit),
    );
  }, [draftSteps, selectedPipeline, usingAiSteps]);

  useEffect(() => {
    if (!launcherExpanded) return;
    if (mode === 'pipeline' && draftSteps.length === 0) return;
    let cancelled = false;
    setPreflightLoading(true);
    setPreflightError(null);
    const timer = window.setTimeout(() => {
      const normalizedDraft = mode === 'pipeline'
        ? sanitizeReviewTargets(draftSteps).map(normalizeStepForSubmit)
        : [];
      const activeResolutions = Object.values(preflightResolutions).filter(
        (r) => r.action === 'skip' || r.action === 'substitute',
      );
      void apiClient
        .preflightRun({
          mode,
          pipelineId: mode === 'pipeline' && !usingAiSteps ? selectedPipelineId || undefined : undefined,
          customSteps: mode === 'pipeline' && (usingAiSteps || isDraftModified) ? normalizedDraft : undefined,
          preflightResolutions: activeResolutions.length > 0 ? activeResolutions : undefined,
          entryAgentId: mode === 'dynamic' ? entryAgentId : undefined,
          entryRoleId: mode === 'dynamic' && entryRoleId ? entryRoleId : undefined,
          entryModel: mode === 'dynamic' ? entryModel.trim() || undefined : undefined,
          codexReasoningEffort: mode === 'dynamic' && codexReasoningEffort ? codexReasoningEffort : undefined,
          modelFallbackPolicy,
          resumeFallbackPolicy,
          prompt: prompt.trim() || 'preflight',
          workspacePath,
          simulationMode,
          autoApprove,
        })
        .then((res) => {
          if (!cancelled) setPreflight(res);
        })
        .catch((err) => {
          if (!cancelled) {
            setPreflight(null);
            setPreflightError(err instanceof Error ? err.message : '发车预检失败');
          }
        })
        .finally(() => {
          if (!cancelled) setPreflightLoading(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    launcherExpanded,
    mode,
    selectedPipelineId,
    usingAiSteps,
    draftSteps,
    isDraftModified,
    preflightResolutions,
    entryAgentId,
    entryRoleId,
    entryModel,
    codexReasoningEffort,
    modelFallbackPolicy,
    resumeFallbackPolicy,
    workspacePath,
    simulationMode,
    autoApprove,
    agents,
    preflightRefreshTick,
  ]);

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
    if (preflightLoading || !preflight || !preflight.canLaunch) {
      setLaunchError(
        preflightLoading
          ? '发车预检尚未完成，请稍候再发起任务'
          : preflightError || '请先完成发车预检并解决阻塞项后再发起任务',
      );
      return;
    }
    setLaunching(true);
    setLaunchError(null);
    try {
      const normalizedDraft = mode === 'pipeline'
        ? sanitizeReviewTargets(draftSteps).map(normalizeStepForSubmit)
        : [];
      const activeResolutions = Object.values(preflightResolutions).filter(
        (r) => r.action === 'skip' || r.action === 'substitute',
      );
      await onLaunchRun({
        mode,
        pipelineId: mode === 'pipeline' && !usingAiSteps ? selectedPipelineId || undefined : undefined,
        customSteps: mode === 'pipeline' && (usingAiSteps || isDraftModified) ? normalizedDraft : undefined,
        preflightResolutions: activeResolutions.length > 0 ? activeResolutions : undefined,
        preflightFingerprint: preflight?.configFingerprint,
        discussionSource: pendingDiscussionSource ?? undefined,
        entryAgentId: mode === 'dynamic' ? entryAgentId : undefined,
        entryRoleId: mode === 'dynamic' && entryRoleId ? entryRoleId : undefined,
        entryModel: mode === 'dynamic' ? entryModel.trim() || undefined : undefined,
        codexReasoningEffort: mode === 'dynamic' && codexReasoningEffort ? codexReasoningEffort : undefined,
        modelFallbackPolicy,
        resumeFallbackPolicy,
        contextMode,
        maxHops: mode === 'dynamic' ? maxHops : undefined,
        prompt: prompt.trim(),
        workspacePath,
        simulationMode,
        autoApprove,
      });
      setPrompt('');
      setPendingDiscussionSource(null);
      setPendingDiscussionWarning(null);
      setAiPlannedSteps(null);
      setUsingAiSteps(false);
      setEntryModel('');
      setPreflightResolutions({});
      onToggleLauncher(false);
    } catch (err) {
      setLaunchError(err instanceof Error ? err.message : '发起任务失败');
    } finally {
      setLaunching(false);
    }
  };

  const openDiscussModal = () => {
    if (!activeRun) return;
    const sourceRoomId = activeRun.discussionSource?.roomId;
    const defaultRoomId =
      sourceRoomId && discussions.some((d) => d.id === sourceRoomId) ? sourceRoomId : '';
    setDiscussRoomId(defaultRoomId);
    setDiscussQuestion('');
    setDiscussError(null);
    setDiscussModalOpen(true);
  };

  const handleConfirmDiscussRun = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeRun || discussSubmitting) return;
    setDiscussSubmitting(true);
    setDiscussError(null);
    try {
      await onDiscussRun(activeRun.id, {
        roomId: discussRoomId || undefined,
        question: discussQuestion.trim() || undefined,
      });
      setDiscussModalOpen(false);
    } catch (err) {
      setDiscussError(err instanceof Error ? err.message : '转交圆桌失败');
    } finally {
      setDiscussSubmitting(false);
    }
  };

  const linkedDiscussionsForActiveRun = useMemo(() => {
    if (!activeRun) return [] as Array<{ roomId: string; title: string; isSource: boolean; hasOpenLink: boolean }>;
    const map = new Map<string, { roomId: string; title: string; isSource: boolean; hasOpenLink: boolean }>();
    if (activeRun.discussionSource) {
      const matched = discussions.find((d) => d.id === activeRun.discussionSource?.roomId);
      map.set(activeRun.discussionSource.roomId, {
        roomId: activeRun.discussionSource.roomId,
        title: matched?.title || activeRun.discussionSource.title,
        isSource: true,
        hasOpenLink: Boolean(
          matched?.links?.some((l) => l.runId === activeRun.id && l.status === 'open'),
        ),
      });
    }
    for (const room of discussions) {
      const runLinks = room.links?.filter((l) => l.runId === activeRun.id) ?? [];
      if (runLinks.length === 0) continue;
      const existing = map.get(room.id);
      const hasOpenLink = runLinks.some((l) => l.status === 'open');
      map.set(room.id, {
        roomId: room.id,
        title: room.title,
        isSource: existing?.isSource ?? false,
        hasOpenLink: (existing?.hasOpenLink ?? false) || hasOpenLink,
      });
    }
    return [...map.values()];
  }, [activeRun, discussions]);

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
  const reconnectEvents = useMemo(() => logEvents.filter((ev) => ev.type === 'reconnect'), [logEvents]);
  const filteredEvents = eventFilter === 'all' ? logEvents : logEvents.filter((ev) => ev.type === eventFilter);
  const canLoadEarlier = earlier ? earlier.before !== undefined : activeRun?.hasEarlierEvents;
  const runTelemetry = useMemo(
    () => (activeRun ? activeRun.telemetrySummary ?? computeRunTelemetrySummary(activeRun) : null),
    [activeRun],
  );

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

  const hasCustomAdvancedOptions =
    simulationMode ||
    resumeFallbackPolicy !== 'pause_on_fail' ||
    modelFallbackPolicy !== 'strict';

  return (
    <div ref={scrollContainerRef} className="flex h-full flex-col overflow-y-auto bg-[var(--bg-canvas)]">
      {/* 可折叠任务发起台 */}
      <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
        <button
          type="button"
          onClick={() => onToggleLauncher(!launcherExpanded)}
          className="flex w-full items-center justify-between px-6 py-2.5 text-left transition hover:bg-[var(--bg-hover)]/40"
        >
          <div className="flex min-w-0 items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
            <span>发起任务</span>
            {!launcherExpanded && activeRun && (
              <span className="ml-2 truncate font-normal text-[var(--text-muted)]">
                {activeRun.pipelineName} · {activeRun.prompt.slice(0, 48)}
                {activeRun.codexModel && ` · ${activeRun.codexModel}`}
              </span>
            )}
          </div>
          <span className="flex shrink-0 items-center gap-1 text-[11px] text-[var(--text-muted)]">
            {launcherExpanded ? '收起' : '展开'}
            {launcherExpanded ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </span>
        </button>

        {launcherExpanded && (
          <form onSubmit={handleLaunch} className="space-y-4 border-t border-[var(--border-subtle)] px-6 py-4">
            {/* 模式切换 + 高频开关 + 高级选项折叠按钮 */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-0.5">
                <button
                  type="button"
                  onClick={() => setMode('pipeline')}
                  className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                    mode === 'pipeline'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-card)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Layers className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                  预设流水线
                </button>
                <button
                  type="button"
                  onClick={() => setMode('dynamic')}
                  className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                    mode === 'dynamic'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-card)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <GitBranch className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                  单成员 / 动态委派
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-4">
                <ToggleSwitch
                  checked={autoApprove}
                  onChange={setAutoApprove}
                  label="自动交棒"
                  hint="关闭后，每个步骤完成时都需要人工审批"
                />
                <ToggleSwitch
                  checked={contextMode === 'lightweight'}
                  onChange={(next) => setContextMode(next ? 'lightweight' : 'standard')}
                  label="轻量上下文"
                  hint="仅发用户指令、本步指令与必要约束（适合简单问答）；含审查或门禁的步骤仍保留必需上下文"
                />
                <button
                  type="button"
                  onClick={() => setAdvancedOptionsOpen((v) => !v)}
                  className={`inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs transition ${
                    advancedOptionsOpen || hasCustomAdvancedOptions
                      ? 'border-[var(--accent-primary)]/40 bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                      : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <SlidersHorizontal className="h-3 w-3" />
                  <span>高级选项</span>
                  {hasCustomAdvancedOptions && (
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-primary)]" />
                  )}
                </button>
              </div>
            </div>

            {advancedOptionsOpen && (
              <div className="flex flex-wrap items-center gap-4 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
                <ToggleSwitch
                  checked={simulationMode}
                  onChange={setSimulationMode}
                  label="演练模式"
                  hint="不调用真实外部 CLI，本地模拟多轮流转与审批流程"
                />

                <div className="flex items-center gap-2">
                  <span className="shrink-0">续接失败策略</span>
                  <div className="w-44">
                    <CustomSelect
                      ariaLabel="续接失败策略"
                      value={resumeFallbackPolicy}
                      onChange={(next) => setResumeFallbackPolicy(next as SessionResumeFallbackPolicy)}
                      options={[
                        { value: 'pause_on_fail', label: '暂停等待确认（推荐）' },
                        { value: 'fallback_fresh', label: '自动带交接新开会话' },
                      ]}
                    />
                  </div>
                </div>

                {enabledAgents.some((agent) => agent.driver === 'standby-bridge') && (
                  <div className="flex items-center gap-2">
                    <span className="shrink-0">桌面待命模型</span>
                    <div className="w-48">
                      <CustomSelect
                        ariaLabel="桌面待命模型"
                        value={modelFallbackPolicy}
                        onChange={(next) => setModelFallbackPolicy(next as ModelFallbackPolicy)}
                        options={[
                          { value: 'strict', label: '仅派给指定模型' },
                          { value: 'fallback_same_agent', label: '允许同 Agent 其它模型接棒' },
                        ]}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 来自圆桌的来源与警告条（普通任务不展示、不继承） */}
            {(pendingDiscussionSource || pendingDiscussionWarning) && (
              <div className="space-y-2">
                {pendingDiscussionSource && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--accent-primary)]/40 bg-[var(--accent-primary-soft)] px-3 py-2 text-xs">
                    <div className="flex min-w-0 flex-wrap items-center gap-2 text-[var(--text-primary)]">
                      <MessagesSquare className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                      <span className="font-medium">来源圆桌：{pendingDiscussionSource.title}</span>
                      <span className="font-mono text-[10px] text-[var(--text-muted)]">
                        {pendingDiscussionSource.messageIds.length} 条消息 · 版本 {pendingDiscussionSource.revision}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onJumpToDiscussion(pendingDiscussionSource.roomId)}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent-primary)] hover:underline"
                      >
                        <ExternalLink className="h-3 w-3" />
                        返回原圆桌
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPendingDiscussionSource(null);
                          setPendingDiscussionWarning(null);
                        }}
                        title="清除圆桌来源关联（按普通任务创建）"
                        className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] transition hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                      >
                        <X className="h-3 w-3" />
                        清除来源
                      </button>
                    </div>
                  </div>
                )}
                {pendingDiscussionWarning && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--status-warning)]/45 bg-[var(--status-warning-soft)] px-3 py-2 text-xs text-[var(--status-warning)]"
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="leading-relaxed">{pendingDiscussionWarning}</span>
                  </div>
                )}
              </div>
            )}

            {/* 预设流水线卡片选择 + 本轮可视化步骤编辑器 */}
            {mode === 'pipeline' ? (
              <div className="space-y-3">
                <div className="grid grid-cols-1 gap-2 @xl:grid-cols-3">
                  {aiPlannedSteps && aiPlannedSteps.length > 0 && (
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={handleSelectAiSteps}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleSelectAiSteps();
                        }
                      }}
                      className={`flex cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-md)] border px-3.5 py-2.5 text-left shadow-[var(--shadow-card)] transition ${
                        usingAiSteps
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-xs font-semibold text-[var(--text-primary)]">
                        <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                        <span className="truncate">AI 规划步骤</span>
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="font-mono text-[11px] text-[var(--text-muted)]">
                          {usingAiSteps ? draftSteps.length : aiPlannedSteps.length} 步
                        </span>
                        {usingAiSteps && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                        )}
                      </div>
                    </div>
                  )}
                  {pipelines.map((tpl) => {
                    const selected = !usingAiSteps && tpl.id === selectedPipelineId;
                    const stepCount = selected && draftSteps.length > 0 ? draftSteps.length : tpl.steps.length;
                    return (
                      <div
                        key={tpl.id}
                        role="button"
                        tabIndex={0}
                        title={tpl.description || undefined}
                        onClick={() => handleSelectPipeline(tpl.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleSelectPipeline(tpl.id);
                          }
                        }}
                        className={`flex cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-md)] border px-3.5 py-2.5 text-left shadow-[var(--shadow-card)] transition ${
                          selected
                            ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                          {tpl.name}
                        </span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className="font-mono text-[11px] text-[var(--text-muted)]">
                            {stepCount} 步
                          </span>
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
                    );
                  })}
                </div>

                {/* 本轮 Agent、模型与角色（可视化步骤编辑器） */}
                {draftSteps.length > 0 && (
                  <PipelineStepEditor
                    steps={draftSteps}
                    agents={agents}
                    roles={roles}
                    isModified={isDraftModified}
                    expandedInstructions={expandedInstructions}
                    onToggleInstruction={(stepId) =>
                      setExpandedInstructions((prev) => ({ ...prev, [stepId]: !prev[stepId] }))
                    }
                    onUpdateStep={updateDraftStep}
                    onMoveStep={moveDraftStep}
                    onRemoveStep={removeDraftStep}
                    onAddStep={addDraftStep}
                    onReset={handleResetFormation}
                    saveTemplate={{
                      open: saveTemplateOpen,
                      name: templateNameDraft,
                      description: templateDescDraft,
                      saving: savingTemplate,
                      error: templateError,
                      onToggle: handleOpenSaveTemplate,
                      onNameChange: setTemplateNameDraft,
                      onDescriptionChange: setTemplateDescDraft,
                      onSave: handleSaveTemplate,
                      onCancel: () => {
                        setSaveTemplateOpen(false);
                        setTemplateError(null);
                      },
                    }}
                  />
                )}
              </div>
            ) : (
              /* AI 动态委派设置 */
              <div className="grid grid-cols-1 gap-3 rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-elevated)] p-3.5 @2xl:grid-cols-2">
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

                  <div className="space-y-2.5">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                        首棒角色帽子
                      </label>
                      <CustomSelect
                        ariaLabel="首棒角色帽子"
                        value={entryRoleId}
                        onChange={setEntryRoleId}
                        options={[
                          {
                            value: '',
                            label: entryAgentDefaultRole
                              ? `跟随默认（${entryAgentDefaultRole.name}）`
                              : '跟随 Agent 默认角色',
                            icon: entryAgentDefaultRole ? (
                              <RoleIcon
                                icon={entryAgentDefaultRole.icon}
                                roleId={entryAgentDefaultRole.id}
                                className="h-3.5 w-3.5 opacity-80"
                              />
                            ) : undefined,
                          },
                          ...roles.map((r) => ({
                            value: r.id,
                            label: r.name,
                            icon: (
                              <RoleIcon
                                icon={r.icon}
                                roleId={r.id}
                                className="h-3.5 w-3.5 opacity-80"
                              />
                            ),
                            sublabel: r.summary || undefined,
                          })),
                        ]}
                      />
                    </div>
                    <ModelInput agent={agents.find((item) => item.id === entryAgentId)} label="首棒模型"
                      value={entryModel} onChange={setEntryModel} />
                    {agents.some((a) => a.enabled && a.driver === 'codex-cli') && (
                      <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                          Codex 思考强度（本任务）
                        </label>
                        <CustomSelect
                          ariaLabel="Codex 本任务思考强度"
                          value={codexReasoningEffort}
                          onChange={(next) => setCodexReasoningEffort(next as CodexReasoningEffort | '')}
                          options={[
                            { value: '', label: '跟随 Codex 默认配置' },
                            { value: 'low', label: 'Low' },
                            { value: 'medium', label: 'Medium' },
                            { value: 'high', label: 'High' },
                            { value: 'xhigh', label: 'XHigh' },
                          ]}
                        />
                      </div>
                    )}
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
              <div className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)] px-3 py-2 text-xs text-[var(--status-warning)]">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>
                  提示：步骤{' '}
                  {disabledDraftAgents.map((w) => `「${w.stepName}」(${w.agentName})`).join('、')}{' '}
                  当前未启用，建议切换为已启用 Agent 或删除该步骤。
                </span>
              </div>
            )}

            {/* 发车预检（精简异常优先模式） */}
            <PreflightPanel
              preflight={preflight}
              loading={preflightLoading}
              error={preflightError}
              simulationMode={simulationMode}
              agents={agents}
              resolutions={preflightResolutions}
              onChangeResolutions={setPreflightResolutions}
              onRefresh={() => setPreflightRefreshTick((t) => t + 1)}
            />

            {/* Claude 风格任务输入卡 */}
            <div className="rounded-[var(--radius-lg)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3 shadow-[var(--shadow-card)] transition focus-within:border-[var(--border-focus)]">
              <textarea
                ref={promptTextareaRef}
                rows={2}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="输入开发、重构或审查需求，例如：为认证模块补齐 JWT 刷新接口与单元测试，并由 Codex 逐行审查安全边界…"
                className="w-full resize-none bg-transparent px-1 py-0.5 text-[13px] leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-disabled)]"
              />
              <div className="mt-2 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
                <span className="text-[11px] text-[var(--text-muted)]">
                  {contextMode === 'lightweight' ? '轻量上下文模式' : '标准上下文模式'}
                  {simulationMode ? ' · 演练模式' : ''}
                </span>
                <button
                  type="submit"
                  disabled={launching || preflightLoading || !preflight || !preflight.canLaunch}
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-4 py-1.5 text-xs font-medium text-white transition hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  {launching ? '启动中…' : preflightLoading ? '预检中…' : '发起任务'}
                </button>
              </div>
            </div>

            {launchError && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)]/40 bg-[var(--status-danger-soft)] px-3 py-2 text-xs text-[var(--status-danger)]">
                <span>{launchError}</span>
                {launchError.includes('预检') && (
                  <button
                    type="button"
                    onClick={() => {
                      setLaunchError(null);
                      setPreflightRefreshTick((t) => t + 1);
                    }}
                    className="rounded border border-[var(--status-danger)]/40 bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)]"
                  >
                    立即刷新预检
                  </button>
                )}
              </div>
            )}
          </form>
        )}
      </div>

      {/* 任务执行详情（总览卡 + 原地双 Tab：步骤概览 / 原始日志 + 人工介入审批卡） */}
      {(activeRun || !launcherExpanded) && (
      <div className="flex-1 space-y-3 px-5 py-4">
        {!activeRun ? (
          <div className="flex min-h-[240px] flex-col items-center justify-center py-12 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--bg-elevated)] text-[var(--accent-primary)]">
              <Bot className="h-6 w-6" />
            </div>
            <h3 className="mt-3 text-sm font-semibold text-[var(--text-primary)]">
              控制塔已就绪，等待发起新任务
            </h3>
            <p className="mt-1 max-w-md text-xs leading-relaxed text-[var(--text-muted)]">
              点击上方「+ 新任务」或展开「发起任务」即可开始；历史运行记录可随时在左上角下拉框切换查看。
            </p>
          </div>
        ) : (
          <>
            {/* 任务指令头卡片 + 任务级调用与用量统计 */}
            <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono">RUN #{activeRun.id}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      runTelemetry?.usage.coverage === 'historical'
                        ? 'bg-[var(--bg-active)] text-[var(--text-secondary)]'
                        : activeRun.simulationMode
                          ? 'bg-[var(--status-info-soft)] text-[var(--status-info)]'
                          : 'bg-[var(--status-success-soft)] text-[var(--status-success)]'
                    }`}
                  >
                    {runTelemetry?.usage.coverage === 'historical'
                      ? '历史记录（缺统计）'
                      : activeRun.simulationMode
                        ? '演练运行'
                        : '真实运行'}
                  </span>
                  <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                    任务级统计（套餐余额见账户面板）
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span>{formatTime(activeRun.createdAt)}</span>
                  {onCloseRun && (
                    <button
                      type="button"
                      onClick={onCloseRun}
                      title="关闭当前任务详情（可在左上角历史下拉框随时重新打开）"
                      className="inline-flex items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                    >
                      <XCircle className="h-3 w-3" />
                      关闭
                    </button>
                  )}
                </div>
              </div>
              <div className="mt-1.5 text-xs leading-relaxed text-[var(--text-primary)]">
                <span className="mr-2 rounded bg-[var(--accent-primary-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-primary)]">
                  任务目标
                </span>
                {activeRun.prompt}
              </div>

              {linkedDiscussionsForActiveRun.length > 0 && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="text-[var(--text-muted)]">关联圆桌:</span>
                  {linkedDiscussionsForActiveRun.map((item) => (
                    <button
                      key={item.roomId}
                      type="button"
                      onClick={() => onJumpToDiscussion(item.roomId)}
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 transition hover:brightness-105 ${
                        item.hasOpenLink
                          ? 'border-[var(--status-warning)]/45 bg-[var(--status-warning-soft)] font-medium text-[var(--status-warning)]'
                          : 'border-[var(--accent-primary)]/35 bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                      }`}
                    >
                      <MessagesSquare className="h-3 w-3" />
                      <span className="max-w-[200px] truncate">{item.title}</span>
                      {item.isSource && (
                        <span className="text-[10px] opacity-80">来源</span>
                      )}
                      {item.hasOpenLink && (
                        <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-warning)]" />
                      )}
                      <ExternalLink className="h-2.5 w-2.5 opacity-75" />
                    </button>
                  ))}
                </div>
              )}

              {runTelemetry && (() => {
                const usageView = formatUsageLabel(runTelemetry.usage);
                const totalLogs = Math.max(runTelemetry.logEventCount, logEvents.length);
                return (
                  <div className="mt-3 grid grid-cols-2 gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-[11px] @3xl:grid-cols-4">
                    <div className="rounded bg-[var(--bg-elevated)]/70 px-2.5 py-1.5">
                      <div className="text-[10px] text-[var(--text-muted)]">真实 Agent 回合</div>
                      <div className="mt-0.5 font-mono text-xs font-semibold text-[var(--text-primary)]">
                        {runTelemetry.usage.coverage === 'historical'
                          ? '未知（历史记录）'
                          : activeRun.simulationMode
                            ? `0 真实 / ${runTelemetry.simulatedTurnCount} 演练`
                            : `${runTelemetry.realTurnCount} 个回合`}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setEventFilter(runTelemetry.reconnectCount > 0 ? 'reconnect' : 'all');
                        setRunDetailTab('logs');
                      }}
                      title="切换到原始日志标签页"
                      className="rounded bg-[var(--bg-elevated)]/70 px-2.5 py-1.5 text-left transition hover:bg-[var(--bg-hover)]"
                    >
                      <div className="text-[10px] text-[var(--text-muted)]">底层重连 / 原始日志</div>
                      <div className="mt-0.5 font-mono text-xs font-semibold text-[var(--text-primary)]">
                        {runTelemetry.reconnectCount} 次重连 · {totalLogs} 条日志
                      </div>
                    </button>

                    <div className="rounded bg-[var(--bg-elevated)]/70 px-2.5 py-1.5">
                      <div className="text-[10px] text-[var(--text-muted)]">累计执行耗时</div>
                      <div className="mt-0.5 font-mono text-xs font-semibold text-[var(--text-primary)]">
                        {formatDuration(runTelemetry.totalDurationMs)}
                      </div>
                    </div>

                    <div className="rounded bg-[var(--bg-elevated)]/70 px-2.5 py-1.5">
                      <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-muted)]">
                        <span>任务级用量</span>
                        <span
                          className={`rounded px-1 py-0.2 text-[9px] font-medium ${
                            usageView.tone === 'success'
                              ? 'bg-[var(--status-success-soft)] text-[var(--status-success)]'
                              : usageView.tone === 'warning'
                                ? 'bg-[var(--status-warning-soft)] text-[var(--status-warning)]'
                                : usageView.tone === 'info'
                                  ? 'bg-[var(--status-info-soft)] text-[var(--status-info)]'
                                  : 'bg-[var(--bg-active)] text-[var(--text-secondary)]'
                          }`}
                        >
                          {usageView.badge}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-primary)]" title={usageView.detail}>
                        {usageView.detail}
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* 任务详情原地切换 Tab：步骤概览 / 原始日志 */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setRunDetailTab('overview')}
                  className={`inline-flex items-center gap-1.5 rounded px-3 py-1 font-medium transition ${
                    runDetailTab === 'overview'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-card)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span>步骤概览</span>
                  <span className="font-mono text-[10px] text-[var(--text-muted)]">
                    {activeRun.steps.length}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setRunDetailTab('logs')}
                  className={`inline-flex items-center gap-1.5 rounded px-3 py-1 font-medium transition ${
                    runDetailTab === 'logs'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-card)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span>原始日志</span>
                  <span className="font-mono text-[10px] text-[var(--text-muted)]">
                    {Math.max(runTelemetry?.logEventCount ?? 0, logEvents.length)}
                  </span>
                </button>
              </div>
              {runDetailTab === 'logs' && (
                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                  匹配 {filteredEvents.length} / 已加载 {logEvents.length} 条
                </span>
              )}
            </div>

            {runDetailTab === 'overview' ? (
              <>
                {/* 步骤执行与帽子/行动简报概览卡片 */}
                {activeRun.steps.length > 0 && (
                  <div className="grid grid-cols-1 gap-2 @2xl:grid-cols-2">
                    {activeRun.steps.map((step) => (
                      <StepBriefCard
                        key={step.id}
                        step={step}
                        turns={(activeRun.turns ?? []).filter((t) => t.stepId === step.id)}
                        agents={agents}
                        roles={roles}
                        onOpenHubFile={(relPath) => void openHubFilePreview(relPath)}
                      />
                    ))}
                  </div>
                )}

                {viewerFile && (
                  <div className="rounded-[var(--radius-md)] border border-[var(--accent-primary)]/45 bg-[var(--bg-surface)] p-3.5 text-xs">
                    <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
                      <span className="truncate font-mono text-[11px] font-semibold text-[var(--accent-primary)]">
                        .agent-hub/{viewerFile.relPath}
                      </span>
                      <button
                        type="button"
                        onClick={() => setViewerFile(null)}
                        className="rounded border border-[var(--border-default)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        关闭原文
                      </button>
                    </div>
                    {viewerFile.loading ? (
                      <div className="py-4 text-center text-[var(--text-muted)]">正在加载完整交接原文…</div>
                    ) : viewerFile.error ? (
                      <div className="py-3 text-[var(--status-danger)]">{viewerFile.error}</div>
                    ) : (
                      <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded bg-[var(--bg-code)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--text-primary)]">
                        {viewerFile.content}
                      </pre>
                    )}
                  </div>
                )}
              </>
            ) : (
              /* 原始日志面板：筛选条紧贴列表正上方，点击原地实时反馈 */
              <div className="overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-1 text-xs">
                    {(
                      [
                        ['all', '全部日志'],
                        ['activity', '行动简报'],
                        ['reconnect', `重连 (${runTelemetry?.reconnectCount ?? reconnectEvents.length})`],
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
                        className={`rounded-full px-2.5 py-0.5 text-[11px] transition ${
                          eventFilter === key
                            ? 'bg-[var(--accent-primary-soft)] font-medium text-[var(--accent-primary)]'
                            : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {canLoadEarlier && (
                    <button
                      type="button"
                      onClick={() => void loadEarlier()}
                      disabled={logLoading}
                      className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-0.5 text-[11px] text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] disabled:opacity-50"
                    >
                      {logLoading ? '加载中…' : '加载更早日志'}
                    </button>
                  )}
                </div>

                <div className="space-y-2 p-3">
                  {logError && <p role="alert" className="text-xs text-[var(--status-danger)]">{logError}</p>}
                  {filteredEvents.length === 0 ? (
                    <div className="rounded-[var(--radius-sm)] border border-dashed border-[var(--border-default)] py-8 text-center text-xs text-[var(--text-muted)]">
                      当前筛选条件下暂无日志事件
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
                </div>
              </div>
            )}

            {activeRun.status === 'waiting_worker' && activeRun.humanPrompt && (
              <p role="status" className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] p-3 text-xs">
                {activeRun.humanPrompt}
              </p>
            )}

            {/* 已暂停任务操作卡片（paused） */}
            {activeRun.status === 'paused' && (
              <div className="rounded-[var(--radius-lg)] border border-[var(--status-warning)]/55 bg-[var(--status-warning-soft)]/55 p-4 shadow-[var(--shadow-card)]">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[var(--status-warning)]">
                    <Pause className="h-4 w-4 shrink-0" />
                    <span>任务已暂停</span>
                    <span className="rounded bg-[var(--bg-canvas)]/70 px-2 py-0.5 font-mono text-[10px]">
                      PAUSED
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={openDiscussModal}
                      className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--accent-primary)]/45 bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] transition hover:bg-[var(--accent-primary-soft)]"
                    >
                      <MessagesSquare className="h-3.5 w-3.5" />
                      转交圆桌
                    </button>
                    <button
                      type="button"
                      disabled={hitlSubmitting}
                      onClick={() => void handleHitlAction('approve')}
                      className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--status-success)] px-3 py-1.5 text-xs font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
                    >
                      <Play className="h-3.5 w-3.5 fill-current" />
                      继续执行
                    </button>
                  </div>
                </div>
                <p className="mt-2 text-xs text-[var(--text-secondary)]">
                  可点击「继续执行」直接恢复流水线，或点击「转交圆桌」带当前上下文与团队讨论方案后再带回重跑。
                </p>
              </div>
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

                    <div className="grid grid-cols-1 gap-2 @2xl:grid-cols-2">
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

                {(() => {
                  const waitingStep = waitingStepSummary?.step;
                  const approvalBlockedReason = waitingStep?.approvalBlockedReason;
                  const latestGateEvidence = waitingStep?.evidences
                    ? [...waitingStep.evidences]
                        .reverse()
                        .find((ev) => ev.source === 'gate_command')
                    : undefined;
                  return (
                    <>
                      {approvalBlockedReason && (
                        <div
                          role="alert"
                          className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)]/45 bg-[var(--status-danger-soft)] px-3 py-2 text-xs text-[var(--status-danger)]"
                        >
                          <div className="space-y-0.5">
                            <div className="font-semibold">当前无法直接「批准继续」</div>
                            <div className="leading-relaxed">{approvalBlockedReason}</div>
                            {latestGateEvidence?.command && (
                              <div className="font-mono text-[11px] opacity-90">
                                实测命令：{latestGateEvidence.command}
                                {latestGateEvidence.exitCode !== undefined
                                  ? `（退出码 ${latestGateEvidence.exitCode}）`
                                  : ''}
                              </div>
                            )}
                          </div>
                          {latestGateEvidence?.logFilePath && (
                            <button
                              type="button"
                              onClick={() => void openHubFilePreview(latestGateEvidence.logFilePath!)}
                              className="shrink-0 rounded-[var(--radius-sm)] border border-[var(--status-danger)]/40 bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--status-danger)] transition hover:brightness-105"
                            >
                              查看门禁日志
                            </button>
                          )}
                        </div>
                      )}

                      <div className="mt-3 space-y-2.5">
                        <textarea
                          rows={2}
                          value={hitlFeedback}
                          onChange={(e) => setHitlFeedback(e.target.value)}
                          placeholder={
                            approvalBlockedReason
                              ? '可选：输入补充说明或修复提示后重新执行当前步骤；也可直接复验或终止任务'
                              : '输入重试指令或终止原因（可选）'
                          }
                          className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--status-warning)]"
                        />

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] text-[var(--text-secondary)]">
                              重新执行时更换 Agent（可选）
                            </span>
                            <div className="w-48">
                              <CustomSelect
                                ariaLabel="重新执行时更换 Agent"
                                value={hitlNextAgentId}
                                onChange={setHitlNextAgentId}
                                options={[
                                  { value: '', label: '使用当前步骤的 Agent' },
                                  ...enabledAgents.map((ag) => ({
                                    value: ag.id,
                                    label: ag.name,
                                    icon: (
                                      <span
                                        className="inline-block h-2 w-2 rounded-full"
                                        style={{ backgroundColor: getAgentVisual(ag.id, agents).color }}
                                      />
                                    ),
                                  })),
                                ]}
                              />
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={hitlSubmitting}
                              onClick={openDiscussModal}
                              className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--accent-primary)]/45 bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] transition hover:bg-[var(--accent-primary-soft)] disabled:opacity-50"
                            >
                              <MessagesSquare className="h-3.5 w-3.5" />
                              转交圆桌
                            </button>
                            {!approvalBlockedReason && (
                              <button
                                type="button"
                                disabled={hitlSubmitting}
                                onClick={() => void handleHitlAction('approve')}
                                className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--status-success)] px-3 py-1.5 text-xs font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
                              >
                                <Check className="h-3.5 w-3.5" />
                                批准继续
                              </button>
                            )}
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
                    </>
                  );
                })()}
              </div>
              </div>
            )}

            <div ref={streamEndRef} />
          </>
        )}
      </div>
      )}

      {/* 转交圆桌弹层 */}
      {discussModalOpen && activeRun && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-overlay)] p-4 backdrop-blur-xs"
          onClick={() => !discussSubmitting && setDiscussModalOpen(false)}
        >
          <form
            onSubmit={(e) => void handleConfirmDiscussRun(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-[var(--radius-lg)] border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-panel)]"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <MessagesSquare className="h-4 w-4 text-[var(--accent-primary)]" />
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  转交圆桌讨论
                </h3>
              </div>
              <button
                type="button"
                disabled={discussSubmitting}
                onClick={() => setDiscussModalOpen(false)}
                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3.5 p-5 text-xs">
              <p className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 px-3 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                将当前任务（
                <span className="font-medium text-[var(--text-primary)]">
                  {activeRun.pipelineName}
                </span>
                ）与暂停上下文转入圆桌，讨论完成后可直接带回反馈确认重跑。
              </p>

              <div>
                <label className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                  目标圆桌房间
                </label>
                <CustomSelect
                  ariaLabel="选择目标圆桌房间"
                  disabled={discussSubmitting}
                  value={discussRoomId}
                  onChange={setDiscussRoomId}
                  options={[
                    { value: '', label: '+ 新建圆桌房间' },
                    ...discussions.map((d) => ({
                      value: d.id,
                      label: d.title,
                      sublabel:
                        d.id === activeRun.discussionSource?.roomId
                          ? '原来源圆桌（默认）'
                          : `${d.messageCount} 条消息`,
                    })),
                  ]}
                />
              </div>

              <div>
                <label className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                  补充讨论问题（可选）
                </label>
                <textarea
                  rows={3}
                  value={discussQuestion}
                  onChange={(e) => setDiscussQuestion(e.target.value)}
                  placeholder="例如：这一步门禁失败了，帮我看看应该改实现还是调整约束？"
                  className="w-full resize-y rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] p-3 text-xs leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
                />
              </div>

              {discussError && (
                <div
                  role="alert"
                  className="rounded-[var(--radius-sm)] border border-[var(--status-danger)]/40 bg-[var(--status-danger-soft)] px-3 py-2 text-[var(--status-danger)]"
                >
                  {discussError}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3 text-xs">
              <button
                type="button"
                disabled={discussSubmitting}
                onClick={() => setDiscussModalOpen(false)}
                className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-45"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={discussSubmitting}
                className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-3.5 py-1.5 font-medium text-white transition hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
              >
                {discussSubmitting ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>转交中…</span>
                  </>
                ) : (
                  <>
                    <MessagesSquare className="h-3.5 w-3.5" />
                    <span>进入圆桌讨论</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
