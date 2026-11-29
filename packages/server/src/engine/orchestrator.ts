import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import type {
  AcceptanceEvidence,
  AgentConfig,
  AgentEvent,
  AgentId,
  ContextMode,
  CreateRunRequest,
  DirectMessage,
  EvidenceSource,
  EvidenceVerdict,
  HandoffTask,
  HubOverview,
  PipelineStepDef,
  PreflightStepCheck,
  PreflightStepResolution,
  PromptDeliveryMode,
  PublicMessage,
  RelayNotification,
  ResumeRunRequest,
  RunPreflightResponse,
  RunPreflightSnapshot,
  RunRecord,
  StepExecution,
  StepSessionBinding,
  TurnContextBreakdown,
  TurnExecutionRecord,
} from '@agent-relay/shared';
import {
  computeRunTelemetrySummary,
  isModelId,
  summarizeTurnsUsage,
  supportsModelSelection,
} from '@agent-relay/shared';
import type { AdapterRegistry } from '../adapters/registry.js';
import { killProcessTree } from '../adapters/base.js';
import type { ConfigStore } from '../config/store.js';
import { EnvironmentDoctor } from '../doctor/doctor.js';
import type { GitManager } from '../hub/gitManager.js';
import type { HubManager } from '../hub/hubManager.js';
import {
  CircuitBreaker,
  CooldownManager,
  GuardrailError,
  WorkspaceLockManager,
} from './guardrails.js';
import {
  detectGenericSafetyFluff,
  detectModelTestClaims,
  parseProtocolTags,
  parseTurnOutcome,
} from './protocol.js';

export interface OrchestratorCallbacks {
  onRunUpdated?: (run: RunRecord) => void;
  onAgentEvent?: (event: AgentEvent) => void;
  onPublicMessage?: (msg: PublicMessage) => void;
  onDirectMessage?: (msg: DirectMessage) => void;
  onIndexUpdated?: (overview: HubOverview) => void;
  onNotification?: (note: RelayNotification) => void;
}

interface ActiveRunControl {
  abortController: AbortController;
  pauseRequested: boolean;
  cancelRequested: boolean;
  circuitBreaker: CircuitBreaker;
  stepDefs: Map<string, PipelineStepDef>;
  runningPromise?: Promise<void>;
}

interface TurnResult {
  output: string;
  summary?: string;
  handoffContent?: string;
  artifactPaths?: string[];
}

const DEFAULT_API_INLINE_MAX_CHARS = 64_000;
const CLI_HANDOFF_INLINE_LIMIT = 4_000;

interface PromptDeliverySnapshot {
  rulesHash: string;
  systemPromptHash: string;
  rolePromptHash: string;
  decisionsHash: string;
  humanConstraintCount: number;
  rejectedCount: number;
  decisionCount: number;
  verificationCount: number;
  deliveredHumanConstraints: string[];
  deliveredRejected: string[];
  deliveredDecisions: string[];
  deliveredVerifications: string[];
  handoffFilePath?: string;
}

interface AssembledPromptResult {
  prompt: string;
  lastDeliveredSeq?: number;
  contextBreakdown: TurnContextBreakdown;
  deliverySnapshot: PromptDeliverySnapshot;
  overflow?: {
    filePath: string;
    actualChars: number;
    maxChars: number;
  };
  handoffReadError?: {
    filePath: string;
    reason: string;
  };
}

export class Orchestrator {
  private readonly store: ConfigStore;
  private readonly hubManager: HubManager;
  private readonly gitManager: GitManager;
  private readonly registry: AdapterRegistry;
  private readonly doctor: EnvironmentDoctor;
  private readonly callbacks: OrchestratorCallbacks;
  private readonly simCooldownMs?: number;
  private readonly apiInlineMaxChars: number;

  private readonly workspaceLock = new WorkspaceLockManager();
  private readonly cooldowns = new CooldownManager();
  private readonly activeControls = new Map<string, ActiveRunControl>();

  constructor(deps: {
    store: ConfigStore;
    hubManager: HubManager;
    gitManager: GitManager;
    registry: AdapterRegistry;
    doctor?: EnvironmentDoctor;
    callbacks?: OrchestratorCallbacks;
    simCooldownMs?: number;
    apiInlineMaxChars?: number;
  }) {
    this.store = deps.store;
    this.hubManager = deps.hubManager;
    this.gitManager = deps.gitManager;
    this.registry = deps.registry;
    this.doctor = deps.doctor ?? new EnvironmentDoctor(deps.store, deps.registry);
    this.callbacks = deps.callbacks ?? {};
    this.simCooldownMs = deps.simCooldownMs;
    this.apiInlineMaxChars =
      typeof deps.apiInlineMaxChars === 'number' && deps.apiInlineMaxChars >= 256
        ? Math.round(deps.apiInlineMaxChars)
        : DEFAULT_API_INLINE_MAX_CHARS;
  }

  private createStepExecution(
    def: PipelineStepDef,
    overrides?: { agentId?: AgentId; roleId?: string; partnerRoleId?: string; model?: string; partnerModel?: string },
  ): StepExecution {
    const effectiveAgentId = overrides?.agentId || def.agentId;
    const agentCfg = this.store.getAgent(effectiveAgentId);
    const effectiveRoleId = overrides?.roleId || def.defaultRoleId || agentCfg?.defaultRoleId;
    const rolePreset = effectiveRoleId ? this.store.getRole(effectiveRoleId) : undefined;

    const partnerCfg = def.partnerAgentId ? this.store.getAgent(def.partnerAgentId) : undefined;
    const effectivePartnerRoleId =
      overrides?.partnerRoleId || def.partnerRoleId || partnerCfg?.defaultRoleId;
    const partnerRolePreset = effectivePartnerRoleId
      ? this.store.getRole(effectivePartnerRoleId)
      : undefined;

    return {
      id: `step_${crypto.randomUUID().slice(0, 8)}`,
      stepDefId: def.id,
      name: def.name,
      kind: def.kind,
      agentId: effectiveAgentId,
      partnerAgentId: def.partnerAgentId,
      roleId: rolePreset?.id,
      roleName: rolePreset?.name,
      roleIcon: rolePreset?.icon,
      partnerRoleId: partnerRolePreset?.id,
      partnerRoleName: partnerRolePreset?.name,
      requestedModel: overrides?.model || (effectiveAgentId === def.agentId ? def.defaultModel : undefined),
      partnerModel: overrides?.partnerModel || def.partnerModel,
      status: 'pending',
      round: 0,
      maxRounds: def.maxRounds ?? (def.kind === 'handoff' ? 1 : 3),
    };
  }

  private isAgentSubstitutionAllowed(def: PipelineStepDef | undefined): boolean {
    if (!def) return false;
    if (def.allowAgentSubstitution === true) return true;
    if (def.allowAgentSubstitution === false) return false;
    return Array.isArray(def.fallbackAgentIds) && def.fallbackAgentIds.length > 0;
  }

  private findNextActiveStep(run: RunRecord, fromIndex: number): StepExecution | undefined {
    for (let i = fromIndex + 1; i < run.steps.length; i += 1) {
      if (run.steps[i].status !== 'skipped') {
        return run.steps[i];
      }
    }
    return undefined;
  }

  private findPrevActiveStep(run: RunRecord, fromIndex: number): StepExecution | undefined {
    for (let i = fromIndex - 1; i >= 0; i -= 1) {
      if (run.steps[i].status !== 'skipped') {
        return run.steps[i];
      }
    }
    return undefined;
  }

  private resolvePipelineSteps(
    req: CreateRunRequest,
    preflightByStepId?: Map<string, PreflightStepCheck>,
  ): {
    pipelineId?: string;
    pipelineName: string;
    stepDefs: Map<string, PipelineStepDef>;
    steps: StepExecution[];
  } {
    const stepDefs = new Map<string, PipelineStepDef>();

    if (req.customSteps === undefined) {
      const targetPipelineId = req.pipelineId || 'std-dev';
      const template = this.store.getPipeline(targetPipelineId);
      if (!template) {
        throw new Error(`未找到流水线模板 "${targetPipelineId}"`);
      }
      for (const def of template.steps) {
        stepDefs.set(def.id, def);
      }
      const steps = template.steps.map((def) => {
        const sc = preflightByStepId?.get(def.id);
        const overrideAgentId = req.stepAgentOverrides?.[def.id]?.trim();
        const effectiveAgentId =
          sc && sc.status !== 'skipped' ? sc.effectiveAgentId : overrideAgentId || def.agentId;
        if (sc?.status !== 'skipped' && !this.store.getAgent(effectiveAgentId)) {
          throw new Error(`步骤 "${def.name}" 指定的 Agent "${effectiveAgentId}" 不存在`);
        }
        const overrideRoleId = req.stepRoleOverrides?.[def.id]?.trim();
        if (overrideRoleId && !this.store.getRole(overrideRoleId)) {
          throw new Error(`步骤 "${def.name}" 指定的角色帽子 "${overrideRoleId}" 不存在`);
        }
        const effectivePartnerId = sc?.partnerAgentId || def.partnerAgentId || 'codex';
        const resolvedModel =
          sc?.status === 'skipped'
            ? undefined
            : sc
              ? this.checkModelOverride(sc.requestedModel, effectiveAgentId)
              : this.checkModelOverride(req.stepModelOverrides?.[def.id], effectiveAgentId);
        const resolvedPartnerModel =
          sc?.status === 'skipped'
            ? undefined
            : sc
              ? this.checkModelOverride(sc.partnerModel, effectivePartnerId)
              : this.checkModelOverride(req.partnerModelOverrides?.[def.id], effectivePartnerId);
        return this.createStepExecution(def, {
          agentId: effectiveAgentId,
          roleId: overrideRoleId || undefined,
          model: resolvedModel,
          partnerModel: resolvedPartnerModel,
        });
      });
      return {
        pipelineId: template.id,
        pipelineName: template.name,
        stepDefs,
        steps,
      };
    }

    if (!Array.isArray(req.customSteps)) {
      throw new Error('customSteps 必须为步骤定义数组');
    }
    const customSteps = req.customSteps as PipelineStepDef[];
    if (customSteps.length < 1 || customSteps.length > 12) {
      throw new Error('自定义流水线步骤数量必须在 1 到 12 之间');
    }

    const template = req.pipelineId ? this.store.getPipeline(req.pipelineId) : undefined;
    if (req.pipelineId && !template) {
      throw new Error(`未找到流水线模板 "${req.pipelineId}"`);
    }

    const seenIds = new Set<string>();
    const validatedDefs: PipelineStepDef[] = [];

    for (let idx = 0; idx < customSteps.length; idx++) {
      const raw: Partial<PipelineStepDef> | undefined = customSteps[idx];
      if (!raw || typeof raw !== 'object') {
        throw new Error(`第 ${idx + 1} 步配置无效`);
      }

      const id = typeof raw.id === 'string' ? raw.id.trim() : '';
      if (!id) {
        throw new Error(`第 ${idx + 1} 步的 id 不能为空`);
      }
      if (seenIds.has(id)) {
        throw new Error(`自定义步骤存在重复 id "${id}"`);
      }
      seenIds.add(id);

      const name = typeof raw.name === 'string' ? raw.name.trim() : '';
      if (!name || name.length > 80) {
        throw new Error(`步骤 "${id}" 的名称不能为空且不能超过 80 个字符`);
      }

      if (raw.kind !== 'handoff' && raw.kind !== 'review' && raw.kind !== 'negotiate') {
        throw new Error(`步骤 "${name}" 的类型 "${String(raw.kind)}" 无效，必须为 handoff、review 或 negotiate`);
      }

      const sc = preflightByStepId?.get(id);
      const overrideAgentId = req.stepAgentOverrides?.[id]?.trim();
      const rawAgentId = typeof raw.agentId === 'string' ? raw.agentId.trim() : '';
      const effectiveAgentId =
        sc && sc.status !== 'skipped' ? sc.effectiveAgentId : overrideAgentId || rawAgentId;
      if (sc?.status !== 'skipped' && (!effectiveAgentId || !this.store.getAgent(effectiveAgentId))) {
        throw new Error(`步骤 "${name}" 指定的 Agent "${effectiveAgentId}" 不存在`);
      }

      let partnerAgentId: string | undefined;
      const rawPartnerCandidate = sc?.partnerAgentId ?? raw.partnerAgentId;
      if (rawPartnerCandidate !== undefined && rawPartnerCandidate !== '') {
        if (typeof rawPartnerCandidate !== 'string') {
          throw new Error(`步骤 "${name}" 指定的对端 Agent 格式无效`);
        }
        const trimmedPartner = rawPartnerCandidate.trim();
        if (trimmedPartner) {
          if (sc?.status !== 'skipped' && !this.store.getAgent(trimmedPartner)) {
            throw new Error(`步骤 "${name}" 指定的对端 Agent "${trimmedPartner}" 不存在`);
          }
          partnerAgentId = trimmedPartner;
        }
      }

      let defaultRoleId: string | undefined;
      if (raw.defaultRoleId !== undefined && raw.defaultRoleId !== '') {
        if (typeof raw.defaultRoleId !== 'string') {
          throw new Error(`步骤 "${name}" 指定的角色帽子格式无效`);
        }
        const trimmedRole = raw.defaultRoleId.trim();
        if (trimmedRole) {
          if (!this.store.getRole(trimmedRole)) {
            throw new Error(`步骤 "${name}" 指定的角色帽子 "${trimmedRole}" 不存在`);
          }
          defaultRoleId = trimmedRole;
        }
      }
      const overrideRoleId = req.stepRoleOverrides?.[id]?.trim();
      if (overrideRoleId && !this.store.getRole(overrideRoleId)) {
        throw new Error(`步骤 "${name}" 指定的角色帽子 "${overrideRoleId}" 不存在`);
      }
      const effectiveRoleId = overrideRoleId || defaultRoleId;

      let partnerRoleId: string | undefined;
      if (raw.partnerRoleId !== undefined && raw.partnerRoleId !== '') {
        if (typeof raw.partnerRoleId !== 'string') {
          throw new Error(`步骤 "${name}" 指定的对端角色帽子格式无效`);
        }
        const trimmedPartnerRole = raw.partnerRoleId.trim();
        if (trimmedPartnerRole) {
          if (!this.store.getRole(trimmedPartnerRole)) {
            throw new Error(`步骤 "${name}" 指定的对端角色帽子 "${trimmedPartnerRole}" 不存在`);
          }
          partnerRoleId = trimmedPartnerRole;
        }
      }

      const rawDefaultModel =
        typeof raw.defaultModel === 'string' ? raw.defaultModel.trim() || undefined : raw.defaultModel;
      const stepModelOverride = req.stepModelOverrides?.[id];
      const effectiveModel =
        sc?.status === 'skipped'
          ? undefined
          : sc
            ? this.checkModelOverride(sc.requestedModel, effectiveAgentId)
            : this.checkModelOverride(
                stepModelOverride !== undefined ? stepModelOverride : rawDefaultModel,
                effectiveAgentId,
              );

      const rawPartnerModel =
        typeof raw.partnerModel === 'string' ? raw.partnerModel.trim() || undefined : raw.partnerModel;
      const partnerModelOverride = req.partnerModelOverrides?.[id];
      const partnerTargetForModel = partnerAgentId || (raw.kind === 'negotiate' ? 'codex' : effectiveAgentId);
      const effectivePartnerModel =
        sc?.status === 'skipped'
          ? undefined
          : sc
            ? this.checkModelOverride(sc.partnerModel, partnerTargetForModel)
            : this.checkModelOverride(
                partnerModelOverride !== undefined ? partnerModelOverride : rawPartnerModel,
                partnerTargetForModel,
              );

      validatedDefs.push({
        id,
        name,
        kind: raw.kind,
        agentId: effectiveAgentId,
        partnerAgentId,
        defaultRoleId: effectiveRoleId,
        partnerRoleId,
        defaultModel: effectiveModel,
        partnerModel: effectivePartnerModel,
        instruction: typeof raw.instruction === 'string' ? raw.instruction : '',
        maxRounds:
          typeof raw.maxRounds === 'number' && Number.isInteger(raw.maxRounds) && raw.maxRounds > 0
            ? raw.maxRounds
            : undefined,
        gateCommand:
          typeof raw.gateCommand === 'string' && raw.gateCommand.trim() ? raw.gateCommand.trim() : undefined,
        gateTimeoutMs:
          typeof raw.gateTimeoutMs === 'number' && Number.isFinite(raw.gateTimeoutMs) && raw.gateTimeoutMs >= 100
            ? Math.round(raw.gateTimeoutMs)
            : undefined,
        acceptance:
          raw.acceptance && typeof raw.acceptance === 'object'
            ? {
                requireGatePass: raw.acceptance.requireGatePass === true ? true : raw.acceptance.requireGatePass === false ? false : undefined,
                requireReviewLgtm: raw.acceptance.requireReviewLgtm === true ? true : raw.acceptance.requireReviewLgtm === false ? false : undefined,
                criteria: Array.isArray(raw.acceptance.criteria)
                  ? raw.acceptance.criteria
                      .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
                      .map((c) => c.trim())
                  : undefined,
              }
            : undefined,
        optional: raw.optional === true ? true : raw.optional === false ? false : undefined,
        allowAgentSubstitution:
          raw.allowAgentSubstitution === false ? false : raw.allowAgentSubstitution === true ? true : undefined,
        fallbackAgentIds: Array.isArray(raw.fallbackAgentIds)
          ? raw.fallbackAgentIds.filter((fid): fid is string => typeof fid === 'string' && fid.trim().length > 0).map((fid) => fid.trim())
          : undefined,
        strictModel: raw.strictModel === true ? true : raw.strictModel === false ? false : undefined,
        rejectTargetStepId:
          typeof raw.rejectTargetStepId === 'string' && raw.rejectTargetStepId.trim()
            ? raw.rejectTargetStepId.trim()
            : undefined,
        outputArtifact:
          typeof raw.outputArtifact === 'string' && raw.outputArtifact.trim()
            ? raw.outputArtifact.trim()
            : undefined,
      });
    }

    const indexById = new Map<string, number>();
    validatedDefs.forEach((def, idx) => indexById.set(def.id, idx));

    const steps: StepExecution[] = validatedDefs.map((def, idx) => {
      let safeRejectTarget = def.rejectTargetStepId;
      if (def.kind !== 'review') {
        safeRejectTarget = undefined;
      } else if (safeRejectTarget) {
        const targetIdx = indexById.get(safeRejectTarget);
        if (targetIdx === undefined || targetIdx >= idx) {
          safeRejectTarget = undefined;
        }
      }
      const normalizedDef: PipelineStepDef = {
        ...def,
        rejectTargetStepId: safeRejectTarget,
      };
      stepDefs.set(normalizedDef.id, normalizedDef);
      return this.createStepExecution(normalizedDef);
    });

    return {
      pipelineId: template?.id,
      pipelineName: template ? template.name : '自定义流水线 (Custom)',
      stepDefs,
      steps,
    };
  }

  public async preflightRun(req: CreateRunRequest): Promise<RunPreflightResponse> {
    const workspacePath = req.workspacePath?.trim()
      ? req.workspacePath.trim()
      : this.store.getWorkspaceState().currentPath;
    const simulationMode = req.simulationMode ?? false;
    const modelFallbackPolicy = req.modelFallbackPolicy ?? 'strict';
    const configFingerprint = this.doctor.getConfigFingerprint();
    const checkedAt = new Date().toISOString();
    const allAgents = this.store.getAgents();
    const enabledAgents = allAgents.filter((a) => a.enabled);
    const resolutionMap = new Map<string, PreflightStepResolution>();
    for (const r of req.preflightResolutions ?? []) {
      if (r && typeof r.stepId === 'string' && r.stepId.trim()) {
        resolutionMap.set(r.stepId.trim(), r);
      }
    }

    const candidateDefs: PipelineStepDef[] = [];
    if (req.mode === 'pipeline') {
      if (Array.isArray(req.customSteps) && req.customSteps.length > 0) {
        for (const s of req.customSteps) {
          candidateDefs.push({ ...s });
        }
      } else {
        const targetPipelineId = req.pipelineId || 'std-dev';
        const template = this.store.getPipeline(targetPipelineId);
        if (!template) {
          throw new Error(`未找到流水线模板 "${targetPipelineId}"`);
        }
        for (const s of template.steps) {
          candidateDefs.push({ ...s });
        }
      }
    } else {
      const entry = req.entryAgentId || 'antigravity';
      candidateDefs.push({
        id: 'dynamic-entry',
        name: `动态起点 (${entry})`,
        kind: 'handoff',
        agentId: entry,
        defaultModel: req.entryModel,
        instruction: req.prompt || '',
        maxRounds: 1,
        optional: false,
        allowAgentSubstitution: true,
      });
    }

    const sameWorkspace = (a: string, b: string) => {
      const norm = (v: string) => v.replaceAll('\\', '/').replace(/\/+$/, '');
      const left = norm(a);
      const right = norm(b);
      return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
    };

    const stepChecks: PreflightStepCheck[] = [];
    const topBlockers: string[] = [];
    const topWarnings: string[] = [];

    for (const def of candidateDefs) {
      const resolution = resolutionMap.get(def.id);
      const optional = def.optional === true;
      const allowSub = this.isAgentSubstitutionAllowed(def);
      const originalAgentId = req.stepAgentOverrides?.[def.id]?.trim() || def.agentId;
      let effectiveAgentId = originalAgentId;
      let effectivePartnerAgentId = def.partnerAgentId;
      const stepBlockers: string[] = [];
      const stepWarnings: string[] = [];

      if (resolution?.action === 'skip') {
        if (!optional) {
          stepBlockers.push(`步骤「${def.name}」为必需步骤，不允许跳过`);
        } else {
          const origAgent = this.store.getAgent(originalAgentId);
          stepChecks.push({
            stepId: def.id,
            stepName: def.name,
            kind: def.kind,
            optional,
            allowAgentSubstitution: allowSub,
            originalAgentId,
            effectiveAgentId: originalAgentId,
            effectiveAgentName: origAgent?.name ?? originalAgentId,
            requestedModel: def.defaultModel,
            strictModel: Boolean(def.strictModel),
            status: 'skipped',
            blockingReasons: [],
            warnings: ['已按发车前确认显式跳过此可选步骤'],
            suggestedSubstituteAgentIds: [],
          });
          continue;
        }
      }

      if (resolution?.action === 'substitute') {
        if (!allowSub) {
          stepBlockers.push(`步骤「${def.name}」不允许替换执行 Agent`);
        } else if (!resolution.agentId?.trim()) {
          stepBlockers.push(`步骤「${def.name}」选择替换但未指定备选 Agent`);
        } else {
          effectiveAgentId = resolution.agentId.trim();
        }
      }
      if (resolution?.partnerAgentId?.trim()) {
        effectivePartnerAgentId = resolution.partnerAgentId.trim();
      }

      const agent = this.store.getAgent(effectiveAgentId);
      const isSubstituted = effectiveAgentId !== originalAgentId;
      const explicitModel = isSubstituted
        ? resolution?.model?.trim() || (agent?.driver === 'codex-cli' ? req.codexModel?.trim() : undefined)
        : resolution?.model?.trim() ||
          req.stepModelOverrides?.[def.id]?.trim() ||
          (effectiveAgentId === def.agentId ? def.defaultModel?.trim() : undefined) ||
          (req.mode === 'dynamic' ? req.entryModel?.trim() : undefined) ||
          (agent?.driver === 'codex-cli' ? req.codexModel?.trim() : undefined);
      if (explicitModel && !isModelId(explicitModel)) {
        stepBlockers.push(`指定的模型 ID "${explicitModel}" 格式无效`);
      }
      if (explicitModel && agent && !supportsModelSelection(agent)) {
        stepBlockers.push(`Agent「${agent.name}」当前驱动不支持指定模型 "${explicitModel}"`);
      }
      const requestedModel =
        explicitModel || (agent && supportsModelSelection(agent) ? agent.model?.trim() || undefined : undefined);
      const strictModel = Boolean(def.strictModel || (explicitModel && modelFallbackPolicy === 'strict'));

      const originalPartnerId = def.partnerAgentId || (def.kind === 'negotiate' ? 'codex' : undefined);
      const resolvedPartnerId = effectivePartnerAgentId || originalPartnerId;
      const partnerAgent = resolvedPartnerId ? this.store.getAgent(resolvedPartnerId) : undefined;
      const isPartnerSubstituted = Boolean(resolvedPartnerId && originalPartnerId && resolvedPartnerId !== originalPartnerId);
      const explicitPartnerModel =
        def.kind === 'negotiate'
          ? isPartnerSubstituted
            ? resolution?.partnerModel?.trim()
            : resolution?.partnerModel?.trim() || req.partnerModelOverrides?.[def.id]?.trim() || def.partnerModel?.trim()
          : undefined;
      const resolvedPartnerModel =
        explicitPartnerModel ||
        (def.kind === 'negotiate' && partnerAgent && supportsModelSelection(partnerAgent)
          ? partnerAgent.model?.trim() || undefined
          : undefined);
      if (explicitPartnerModel && !isModelId(explicitPartnerModel)) {
        stepBlockers.push(`指定的对端模型 ID "${explicitPartnerModel}" 格式无效`);
      }

      let readiness = undefined;
      if (!agent) {
        stepBlockers.push(`指定的 Agent "${effectiveAgentId}" 不存在`);
      } else {
        if (!agent.enabled) {
          stepBlockers.push(`Agent「${agent.name}」(${agent.id}) 已停用`);
        }
        readiness = await this.doctor.getReadinessForPreflight(agent);
        const isRealExec = !simulationMode && agent.mode !== 'simulate';

        if (isRealExec) {
          if (agent.driver === 'openai-compat') {
            if (!agent.apiBaseUrl?.trim()) {
              stepBlockers.push(`Agent「${agent.name}」尚未配置 API Base URL`);
            }
          } else if (agent.driver === 'standby-bridge') {
            const wsWorkers = this.registry.standby
              .listWorkers()
              .filter((w) => w.agentId === agent.id && sameWorkspace(w.workspacePath, workspacePath));
            if (requestedModel && strictModel) {
              const exactMatch = wsWorkers.some((w) => w.modelTag === requestedModel);
              if (!exactMatch) {
                stepBlockers.push(
                  wsWorkers.length > 0
                    ? `严格指定模型 "${requestedModel}" 不可用（当前仅在线其他模型：${wsWorkers.map((w) => w.modelTag || '通用').join('、')}）`
                    : `严格指定模型 "${requestedModel}" 当前无匹配桌面待命窗口在线`,
                );
              }
            } else if (wsWorkers.length === 0) {
              stepWarnings.push(`桌面待命端当前未上线，发车后将等待「${agent.name}」待命窗口领取`);
            }
          } else {
            // CLI driver
            if (readiness.cliInstall.status !== 'installed') {
              stepBlockers.push(`CLI 未就绪：${readiness.cliInstall.message}`);
            }
          }

          // Strict model validation for non-standby agents
          if (requestedModel && strictModel && agent.driver !== 'standby-bridge') {
            if (!supportsModelSelection(agent)) {
              stepBlockers.push(`Agent「${agent.name}」当前驱动不支持指定模型 "${requestedModel}"`);
            } else if (readiness.modelDiscovery.status === 'discovered') {
              if (!readiness.modelDiscovery.models.includes(requestedModel)) {
                stepBlockers.push(
                  `严格指定模型 "${requestedModel}" 不在已发现模型列表中（即使其他 ${readiness.modelDiscovery.models.length} 个模型可用也保持阻塞）`,
                );
              }
            } else if (readiness.modelDiscovery.status === 'failed') {
              stepBlockers.push(
                `严格指定模型 "${requestedModel}" 无法核验可用性（模型发现失败：${readiness.modelDiscovery.error || readiness.modelDiscovery.message}）`,
              );
            } else if (agent.availableModels && agent.availableModels.length > 0 && !agent.availableModels.includes(requestedModel)) {
              stepBlockers.push(`严格指定模型 "${requestedModel}" 不在当前 Agent 可用模型清单中`);
            }
          }

          if (readiness.accountExecution.status === 'failed') {
            stepBlockers.push(`账户执行验证失败：${readiness.accountExecution.error || readiness.accountExecution.message}`);
          } else if (readiness.accountExecution.status === 'unverified') {
            stepWarnings.push('当前账户实际执行能力未验证（预检仅读取配置与已有探测结果）');
          }
        }
      }

      // Negotiate partner agent check
      if (def.kind === 'negotiate') {
        const pId = effectivePartnerAgentId || 'codex';
        const partner = this.store.getAgent(pId);
        if (!partner) {
          stepBlockers.push(`对端 Agent "${pId}" 不存在`);
        } else if (!partner.enabled) {
          stepBlockers.push(`对端 Agent「${partner.name}」(${partner.id}) 已停用`);
        } else if (!simulationMode && partner.mode !== 'simulate') {
          const pReadiness = await this.doctor.getReadinessForPreflight(partner);
          if (partner.driver !== 'standby-bridge' && partner.driver !== 'openai-compat' && pReadiness.cliInstall.status !== 'installed') {
            stepBlockers.push(`对端 CLI 未就绪：${pReadiness.cliInstall.message}`);
          }
        }
      }

      const preferredSubs = (def.fallbackAgentIds ?? []).filter(
        (fid) => fid !== effectiveAgentId && enabledAgents.some((a) => a.id === fid),
      );
      const otherSubs = enabledAgents
        .map((a) => a.id)
        .filter((aid) => aid !== effectiveAgentId && !preferredSubs.includes(aid));
      const suggestedSubstituteAgentIds = allowSub ? [...preferredSubs, ...otherSubs] : [];

      const status: PreflightStepCheck['status'] =
        stepBlockers.length > 0 ? 'blocked' : stepWarnings.length > 0 ? 'warning' : 'ready';

      for (const b of stepBlockers) {
        topBlockers.push(`步骤「${def.name}」：${b}`);
      }
      for (const w of stepWarnings) {
        topWarnings.push(`步骤「${def.name}」：${w}`);
      }

      stepChecks.push({
        stepId: def.id,
        stepName: def.name,
        kind: def.kind,
        optional,
        allowAgentSubstitution: allowSub,
        originalAgentId,
        effectiveAgentId,
        effectiveAgentName: agent?.name ?? effectiveAgentId,
        requestedModel,
        strictModel,
        partnerAgentId: effectivePartnerAgentId,
        partnerModel: resolvedPartnerModel,
        status,
        blockingReasons: stepBlockers,
        warnings: stepWarnings,
        readiness,
        suggestedSubstituteAgentIds,
      });
    }

    if (stepChecks.every((s) => s.status === 'skipped')) {
      topBlockers.push('至少需要保留 1 个未跳过的执行步骤');
    }

    return {
      canLaunch: topBlockers.length === 0,
      mode: req.mode,
      simulationMode,
      configFingerprint,
      checkedAt,
      steps: stepChecks,
      blockingReasons: topBlockers,
      warnings: topWarnings,
      dynamicNote:
        req.mode === 'dynamic'
          ? '动态委派发车前仅检查入口 Agent 与已知配置约束；运行中发生 [HANDOFF @agent] 时再实时检查下一棒可用性。'
          : undefined,
    };
  }

  public async startRun(req: CreateRunRequest): Promise<RunRecord> {
    const prompt = req.prompt?.trim();
    if (!prompt) {
      throw new Error('任务指令 prompt 不能为空');
    }

    if (
      req.codexModel !== undefined &&
      !isModelId(req.codexModel)
    ) {
      throw new Error('Codex 模型 ID 格式无效');
    }
    if (req.modelFallbackPolicy !== undefined &&
        req.modelFallbackPolicy !== 'strict' && req.modelFallbackPolicy !== 'fallback_same_agent') {
      throw new Error('模型匹配策略无效');
    }
    if (req.contextMode !== undefined &&
        req.contextMode !== 'standard' && req.contextMode !== 'lightweight') {
      throw new Error('上下文模式无效，仅支持 standard 或 lightweight');
    }

    if (req.preflightFingerprint) {
      const currentFingerprint = this.doctor.getConfigFingerprint();
      if (req.preflightFingerprint !== currentFingerprint) {
        throw new Error('STALE_PREFLIGHT: 预览后 Agent 配置或启用状态已发生变化，请刷新发车预检后再启动。');
      }
    }

    const workspacePath = req.workspacePath?.trim()
      ? req.workspacePath.trim()
      : this.store.getWorkspaceState().currentPath;

    const hasExplicitPreflight = Boolean(
      req.preflightFingerprint || req.enforcePreflight || (req.preflightResolutions && req.preflightResolutions.length > 0),
    );
    const preflightReport = await this.preflightRun(req);
    const resolutionMap = new Map<string, PreflightStepResolution>();
    for (const r of req.preflightResolutions ?? []) {
      if (r && typeof r.stepId === 'string' && r.stepId.trim()) {
        resolutionMap.set(r.stepId.trim(), r);
      }
    }

    const preflightByStepId = new Map<string, PreflightStepCheck>();
    for (const sc of preflightReport.steps) {
      preflightByStepId.set(sc.stepId, sc);
    }

    // Always reject disabled agents & invalid preflight resolutions on backend
    for (const sc of preflightReport.steps) {
      if (sc.status === 'skipped') continue;
      for (const reason of sc.blockingReasons) {
        if (
          reason.includes('已停用') ||
          reason.includes('不存在') ||
          reason.includes('不允许跳过') ||
          reason.includes('不允许替换') ||
          reason.includes('未指定备选') ||
          reason.includes('格式无效') ||
          reason.includes('不支持指定模型')
        ) {
          throw new Error(`步骤「${sc.stepName}」无法启动：${reason}`);
        }
      }
    }
    if (preflightReport.steps.every((s) => s.status === 'skipped')) {
      throw new Error('至少需要保留 1 个未跳过的执行步骤');
    }
    if (hasExplicitPreflight && !preflightReport.canLaunch) {
      throw new Error(`发车前预检未通过：${preflightReport.blockingReasons.join('；')}`);
    }

    this.hubManager.initHub(workspacePath);

    const stepDefs = new Map<string, PipelineStepDef>();
    let steps: StepExecution[] = [];
    let pipelineName = '动态自由交棒 (Dynamic)';
    let pipelineId = req.pipelineId;
    let entryAgentId = req.entryAgentId;

    if (req.mode === 'pipeline') {
      const resolved = this.resolvePipelineSteps(req, preflightByStepId);
      pipelineId = resolved.pipelineId;
      pipelineName = resolved.pipelineName;
      for (const [k, v] of resolved.stepDefs) {
        stepDefs.set(k, v);
      }
      steps = resolved.steps;
    } else {
      const entryCheck = preflightByStepId.get('dynamic-entry');
      const entry = entryCheck?.effectiveAgentId || req.entryAgentId || 'antigravity';
      if (!this.store.getAgent(entry)) {
        throw new Error(`未找到入口 Agent "${entry}"`);
      }
      const overrideRoleId = (req.entryRoleId || req.stepRoleOverrides?.['dynamic-entry'])?.trim();
      if (overrideRoleId && !this.store.getRole(overrideRoleId)) {
        throw new Error(`指定的入口角色帽子 "${overrideRoleId}" 不存在`);
      }
      entryAgentId = entry;
      const confirmedEntryModel = this.checkModelOverride(entryCheck?.requestedModel ?? req.entryModel, entry);
      const initialDef: PipelineStepDef = {
        id: 'dynamic-entry',
        name: `动态起点 (${entry})`,
        kind: 'handoff',
        agentId: entry,
        defaultRoleId: overrideRoleId || undefined,
        defaultModel: confirmedEntryModel,
        instruction: prompt,
        maxRounds: 1,
      };
      stepDefs.set(initialDef.id, initialDef);
      const entryStep = this.createStepExecution(initialDef, {
        roleId: overrideRoleId || undefined,
        model: confirmedEntryModel,
      });
      if (entryCheck && entryCheck.effectiveAgentId !== entryCheck.originalAgentId) {
        entryStep.substitutedFromAgentId = entryCheck.originalAgentId;
      }
      steps = [entryStep];
    }

    // Apply confirmed preflight decisions (skip, substitute, pinned model & partner) identically to execution steps
    if (req.mode === 'pipeline') {
      for (const step of steps) {
        const sc = preflightByStepId.get(step.stepDefId);
        if (!sc) continue;
        const def = stepDefs.get(step.stepDefId);
        if (sc.status === 'skipped') {
          step.status = 'skipped';
          step.skippedReason = '发车前已显式跳过此可选步骤';
          continue;
        }
        if (sc.effectiveAgentId !== sc.originalAgentId) {
          step.substitutedFromAgentId = sc.originalAgentId;
        }
        step.agentId = sc.effectiveAgentId;
        step.requestedModel = sc.requestedModel
          ? this.checkModelOverride(sc.requestedModel, sc.effectiveAgentId)
          : undefined;
        if (step.kind === 'negotiate') {
          const nextPartnerId = sc.partnerAgentId || step.partnerAgentId || 'codex';
          step.partnerAgentId = nextPartnerId;
          step.partnerModel = sc.partnerModel
            ? this.checkModelOverride(sc.partnerModel, nextPartnerId)
            : undefined;
        }
        if (def) {
          stepDefs.set(step.stepDefId, {
            ...def,
            agentId: step.agentId,
            defaultModel: step.requestedModel,
            ...(step.kind === 'negotiate'
              ? { partnerAgentId: step.partnerAgentId, partnerModel: step.partnerModel }
              : {}),
          });
        }
      }
    }

    const preflightSnapshot: RunPreflightSnapshot = {
      configFingerprint: preflightReport.configFingerprint,
      checkedAt: preflightReport.checkedAt,
      stepDecisions: preflightReport.steps.map((sc) => ({
        stepId: sc.stepId,
        stepName: sc.stepName,
        action:
          sc.status === 'skipped'
            ? 'skip'
            : sc.effectiveAgentId !== sc.originalAgentId
              ? 'substitute'
              : 'run',
        originalAgentId: sc.originalAgentId,
        effectiveAgentId: sc.effectiveAgentId,
        requestedModel: sc.requestedModel,
      })),
    };

    const now = new Date().toISOString();
    const maxHops = req.maxHops && req.maxHops > 0 ? req.maxHops : 10;
    const runId = `run_${crypto.randomUUID().slice(0, 8)}`;
    const { relPath: handoffRecordPath } = this.hubManager.initRunRecord(
      workspacePath,
      runId,
      pipelineName,
      prompt,
    );
    const run: RunRecord = {
      id: runId,
      workspacePath,
      mode: req.mode,
      pipelineId,
      pipelineName,
      customSteps: req.mode === 'pipeline' ? structuredClone(Array.from(stepDefs.values())) : undefined,
      preflightSnapshot,
      entryAgentId,
      codexModel: req.codexModel,
      modelFallbackPolicy: req.modelFallbackPolicy ?? 'strict',
      resumeFallbackPolicy: req.resumeFallbackPolicy ?? 'pause_on_fail',
      contextMode: req.contextMode ?? 'standard',
      handoffRecordPath,
      prompt,
      simulationMode: req.simulationMode ?? false,
      autoApprove: req.autoApprove ?? true,
      status: 'running',
      currentStepIndex: 0,
      maxHops,
      hopsUsed: 0,
      turns: [],
      telemetrySummary: computeRunTelemetrySummary({
        turns: [],
        simulationMode: req.simulationMode ?? false,
        events: [],
        createdAt: now,
        updatedAt: now,
        status: 'running',
      }),
      steps,
      events: [],
      createdAt: now,
      updatedAt: now,
    };

    this.store.saveRun(run);

    const control: ActiveRunControl = {
      abortController: new AbortController(),
      pauseRequested: false,
      cancelRequested: false,
      circuitBreaker: new CircuitBreaker({ maxHops, maxTurns: maxHops * 3 }),
      stepDefs,
    };
    this.activeControls.set(run.id, control);

    const startMsg = this.hubManager.appendPublicMessage(workspacePath, {
      authorId: 'system',
      authorName: 'AgentRelay 引擎',
      kind: 'broadcast',
      content: `启动任务 [${run.pipelineName}] (${run.simulationMode ? '演练模式' : '真实模式'}): ${prompt.slice(0, 100)}`,
      runId: run.id,
    });
    this.callbacks.onPublicMessage?.(startMsg);
    this.emitIndexUpdated(workspacePath);
    this.callbacks.onRunUpdated?.(structuredClone(run));

    this.launchExecution(run.id, control);

    return structuredClone(run);
  }

  public async pauseRun(runId: string): Promise<RunRecord> {
    return this.stopRun(runId, false);
  }

  public async cancelRun(runId: string): Promise<RunRecord> {
    return this.stopRun(runId, true);
  }

  private async stopRun(runId: string, cancel: boolean): Promise<RunRecord> {
    let run = this.store.getRun(runId);
    if (!run) {
      throw new Error(`未找到运行记录 "${runId}"`);
    }
    const control = this.activeControls.get(runId);
    if (run.status === 'completed' || run.status === 'cancelled' || run.status === 'failed') {
      return run;
    }
    if (!cancel && (run.status === 'paused' || run.status === 'cancelling')) return run;

    const stoppingStatus = cancel ? 'cancelling' : 'pausing';
    if (run.status !== stoppingStatus) {
      run.status = stoppingStatus;
      run.updatedAt = new Date().toISOString();
      this.saveAndBroadcastRun(run);
      if (control) {
        control.pauseRequested = !cancel;
        control.cancelRequested = cancel;
        control.abortController.abort();
      }
    }
    if (!control && run.steps[run.currentStepIndex]?.standbyTaskId) {
      const task = this.activeStandbyTask(run);
      if (task) await this.registry.standby.waitForResult(task, () => undefined, AbortSignal.abort());
    }
    await control?.runningPromise;
    run = this.store.getRun(runId) ?? run;
    if (run.status !== stoppingStatus) return run;

    run.status = cancel ? 'cancelled' : 'paused';
    run.humanPrompt = cancel ? undefined : '任务已由用户手动暂停';
    run.updatedAt = new Date().toISOString();
    const activeStep = run.steps[run.currentStepIndex];
    if (cancel && activeStep && (activeStep.status === 'running' || activeStep.status === 'waiting_human')) {
      activeStep.status = 'failed';
      activeStep.error = '任务已被用户紧急停止';
      activeStep.finishedAt = run.updatedAt;
    }
    this.saveAndBroadcastRun(run);
    if (cancel) {
      this.activeControls.delete(runId);
      this.emitNotification(run.id, 'warning', '任务已停止', `运行 ${run.id} 已被用户手动终止。`);
    }
    return run;
  }

  public async resumeRun(runId: string, req: ResumeRunRequest): Promise<RunRecord> {
    let run = this.store.getRun(runId);
    if (!run) {
      throw new Error(`未找到运行记录 "${runId}"`);
    }
    if (run.status !== 'waiting_human' && run.status !== 'paused') {
      throw new Error(`当前状态 "${run.status}" 不可恢复`);
    }
    const desktopTask = this.activeStandbyTask(run);
    const replaceAttempt = req.action !== 'approve' || Boolean(req.feedback || req.nextAgentId);
    if (desktopTask?.status === 'claimed' && (replaceAttempt || run.steps[run.currentStepIndex]?.kind === 'negotiate')) {
      throw new Error('桌面正在处理当前任务，请先在桌面端停止，并提交结果或失败状态。');
    }
    if (desktopTask?.status === 'pending' && (replaceAttempt || run.steps[run.currentStepIndex]?.kind === 'negotiate')) {
      this.hubManager.cancelPendingHandoff(run.workspacePath, desktopTask.id);
      this.registry.standby.notify(run.workspacePath);
    }
    await this.activeControls.get(runId)?.runningPromise;
    run = this.store.getRun(runId) ?? run;
    if (run.status !== 'waiting_human' && run.status !== 'paused') {
      throw new Error(`当前状态 "${run.status}" 不可恢复`);
    }

    if (req.action === 'reject') {
      run.status = 'cancelled';
      run.humanPrompt = undefined;
      run.updatedAt = new Date().toISOString();
      const curStep = run.steps[run.currentStepIndex];
      if (curStep) {
        this.appendStepEvidence(curStep, {
          round: Math.max(curStep.round, 1),
          criterion: '人工审批决策',
          verdict: 'rejected',
          source: 'human_approval',
          summary: req.feedback || '人工拒绝继续执行',
          required: true,
          handoffFilePath: curStep.outputHandoffFilePath,
        });
        curStep.acceptanceStatus = 'unsatisfied';
        curStep.acceptanceReason = req.feedback || '人工拒绝继续执行';
        curStep.status = 'rejected';
        curStep.error = req.feedback || '人工拒绝继续执行';
        curStep.finishedAt = run.updatedAt;
      }
      this.store.saveRun(run);
      const msg = this.hubManager.appendPublicMessage(run.workspacePath, {
        authorId: 'human',
        authorName: '人类指挥官',
        kind: 'decision',
        content: `已拒绝并终止任务: ${req.feedback || '无附加说明'}`,
        runId: run.id,
      });
      this.callbacks.onPublicMessage?.(msg);
      this.callbacks.onRunUpdated?.(structuredClone(run));
      this.activeControls.delete(runId);
      return run;
    }

    const feedback = req.feedback?.trim();
    if (feedback) {
      const msg = this.hubManager.appendPublicMessage(run.workspacePath, {
        authorId: 'human',
        authorName: '人类指挥官',
        kind: 'decision',
        content: `人工介入指令 (${req.action}): ${feedback}`,
        runId: run.id,
      });
      this.hubManager.updateRunRecord(run.workspacePath, run.id, {
        humanConstraints: [`[${req.action}] ${feedback}`],
      });
      this.callbacks.onPublicMessage?.(msg);
      this.emitIndexUpdated(run.workspacePath);
    }

    const curStep = run.steps[run.currentStepIndex];
    if (curStep) {
      if (replaceAttempt || curStep.kind === 'negotiate' || desktopTask?.status === 'failed') {
        curStep.standbyTaskId = undefined;
        curStep.standbyRound = undefined;
      } else if (desktopTask && curStep.standbyRound !== undefined && run.status === 'paused') {
        curStep.round = Math.max(curStep.standbyRound - 1, 0);
      }
      if (feedback) {
        curStep.humanFeedback = feedback;
        if (!curStep.handoffFilePath) {
          curStep.handoffNote = feedback;
        }
      }
      if (req.nextAgentId) {
        if (req.nextAgentId !== curStep.agentId) {
          curStep.requestedModel = undefined;
          curStep.actualModel = undefined;
          curStep.cliSessionId = undefined;
          curStep.sessionBinding = undefined;
          curStep.resumedSession = undefined;
        }
        curStep.agentId = req.nextAgentId;
      }
      // If step was waiting_human due to [NEED_HUMAN] or gate failure, mark it ready to re-run or advance
      if (curStep.status === 'waiting_human') {
        if (curStep.awaitingFreshRetry) {
          // Never skip an unfinished step that paused because session resume failed;
          // approve/inject both re-run this step with a fresh session + run handoff record.
          curStep.awaitingFreshRetry = false;
          curStep.cliSessionId = undefined;
          curStep.sessionBinding = undefined;
          curStep.resumedSession = false;
          curStep.status = 'pending';
          if (run.mode === 'dynamic') run.steps.length = run.currentStepIndex + 1;
        } else if (req.action === 'approve' && !feedback && !req.nextAgentId) {
          // Approve current step completion and move to next active (non-skipped) step
          this.appendStepEvidence(curStep, {
            round: Math.max(curStep.round, 1),
            criterion: '人工审批放行',
            verdict: 'approved',
            source: 'human_approval',
            summary: '人类指挥官审批确认放行当前步骤',
            required: false,
            handoffFilePath: curStep.outputHandoffFilePath,
          });
          curStep.acceptanceStatus = 'satisfied';
          curStep.acceptanceReason = undefined;
          curStep.status = 'completed';
          curStep.finishedAt = new Date().toISOString();
          const nextActive = this.findNextActiveStep(run, run.currentStepIndex);
          if (nextActive) {
            if (curStep.outputHandoffFilePath && nextActive.handoffFilePath !== curStep.outputHandoffFilePath) {
              let verbatim = curStep.summary || '';
              try {
                verbatim = this.hubManager.readHubFile(run.workspacePath, curStep.outputHandoffFilePath);
              } catch {
                // fallback to summary if file unavailable
              }
              this.applyStepHandoff(run, curStep, nextActive, verbatim, {
                existingRelPath: curStep.outputHandoffFilePath,
              });
              this.hubManager.updateRunRecord(run.workspacePath, run.id, {
                nextStep: `人工审批放行，交棒给 ${nextActive.agentId} 执行「${nextActive.name}」（交接原文: .agent-hub/${nextActive.handoffFilePath}）`,
              });
            }
            run.currentStepIndex += 1;
          } else {
            run.status = 'completed';
            run.humanPrompt = undefined;
            run.updatedAt = new Date().toISOString();
            this.store.saveRun(run);
            this.callbacks.onRunUpdated?.(structuredClone(run));
            this.activeControls.delete(runId);
            this.emitNotification(run.id, 'success', '任务全部完成', `运行 ${run.id} 经人工审批后完成。`);
            return run;
          }
        } else {
          curStep.status = 'pending';
          if (run.mode === 'dynamic') run.steps.length = run.currentStepIndex + 1;
        }
      } else if (curStep.status === 'running') {
        curStep.status = 'pending';
      }
    }

    run.status = 'running';
    run.humanPrompt = undefined;
    run.updatedAt = new Date().toISOString();
    this.store.saveRun(run);

    let control = this.activeControls.get(runId);
    if (!control) {
      const stepDefs = new Map<string, PipelineStepDef>();
      if (Array.isArray(run.customSteps) && run.customSteps.length > 0) {
        for (const def of run.customSteps) stepDefs.set(def.id, def);
      } else {
        const template = run.pipelineId ? this.store.getPipeline(run.pipelineId) : undefined;
        if (template) {
          for (const def of template.steps) stepDefs.set(def.id, def);
        }
      }
      control = {
        abortController: new AbortController(),
        pauseRequested: false,
        cancelRequested: false,
        circuitBreaker: new CircuitBreaker({ maxHops: run.maxHops, maxTurns: run.maxHops * 3 }),
        stepDefs,
      };
      this.activeControls.set(runId, control);
    } else {
      control.abortController = new AbortController();
      control.pauseRequested = false;
      control.cancelRequested = false;
    }

    this.callbacks.onRunUpdated?.(structuredClone(run));
    this.launchExecution(runId, control);

    return run;
  }

  public async waitForRunCompletion(runId: string): Promise<RunRecord | undefined> {
    const control = this.activeControls.get(runId);
    if (control?.runningPromise) {
      await control.runningPromise;
    }
    return this.store.getRun(runId);
  }

  public hasActiveRuns(): boolean {
    if ([...this.activeControls.values()].some((control) => Boolean(control.runningPromise))) {
      return true;
    }
    return this.store.getRuns().some(
      (run) =>
        run.status === 'running' ||
        run.status === 'waiting_worker' ||
        run.status === 'pausing' ||
        run.status === 'cancelling',
    );
  }

  public async close(): Promise<void> {
    const controls = [...this.activeControls];
    for (const [runId, control] of controls) {
      const run = this.store.getRun(runId);
      if (!run || !['running', 'waiting_worker', 'pausing', 'cancelling'].includes(run.status)) continue;
      const task = this.activeStandbyTask(run);
      run.status = 'paused';
      run.humanPrompt = '控制塔已停止执行。启动后可在这里恢复任务。';
      run.updatedAt = new Date().toISOString();
      this.saveAndBroadcastRun(run);
      if (task?.status !== 'pending' && task?.status !== 'claimed') control.abortController.abort();
    }
    this.registry.standby.close();
    await Promise.allSettled(controls.map(([, control]) => control.runningPromise));
  }

  private launchExecution(runId: string, control: ActiveRunControl): void {
    const promise = this.executeRunLoop(runId)
      .catch((err) => this.failRunUnexpectedly(runId, err))
      .finally(() => {
        if (control.runningPromise === promise) {
          control.runningPromise = undefined;
        }
        const status = this.store.getRun(runId)?.status;
        if (status === 'completed' || status === 'failed') this.activeControls.delete(runId);
      });
    control.runningPromise = promise;
  }

  private failRunUnexpectedly(runId: string, err: unknown): void {
    const run = this.store.getRun(runId);
    if (!run || (run.status !== 'running' && run.status !== 'waiting_worker')) return;
    const message = err instanceof Error ? err.message : String(err);
    run.status = 'failed';
    run.humanPrompt = message;
    run.updatedAt = new Date().toISOString();
    const curStep = run.steps[run.currentStepIndex];
    if (curStep && curStep.status === 'running') {
      curStep.status = 'failed';
      curStep.error = message;
      curStep.finishedAt = run.updatedAt;
    }
    this.store.saveRun(run);
    this.callbacks.onRunUpdated?.(structuredClone(run));
    this.emitNotification(runId, 'error', '任务执行异常', message);
  }

  private async executeRunLoop(runId: string): Promise<void> {
    const control = this.activeControls.get(runId);
    if (!control) return;

    while (true) {
      const run = this.store.getRun(runId);
      if (!run) break;
      if (control.cancelRequested || run.status === 'cancelled') break;
      if (control.pauseRequested || run.status === 'paused') break;
      if (run.status === 'waiting_human' || run.status === 'completed' || run.status === 'failed') {
        break;
      }

      if (run.currentStepIndex >= run.steps.length) {
        run.status = 'completed';
        run.updatedAt = new Date().toISOString();
        this.store.saveRun(run);
        this.callbacks.onRunUpdated?.(structuredClone(run));
        this.emitNotification(run.id, 'success', '流水线全部完成', `${run.pipelineName} 已全部执行完毕。`);
        break;
      }

      const step = run.steps[run.currentStepIndex];
      if (step.status === 'skipped') {
        run.currentStepIndex += 1;
        run.updatedAt = new Date().toISOString();
        this.saveAndBroadcastRun(run);
        continue;
      }
      const stepDef = control.stepDefs.get(step.stepDefId);

      try {
        await this.workspaceLock.withLock(run.workspacePath, async () => {
          if (run.mode === 'pipeline' && step.kind === 'negotiate') {
            await this.executeNegotiateStep(run, step, stepDef, control);
          } else if (run.mode === 'pipeline' && step.kind === 'review') {
            await this.executeReviewStep(run, step, stepDef, control);
          } else if (run.mode === 'dynamic') {
            await this.executeDynamicStep(run, step, control);
          } else {
            await this.executeHandoffStep(run, step, stepDef, control);
          }
        }, control.abortController.signal);
      } catch (err) {
        if (err instanceof GuardrailError) {
          if (err.code === 'ABORTED' && (control.pauseRequested || control.cancelRequested)) {
            break;
          }
          const latest = this.store.getRun(runId);
          if (latest) {
            latest.status = 'failed';
            latest.humanPrompt = err.message;
            latest.updatedAt = new Date().toISOString();
            const activeStep = latest.steps[latest.currentStepIndex];
            if (activeStep) {
              activeStep.status = 'failed';
              activeStep.error = err.message;
              activeStep.finishedAt = latest.updatedAt;
            }
            this.store.saveRun(latest);
            this.callbacks.onRunUpdated?.(structuredClone(latest));
            this.emitNotification(runId, 'error', '触发安全护栏熔断', err.message);
          }
          break;
        }
        throw err;
      }
    }
  }

  private async runAgentTurn(options: {
    run: RunRecord;
    step: StepExecution;
    agent: AgentConfig;
    instruction: string;
    control: ActiveRunControl;
    role: 'primary' | 'partner' | 'diplomat' | 'counterpart';
    forceLgtmInSim?: boolean;
  }): Promise<TurnResult> {
    const { run, step, agent, instruction, control, role, forceLgtmInSim } = options;

    if (!agent.enabled) {
      throw new Error(`Agent "${agent.name}" (${agent.id}) 已被禁用`);
    }

    control.circuitBreaker.recordTurn();

    const effectiveCooldown = run.simulationMode
      ? this.simCooldownMs ?? Math.min(agent.cooldownMs, 80)
      : agent.cooldownMs;

    await this.cooldowns.waitIfNeeded(
      agent.id,
      effectiveCooldown,
      control.abortController.signal,
      (waitMs) => {
        this.recordAgentEvent(run.id, {
          runId: run.id,
          stepId: step.id,
          agentId: agent.id,
          type: 'status',
              content: `等待调用冷却 ${waitMs}ms…`,
        });
      },
    );

    const activeRoleId =
      role === 'counterpart'
        ? step.partnerRoleId || agent.defaultRoleId
        : step.roleId || agent.defaultRoleId;
    const activeRole = activeRoleId ? this.store.getRole(activeRoleId) : undefined;
    const requestedModel = (role === 'counterpart' ? step.partnerModel : step.requestedModel) ||
      (agent.driver === 'codex-cli' ? run.codexModel : undefined) ||
      (supportsModelSelection(agent) ? agent.model : undefined);
    if (requestedModel) this.checkModelOverride(requestedModel, agent.id);
    if (role === 'counterpart') step.partnerModel = requestedModel;
    else step.requestedModel = requestedModel;

    let emittedIntentActivity = false;
    let emittedDoneActivity = false;
    let capturedIntent: string | undefined;
    let capturedDidWhat: string | undefined;

    const activeStepDef = control.stepDefs.get(step.stepDefId);
    const signal = control.abortController.signal;
    signal.throwIfAborted();

    const effectiveDriver =
      run.simulationMode || agent.mode === 'simulate' ? 'simulator' : agent.driver;
    const canAttemptResume =
      role === 'primary' &&
      Boolean(step.cliSessionId) &&
      (run.simulationMode ||
        agent.driver === 'codex-cli' ||
        agent.driver === 'claude-cli' ||
        agent.driver === 'antigravity-cli');
    let activeResumeSessionId = canAttemptResume ? step.cliSessionId : undefined;
    let usedResumeSession = Boolean(activeResumeSessionId);

    const runExecute = async (resumeSessionId?: string) => {
      const assembled = await this.assemblePrompt(
        run,
        step,
        agent,
        instruction,
        role,
        activeStepDef,
        resumeSessionId,
      );
      signal.throwIfAborted();

      if (assembled.overflow || assembled.handoffReadError) {
        return {
          overflow: assembled.overflow,
          handoffReadError: assembled.handoffReadError,
          lastDeliveredSeq: undefined as number | undefined,
          deliverySnapshot: assembled.deliverySnapshot,
          result: undefined,
          turnRecord: undefined,
        };
      }

      const turnStartedMs = Date.now();
      const turnRecord: TurnExecutionRecord = {
        id: `turn_${crypto.randomUUID().slice(0, 8)}`,
        runId: run.id,
        stepId: step.id,
        stepDefId: step.stepDefId,
        round: step.round,
        agentId: agent.id,
        role,
        driver: effectiveDriver,
        requestedModel,
        cliSessionId: resumeSessionId,
        resumedSession: Boolean(resumeSessionId),
        status: 'running',
        startedAt: new Date(turnStartedMs).toISOString(),
        reconnectCount: 0,
        logEventCount: 0,
        contextBreakdown: assembled.contextBreakdown,
      };
      this.upsertRunTurn(run.id, turnRecord);

      const effectiveModelFallbackPolicy = activeStepDef?.strictModel ? 'strict' : run.modelFallbackPolicy;

      const res = await this.registry.execute(
        {
          runId: run.id,
          stepId: step.id,
          turnId: turnRecord.id,
          workspacePath: run.workspacePath,
          prompt: assembled.prompt,
          agent,
          modelOverride: requestedModel,
          modelFallbackPolicy: effectiveModelFallbackPolicy,
          resumeSessionId,
          onSessionId: (sid) => {
            if (!sid) return;
            turnRecord.cliSessionId = sid;
            if (role === 'counterpart') return;
            step.cliSessionId = sid;
            const latest = this.store.getRun(run.id);
            const storedStep = latest?.steps[latest.currentStepIndex];
            if (latest && storedStep?.id === step.id && storedStep.cliSessionId !== sid) {
              storedStep.cliSessionId = sid;
              latest.updatedAt = new Date().toISOString();
              this.saveAndBroadcastRun(latest);
            }
          },
          handoffTaskId: step.standbyRound === step.round ? step.standbyTaskId : undefined,
          onHandoffChanged: (task) => {
            step.standbyTaskId = task.id;
            step.standbyRound = step.round;
            const latest = this.store.getRun(run.id);
            if (!latest || signal.aborted || !['running', 'waiting_worker'].includes(latest.status)) return;
            latest.steps[latest.currentStepIndex] = structuredClone(step);
            latest.status = task.status === 'pending' ? 'waiting_worker' : 'running';
            latest.humanPrompt = task.status === 'pending'
              ? `等待 ${agent.name}${requestedModel ? ` · ${requestedModel}` : ''} 待命端领取，可在 MCP 桥接中复制待命指令。`
              : undefined;
            latest.updatedAt = new Date().toISOString();
            this.saveAndBroadcastRun(latest);
          },
          signal,
          round: step.round,
          kind: step.kind,
          role,
          roleId: activeRole?.id,
          roleName: activeRole?.name,
          roleIcon: activeRole?.icon,
          partnerAgentId: step.partnerAgentId,
          mode: run.mode,
          userPrompt: run.prompt,
          forceLgtmInSim,
          onEvent: (ev) => {
            // Strictly drop any upstream thinking / CoT events
            if (signal.aborted || ev.type === 'thinking') {
              return;
            }
            turnRecord.logEventCount += 1;
            if (ev.type === 'reconnect') {
              turnRecord.reconnectCount += 1;
            }
            if (ev.type === 'activity') {
              const phase = ev.meta?.phase;
              if (phase === 'intent') {
                emittedIntentActivity = true;
                capturedIntent = ev.content;
              } else if (phase === 'done') {
                emittedDoneActivity = true;
                capturedDidWhat = ev.content;
              }
            }
            this.recordAgentEvent(run.id, { ...ev, turnId: ev.turnId ?? turnRecord.id });
            if (ev.type === 'file_changed') {
              this.emitIndexUpdated(run.workspacePath);
            }
          },
        },
        run.simulationMode,
      );

      turnRecord.finishedAt = new Date().toISOString();
      turnRecord.durationMs = res.durationMs ?? Math.max(0, Date.now() - turnStartedMs);
      turnRecord.reconnectCount = Math.max(turnRecord.reconnectCount, res.reconnectCount ?? 0);
      turnRecord.logEventCount = Math.max(turnRecord.logEventCount, res.logEventCount ?? 0);
      turnRecord.actualModel = res.actualModel;
      if (res.sessionId) turnRecord.cliSessionId = res.sessionId;
      turnRecord.usage = res.usage;
      turnRecord.missingTerminalReceipt = res.missingTerminalReceipt;
      turnRecord.error = res.error;
      turnRecord.status = signal.aborted
        ? 'aborted'
        : res.missingTerminalReceipt
          ? 'unknown'
          : res.error
            ? 'failed'
            : 'completed';
      this.upsertRunTurn(run.id, turnRecord);

      return {
        overflow: undefined,
        handoffReadError: undefined,
        result: res,
        turnRecord,
        lastDeliveredSeq: assembled.lastDeliveredSeq,
        deliverySnapshot: assembled.deliverySnapshot,
      };
    };

    const markUnexecutedNeedHuman = (needHumanMsg: string): TurnResult => {
      step.awaitingFreshRetry = true;
      const recordedForBlocked = this.store.getRun(run.id);
      const stepForBlocked = recordedForBlocked?.steps[recordedForBlocked.currentStepIndex];
      if (recordedForBlocked && stepForBlocked?.id === step.id) {
        stepForBlocked.awaitingFreshRetry = true;
        this.saveAndBroadcastRun(recordedForBlocked);
      }
      return { output: needHumanMsg };
    };

    const formatPreExecBlock = (outcome: {
      overflow?: { filePath: string; actualChars: number; maxChars: number };
      handoffReadError?: { filePath: string; reason: string };
    }): TurnResult | undefined => {
      if (outcome.overflow) {
        const { filePath, actualChars, maxChars } = outcome.overflow;
        const overflowChars = actualChars - maxChars;
        return markUnexecutedNeedHuman(
          `[NEED_HUMAN: API Agent「${agent.name}」无法直接读取本地文件，而交接原文 .agent-hub/${filePath} 长度为 ${actualChars} 字符，超出当前可用输入上限 ${maxChars} 字符（超出 ${overflowChars} 字符）。为避免静默截断丢失关键内容，本步尚未执行并已暂停等待处理：请精简上游交接、拆分子任务，或更换支持读取工作区文件的 CLI Agent 后再重新执行本步（直接批准也不会跳过未执行步骤）。]`,
        );
      }
      if (outcome.handoffReadError) {
        const { filePath, reason } = outcome.handoffReadError;
        return markUnexecutedNeedHuman(
          `[NEED_HUMAN: API Agent「${agent.name}」无法直接读取本地文件，且读取必需交接原文 .agent-hub/${filePath} 失败（${reason}）。为避免缺少必要内容继续执行，本步尚未执行并已暂停等待处理：请恢复该交接文件，或更换 Agent / 补充说明后再重新执行本步（直接批准也不会跳过未执行步骤）。]`,
        );
      }
      return undefined;
    };

    let execOutcome = await runExecute(activeResumeSessionId);
    signal.throwIfAborted();

    const preExecBlock1 = formatPreExecBlock(execOutcome);
    if (preExecBlock1) return preExecBlock1;

    let result = execOutcome.result!;
    let turnRecord = execOutcome.turnRecord!;
    let lastDeliveredSeq = execOutcome.lastDeliveredSeq;
    let deliverySnapshot = execOutcome.deliverySnapshot;

    if (result.error && result.resumeFailed && activeResumeSessionId) {
      const failedSessionId = activeResumeSessionId;
      const policy = run.resumeFallbackPolicy ?? 'pause_on_fail';
      step.cliSessionId = undefined;
      step.sessionBinding = undefined;
      step.resumedSession = false;
      const recordedBeforeFallback = this.store.getRun(run.id);
      const stepBeforeFallback = recordedBeforeFallback?.steps[recordedBeforeFallback.currentStepIndex];
      if (recordedBeforeFallback && stepBeforeFallback?.id === step.id) {
        stepBeforeFallback.cliSessionId = undefined;
        stepBeforeFallback.sessionBinding = undefined;
        stepBeforeFallback.resumedSession = false;
        this.saveAndBroadcastRun(recordedBeforeFallback);
      }

      if (policy === 'fallback_fresh') {
        this.recordAgentEvent(run.id, {
          runId: run.id,
          stepId: step.id,
          turnId: turnRecord.id,
          agentId: agent.id,
          type: 'status',
          content: `原会话 (${failedSessionId.slice(0, 12)}…) 续接失败，已按「轻量自动兜底」策略重新组装完整上下文并新开会话重试。`,
        });
        activeResumeSessionId = undefined;
        usedResumeSession = false;
        execOutcome = await runExecute(undefined);
        signal.throwIfAborted();
        const preExecBlock2 = formatPreExecBlock(execOutcome);
        if (preExecBlock2) return preExecBlock2;
        result = execOutcome.result!;
        turnRecord = execOutcome.turnRecord!;
        lastDeliveredSeq = execOutcome.lastDeliveredSeq;
        deliverySnapshot = execOutcome.deliverySnapshot;
      } else {
        step.awaitingFreshRetry = true;
        const recordedForPause = this.store.getRun(run.id);
        const stepForPause = recordedForPause?.steps[recordedForPause.currentStepIndex];
        if (recordedForPause && stepForPause?.id === step.id) {
          stepForPause.awaitingFreshRetry = true;
          this.saveAndBroadcastRun(recordedForPause);
        }
        this.recordAgentEvent(run.id, {
          runId: run.id,
          stepId: step.id,
          turnId: turnRecord.id,
          agentId: agent.id,
          type: 'status',
          content: `原会话 (${failedSessionId.slice(0, 12)}…) 续接失败，已按「重要任务严格暂停」策略交由人工决策。`,
        });
        const needHumanMsg = `[NEED_HUMAN: 步骤「${step.name}」原会话 (${failedSessionId}) 续接失败（${result.error}）。为避免丢失上下文影响质量，已暂停等待你决定：点击「批准继续」或「补充指令并重跑」将携带 .agent-hub/runs/${run.id}/decisions.md 交接记录新开会话重新执行本步（不会跳过），或点击「拒绝并终止」。]`;
        return { output: needHumanMsg };
      }
    }

    this.cooldowns.markInvoked(agent.id);
    signal.throwIfAborted();
    if (result.missingTerminalReceipt) {
      step.outcomeUnknown = true;
      const recordedUnknown = this.store.getRun(run.id);
      const stepUnknown = recordedUnknown?.steps[recordedUnknown.currentStepIndex];
      if (recordedUnknown && stepUnknown?.id === step.id) {
        stepUnknown.outcomeUnknown = true;
        this.saveAndBroadcastRun(recordedUnknown);
      }
      const unknownMsg = `[NEED_HUMAN: 步骤「${step.name}」回合因底层断线且缺少终态回执，结果未知（已保留 ${turnRecord.logEventCount} 条日志与 ${turnRecord.reconnectCount} 次重连记录）。请核对日志后选择「补充指令并重试 / 重新执行当前步骤」或人工确认继续。]`;
      return { output: unknownMsg };
    }
    if (result.error) throw new Error(result.error);
    step.outcomeUnknown = false;
    step.humanFeedback = undefined;
    if (role === 'counterpart') step.partnerActualModel = result.actualModel;
    else {
      step.actualModel = result.actualModel;
      if (result.sessionId) {
        step.cliSessionId = result.sessionId;
      }
      step.resumedSession = usedResumeSession;
    }
    const recorded = this.store.getRun(run.id);
    const executedStep = recorded?.steps[recorded.currentStepIndex];
    if (recorded && executedStep?.id === step.id) {
      Object.assign(executedStep, {
        requestedModel: step.requestedModel, actualModel: step.actualModel,
        partnerModel: step.partnerModel, partnerActualModel: step.partnerActualModel,
        cliSessionId: step.cliSessionId, resumedSession: step.resumedSession,
        humanFeedback: step.humanFeedback,
      });
      this.saveAndBroadcastRun(recorded);
    }
    if (lastDeliveredSeq !== undefined) {
      this.hubManager.markPublicRead(run.workspacePath, agent.id, lastDeliveredSeq);
    }

    const parsed = parseProtocolTags(result.output);
    const finalIntent = parsed.intent || capturedIntent;
    const finalDidWhat = parsed.didWhat || capturedDidWhat;

    if (finalIntent) {
      step.intent = finalIntent;
      if (!emittedIntentActivity) {
        this.recordAgentEvent(run.id, {
          runId: run.id,
          stepId: step.id,
          agentId: agent.id,
          type: 'activity',
          content: finalIntent,
          meta: {
            phase: 'intent',
            roleId: activeRole?.id,
            roleName: activeRole?.name,
            roleIcon: activeRole?.icon,
          },
        });
      }
    }

    if (finalDidWhat) {
      step.didWhat = finalDidWhat;
      if (!emittedDoneActivity) {
        this.recordAgentEvent(run.id, {
          runId: run.id,
          stepId: step.id,
          agentId: agent.id,
          type: 'activity',
          content: finalDidWhat,
          meta: {
            phase: 'done',
            roleId: activeRole?.id,
            roleName: activeRole?.name,
            roleIcon: activeRole?.icon,
          },
        });
      }
    }

    if (finalIntent || finalDidWhat) {
      const runToSync = this.store.getRun(run.id);
      const storedStep = runToSync?.steps[runToSync.currentStepIndex];
      if (runToSync && storedStep && storedStep.id === step.id) {
        if (finalIntent) storedStep.intent = finalIntent;
        if (finalDidWhat) storedStep.didWhat = finalDidWhat;
        runToSync.updatedAt = new Date().toISOString();
        this.saveAndBroadcastRun(runToSync);
      }
    }

    if (finalDidWhat) {
      const roleTag = activeRole ? ` · ${activeRole.icon} ${activeRole.name}` : '';
      const briefMsg = this.hubManager.appendPublicMessage(run.workspacePath, {
        authorId: agent.id,
        authorName: agent.name,
        kind: 'report',
        content: `[行动简报${roleTag}] ${finalDidWhat}`,
        runId: run.id,
      });
      this.callbacks.onPublicMessage?.(briefMsg);
      this.emitIndexUpdated(run.workspacePath);
    }

    if (
      parsed.decisions.length > 0 ||
      parsed.rejected.length > 0 ||
      parsed.verifications.length > 0 ||
      finalDidWhat
    ) {
      this.hubManager.updateRunRecord(run.workspacePath, run.id, {
        pipelineName: run.pipelineName,
        goal: run.prompt,
        decisions: parsed.decisions.length > 0
          ? parsed.decisions.map((d) => `[${agent.name}/${step.name}] ${d}`)
          : finalDidWhat
            ? [`[${agent.name}/${step.name}] ${finalDidWhat}`]
            : undefined,
        rejected: parsed.rejected.map((r) => `[${agent.name}/${step.name}] ${r}`),
        verifications: parsed.verifications.map((v) => `[${agent.name}/${step.name}] ${v}`),
      });
      this.emitIndexUpdated(run.workspacePath);
    }

    // Persist verified session binding AFTER the turn & runRecord updates succeed,
    // so only confirmed deliveries unlock incremental session resume on the next round.
    if (
      role === 'primary' &&
      step.cliSessionId &&
      (run.simulationMode ||
        agent.driver === 'codex-cli' ||
        agent.driver === 'claude-cli' ||
        agent.driver === 'antigravity-cli')
    ) {
      const latestRec = this.hubManager.getRunRecord(run.workspacePath, run.id);
      const latestRecMd = this.hubManager.getRunRecordMarkdown(run.workspacePath, run.id).trim();
      const nextBinding: StepSessionBinding = {
        sessionId: step.cliSessionId,
        runId: run.id,
        stepId: step.id,
        agentId: agent.id,
        workspacePath: run.workspacePath,
        driver: effectiveDriver,
        lastDeliveredRound: step.round,
        lastDeliveredHandoffFilePath: deliverySnapshot.handoffFilePath,
        lastRulesHash: deliverySnapshot.rulesHash,
        lastSystemPromptHash: deliverySnapshot.systemPromptHash,
        lastRolePromptHash: deliverySnapshot.rolePromptHash,
        lastDecisionsHash: this.hashText(latestRecMd),
        lastHumanConstraintCount: latestRec?.humanConstraints.length ?? deliverySnapshot.humanConstraintCount,
        lastRejectedCount: latestRec?.rejected.length ?? deliverySnapshot.rejectedCount,
        lastDecisionCount: latestRec?.decisions.length ?? deliverySnapshot.decisionCount,
        lastVerificationCount: latestRec?.verifications.length ?? deliverySnapshot.verificationCount,
        deliveredHumanConstraints: [...(latestRec?.humanConstraints ?? deliverySnapshot.deliveredHumanConstraints)],
        deliveredRejected: [...(latestRec?.rejected ?? deliverySnapshot.deliveredRejected)],
        deliveredDecisions: [...(latestRec?.decisions ?? deliverySnapshot.deliveredDecisions)],
        deliveredVerifications: [...(latestRec?.verifications ?? deliverySnapshot.deliveredVerifications)],
        roleId: activeRole?.id,
        contextMode: run.contextMode ?? 'standard',
      };
      step.sessionBinding = nextBinding;
      const runForBinding = this.store.getRun(run.id);
      const storedStepForBinding = runForBinding?.steps[runForBinding.currentStepIndex];
      if (runForBinding && storedStepForBinding?.id === step.id) {
        storedStepForBinding.sessionBinding = structuredClone(nextBinding);
        storedStepForBinding.cliSessionId = step.cliSessionId;
        runForBinding.updatedAt = new Date().toISOString();
        this.saveAndBroadcastRun(runForBinding);
      }
    }

    for (const note of parsed.publicNotes) {
      const pubMsg = this.hubManager.appendPublicMessage(run.workspacePath, {
        authorId: agent.id,
        authorName: agent.name,
        kind: 'report',
        content: note,
        runId: run.id,
      });
      this.callbacks.onPublicMessage?.(pubMsg);
    }
    if (parsed.publicNotes.length > 0) {
      this.emitIndexUpdated(run.workspacePath);
    }

    this.recordAgentEvent(run.id, {
      runId: run.id,
      stepId: step.id,
      agentId: agent.id,
      type: 'done',
      content: result.summary || `${agent.name} 完成本轮响应`,
    });

    return {
      output: result.output,
      summary: result.summary,
      handoffContent: result.handoffContent,
      artifactPaths: result.artifactPaths,
    };
  }

  private mergeArtifactPaths(base?: string[], extra?: string[]): string[] | undefined {
    const merged = Array.from(new Set([...(base ?? []), ...(extra ?? [])].filter(Boolean)));
    return merged.length > 0 ? merged : undefined;
  }

  private async executeHandoffStep(
    run: RunRecord,
    step: StepExecution,
    stepDef: PipelineStepDef | undefined,
    control: ActiveRunControl,
  ): Promise<void> {
    const agent = this.store.getAgent(step.agentId);
    if (!agent) {
      throw new Error(`步骤 "${step.name}" 指定的 Agent "${step.agentId}" 不存在`);
    }

    step.status = 'running';
    step.round += 1;
    step.startedAt = step.startedAt ?? new Date().toISOString();
    run.updatedAt = new Date().toISOString();
    this.saveAndBroadcastRun(run);

    const turn = await this.runAgentTurn({
      run,
      step,
      agent,
      instruction: stepDef?.instruction || run.prompt,
      control,
      role: 'primary',
    });

    if (control.pauseRequested || control.cancelRequested) return;

    const latestRun = this.store.getRun(run.id) ?? run;
    const latestStep = latestRun.steps[latestRun.currentStepIndex];
    const parsed = parseTurnOutcome(turn.output);
    const handoffText = turn.handoffContent ?? turn.output;
    const artifactPaths = this.mergeArtifactPaths(
      stepDef?.outputArtifact ? [`.agent-hub/public/${stepDef.outputArtifact}`] : undefined,
      turn.artifactPaths,
    );
    const nextStep = this.findNextActiveStep(latestRun, latestRun.currentStepIndex);
    const changedFiles = await this.collectStepChangedFiles(latestRun.id, latestStep.id, latestRun.workspacePath);
    const persistedHandoffPath = this.persistStepVerbatimOutput(latestRun, latestStep, agent.name, handoffText, {
      toAgentId: nextStep?.agentId,
      artifactPaths,
    });
    this.recordModelSelfReportEvidences(latestStep, turn.output, latestStep.round, persistedHandoffPath, changedFiles);

    if (parsed.needHuman) {
      if (stepDef?.gateCommand || stepDef?.acceptance?.requireGatePass) {
        this.recordGateNotRunEvidence(latestStep, stepDef, '模型请求人工介入，测试门禁未运行', persistedHandoffPath, changedFiles);
      }
      this.evaluateCurrentRoundAcceptance(latestStep, stepDef, latestStep.round);
      this.pauseForHuman(latestRun, latestStep, parsed.needHuman);
      return;
    }
    if (!parsed.done || parsed.changesRequested) {
      if (stepDef?.gateCommand || stepDef?.acceptance?.requireGatePass) {
        this.recordGateNotRunEvidence(latestStep, stepDef, '步骤未输出 [DONE]，测试门禁未运行', persistedHandoffPath, changedFiles);
      }
      this.evaluateCurrentRoundAcceptance(latestStep, stepDef, latestStep.round);
      this.pauseForHuman(latestRun, latestStep, '当前步骤需要明确的 [DONE] 才能自动交棒。');
      return;
    }

    if (stepDef?.acceptance?.criteria?.length) {
      this.appendStepEvidence(latestStep, {
        round: latestStep.round,
        criterion: `步骤自定义验收条件：${stepDef.acceptance.criteria.join('；')}`,
        verdict: 'claimed',
        source: 'output_protocol',
        summary: '模型已输出 [DONE]，自定义验收条件不能仅凭 [DONE] 自动判过，需门禁/审查/人工核验',
        required: false,
        changedFiles,
        handoffFilePath: persistedHandoffPath,
      });
    }

    const gateAborted = await this.runStepGateIfConfigured(
      latestRun,
      latestStep,
      stepDef,
      control,
      changedFiles,
      persistedHandoffPath,
      '门禁',
    );
    if (gateAborted) return;

    const acceptanceCheck = this.evaluateCurrentRoundAcceptance(latestStep, stepDef, latestStep.round);
    if (!acceptanceCheck.ok) {
      const detail =
        latestStep.gateOutput && latestStep.latestGateStatus !== 'passed'
          ? `\n${latestStep.gateOutput.slice(0, 500)}`
          : '';
      this.pauseForHuman(
        latestRun,
        latestStep,
        `${acceptanceCheck.reason ?? '当前轮次未满足必需验收条件，已阻止自动交棒'}${detail}`,
      );
      return;
    }

    latestStep.summary = this.buildUiStepSummary(latestStep, turn.output, turn.summary);

    if (nextStep) {
      this.applyStepHandoff(latestRun, latestStep, nextStep, handoffText, {
        artifactPaths,
        existingRelPath: persistedHandoffPath,
      });
      this.hubManager.updateRunRecord(latestRun.workspacePath, latestRun.id, {
        nextStep: `交棒给 ${nextStep.agentId} 执行「${nextStep.name}」（交接原文: .agent-hub/${nextStep.handoffFilePath}）`,
      });
      latestRun.hopsUsed = control.circuitBreaker.recordHop();
    } else {
      this.emitIndexUpdated(latestRun.workspacePath);
    }
    this.completeStep(latestRun, latestStep);
  }

  private async executeReviewStep(
    run: RunRecord,
    step: StepExecution,
    stepDef: PipelineStepDef | undefined,
    control: ActiveRunControl,
  ): Promise<void> {
    const reviewer = this.store.getAgent(step.agentId);
    if (!reviewer) {
      throw new Error(`审查 Agent "${step.agentId}" 不存在`);
    }

    step.status = 'running';
    step.round += 1;
    step.startedAt = step.startedAt ?? new Date().toISOString();
    const partnerId = step.partnerAgentId || 'claude';
    step.channelId = `${step.agentId}__${partnerId}`;
    run.updatedAt = new Date().toISOString();
    this.saveAndBroadcastRun(run);

    const turn = await this.runAgentTurn({
      run,
      step,
      agent: reviewer,
      instruction: stepDef?.instruction || '请审查代码并输出 [LGTM] 或 [CHANGES_REQUESTED]。',
      control,
      role: 'primary',
    });

    if (control.pauseRequested || control.cancelRequested) return;

    const latestRun = this.store.getRun(run.id) ?? run;
    const latestStep = latestRun.steps[latestRun.currentStepIndex];
    const parsed = parseTurnOutcome(turn.output);
    const handoffText = turn.handoffContent ?? turn.output;
    const nextStep = this.findNextActiveStep(latestRun, latestRun.currentStepIndex);
    const changedFiles = await this.collectStepChangedFiles(latestRun.id, latestStep.id, latestRun.workspacePath);
    const persistedHandoffPath = this.persistStepVerbatimOutput(latestRun, latestStep, reviewer.name, handoffText, {
      toAgentId: nextStep?.agentId ?? partnerId,
      artifactPaths: turn.artifactPaths,
    });
    this.recordModelSelfReportEvidences(latestStep, turn.output, latestStep.round, persistedHandoffPath, changedFiles);

    if (parsed.needHuman) {
      this.appendStepEvidence(latestStep, {
        round: latestStep.round,
        criterion: `${reviewer.name} 代码审查结论`,
        verdict: 'failed',
        source: 'review_agent',
        summary: `第 ${latestStep.round} 轮审查请求人工介入：${parsed.needHuman}`,
        required: true,
        changedFiles,
        handoffFilePath: persistedHandoffPath,
      });
      if (stepDef?.gateCommand || stepDef?.acceptance?.requireGatePass) {
        this.recordGateNotRunEvidence(latestStep, stepDef, '审查请求人工介入，测试门禁未运行', persistedHandoffPath, changedFiles);
      }
      this.evaluateCurrentRoundAcceptance(latestStep, stepDef, latestStep.round);
      this.pauseForHuman(latestRun, latestStep, parsed.needHuman);
      return;
    }

    const dm = this.hubManager.appendDirectMessage(latestRun.workspacePath, {
      channelId: step.channelId,
      fromAgentId: reviewer.id,
      toAgentId: partnerId,
      roleTag: 'reviewer',
      content: handoffText,
      round: latestStep.round,
      runId: latestRun.id,
    });
    this.callbacks.onDirectMessage?.(dm);

    if (parsed.changesRequested && !parsed.lgtm) {
      this.appendStepEvidence(latestStep, {
        round: latestStep.round,
        criterion: `${reviewer.name} 代码审查结论`,
        verdict: 'rejected',
        source: 'review_agent',
        summary: `第 ${latestStep.round} 轮审查打回修改 [CHANGES_REQUESTED]`,
        required: true,
        changedFiles,
        handoffFilePath: persistedHandoffPath,
      });
      if (stepDef?.gateCommand || stepDef?.acceptance?.requireGatePass) {
        this.recordGateNotRunEvidence(latestStep, stepDef, '审查打回修改，测试门禁未运行', persistedHandoffPath, changedFiles);
      }
      this.evaluateCurrentRoundAcceptance(latestStep, stepDef, latestStep.round);
      latestStep.status = 'rejected';
      latestStep.summary = `第 ${latestStep.round} 轮审查打回修改`;

      const targetId = stepDef?.rejectTargetStepId;
      let targetIndex = targetId
        ? latestRun.steps.findIndex((s) => s.stepDefId === targetId && s.status !== 'skipped')
        : -1;
      if (targetIndex < 0) {
        for (let i = latestRun.currentStepIndex - 1; i >= 0; i -= 1) {
          if (latestRun.steps[i].status !== 'skipped') {
            targetIndex = i;
            break;
          }
        }
      }

      if (latestStep.round < latestStep.maxRounds && targetIndex >= 0 && targetIndex < latestRun.currentStepIndex) {
        // Bounce back to target active step while preserving explicitly skipped steps
        for (let i = targetIndex; i < latestRun.currentStepIndex; i++) {
          if (latestRun.steps[i].status === 'skipped') continue;
          latestRun.steps[i].status = 'pending';
          latestRun.steps[i].finishedAt = undefined;
        }
        this.applyStepHandoff(latestRun, latestStep, latestRun.steps[targetIndex], handoffText, {
          headerLabel: `审查打回 Round ${latestStep.round}`,
          artifactPaths: turn.artifactPaths,
          existingRelPath: persistedHandoffPath,
        });
        this.hubManager.updateRunRecord(latestRun.workspacePath, latestRun.id, {
          nextStep: `审查第 ${latestStep.round} 轮打回给 ${latestRun.steps[targetIndex].agentId} 修复（原文: .agent-hub/${latestRun.steps[targetIndex].handoffFilePath}）`,
        });
        latestRun.currentStepIndex = targetIndex;
        latestRun.hopsUsed = control.circuitBreaker.recordHop();
        latestRun.updatedAt = new Date().toISOString();
        this.saveAndBroadcastRun(latestRun);
        return;
      }

      this.pauseForHuman(
        latestRun,
        latestStep,
        `审查打回已达上限 (${latestStep.round}/${latestStep.maxRounds})，请人工决策是否放行或介入修改。`,
      );
      return;
    }
    if (!parsed.lgtm || parsed.changesRequested) {
      this.appendStepEvidence(latestStep, {
        round: latestStep.round,
        criterion: `${reviewer.name} 代码审查结论`,
        verdict: 'failed',
        source: 'review_agent',
        summary: `第 ${latestStep.round} 轮审查未输出明确 [LGTM]`,
        required: true,
        changedFiles,
        handoffFilePath: persistedHandoffPath,
      });
      if (stepDef?.gateCommand || stepDef?.acceptance?.requireGatePass) {
        this.recordGateNotRunEvidence(latestStep, stepDef, '审查缺少明确 [LGTM]，测试门禁未运行', persistedHandoffPath, changedFiles);
      }
      this.evaluateCurrentRoundAcceptance(latestStep, stepDef, latestStep.round);
      this.pauseForHuman(latestRun, latestStep, '审查需要明确的 [LGTM] 才能自动通过。');
      return;
    }

    this.appendStepEvidence(latestStep, {
      round: latestStep.round,
      criterion: `${reviewer.name} 代码审查结论`,
      verdict: 'passed',
      source: 'review_agent',
      summary: `第 ${latestStep.round} 轮代码审查通过 [LGTM]`,
      required: true,
      changedFiles,
      handoffFilePath: persistedHandoffPath,
    });

    const gateAborted = await this.runStepGateIfConfigured(
      latestRun,
      latestStep,
      stepDef,
      control,
      changedFiles,
      persistedHandoffPath,
      '审查后门禁',
    );
    if (gateAborted) return;

    const acceptanceCheck = this.evaluateCurrentRoundAcceptance(latestStep, stepDef, latestStep.round);
    if (!acceptanceCheck.ok) {
      const detail =
        latestStep.gateOutput && latestStep.latestGateStatus !== 'passed'
          ? `\n${latestStep.gateOutput.slice(0, 500)}`
          : '';
      this.pauseForHuman(
        latestRun,
        latestStep,
        `${acceptanceCheck.reason ?? '审查后必需验收条件未满足'}${detail}`,
      );
      return;
    }

    latestStep.summary = this.buildUiStepSummary(latestStep, turn.output, turn.summary);

    if (nextStep) {
      this.applyStepHandoff(latestRun, latestStep, nextStep, handoffText, {
        artifactPaths: turn.artifactPaths,
        existingRelPath: persistedHandoffPath,
      });
      this.hubManager.updateRunRecord(latestRun.workspacePath, latestRun.id, {
        nextStep: `审查通过，交棒给 ${nextStep.agentId} 执行「${nextStep.name}」（原文: .agent-hub/${nextStep.handoffFilePath}）`,
      });
      latestRun.hopsUsed = control.circuitBreaker.recordHop();
    } else {
      this.emitIndexUpdated(latestRun.workspacePath);
    }
    this.completeStep(latestRun, latestStep);
  }

  private async executeNegotiateStep(
    run: RunRecord,
    step: StepExecution,
    stepDef: PipelineStepDef | undefined,
    control: ActiveRunControl,
  ): Promise<void> {
    const diplomat = this.store.getAgent(step.agentId);
    const partnerId = step.partnerAgentId || 'codex';
    const partner = this.store.getAgent(partnerId);
    if (!diplomat || !partner) {
      throw new Error(`对线双方 Agent 不存在: ${step.agentId} / ${partnerId}`);
    }

    const channelId = `${diplomat.id}__${partner.id}`;
    step.status = 'running';
    step.channelId = channelId;
    step.startedAt = step.startedAt ?? new Date().toISOString();
    run.updatedAt = new Date().toISOString();
    this.saveAndBroadcastRun(run);

    let agreed = false;
    let lastSummary = '';
    let lastOutput = '';
    let lastUiSummary: string | undefined;
    let lastArtifactPaths: string[] | undefined;

    for (let r = step.round + 1; r <= step.maxRounds; r++) {
      if (control.pauseRequested || control.cancelRequested) return;

      step.round = r;
      this.saveAndBroadcastRun(this.syncStepIntoRun(run.id, step));

      // 1. Diplomat opening / constraint reminder
      const diplomatTurn = await this.runAgentTurn({
        run,
        step,
        agent: diplomat,
        instruction:
          r === 1
            ? `${stepDef?.instruction || run.prompt}\n请向 @${partner.id} 发起首轮技术对线，严禁接受泛泛安全空话，要求对方给出具体文件路径、行号或 Diff。`
            : `请对线第 ${r} 轮继续审查 @${partner.id} 的回复，若已给出具体可执行代码且达成一致，写入 plan.md 并输出 [LGTM]。`,
        control,
        role: 'diplomat',
      });

      if (control.pauseRequested || control.cancelRequested) return;

      const diplomatContent = diplomatTurn.handoffContent ?? diplomatTurn.output;
      const diplomatDm = this.hubManager.appendDirectMessage(run.workspacePath, {
        channelId,
        fromAgentId: diplomat.id,
        toAgentId: partner.id,
        roleTag: 'diplomat',
        content: diplomatContent,
        round: r,
        runId: run.id,
      });
      this.callbacks.onDirectMessage?.(diplomatDm);

      const diplomatParsed = parseTurnOutcome(diplomatTurn.output);
      if (diplomatParsed.needHuman) {
        const latest = this.syncStepIntoRun(run.id, step);
        this.pauseForHuman(latest, latest.steps[latest.currentStepIndex], diplomatParsed.needHuman);
        return;
      }

      if (r >= 2 && diplomatParsed.lgtm && !diplomatParsed.changesRequested) {
        agreed = true;
        lastSummary = diplomatContent;
        lastOutput = diplomatTurn.output;
        lastUiSummary = diplomatTurn.summary;
        lastArtifactPaths = diplomatTurn.artifactPaths;
        break;
      }

      // 2. Counterpart response
      const counterpartTurn = await this.runAgentTurn({
        run,
        step,
        agent: partner,
        instruction: `外交官 @${diplomat.id} 要求如下：\n${diplomatContent}\n请给出具体到文件、行号与 diff 的可执行技术方案，严禁空泛安全套话；达成一致时在末尾输出 [LGTM]。`,
        control,
        role: 'counterpart',
      });

      if (control.pauseRequested || control.cancelRequested) return;

      const counterpartContent = counterpartTurn.handoffContent ?? counterpartTurn.output;
      const fluffCheck = detectGenericSafetyFluff(counterpartContent);
      const counterpartParsed = parseTurnOutcome(counterpartTurn.output);

      const counterpartDm = this.hubManager.appendDirectMessage(run.workspacePath, {
        channelId,
        fromAgentId: partner.id,
        toAgentId: diplomat.id,
        roleTag: 'counterpart',
        content: counterpartContent,
        round: r,
        runId: run.id,
      });
      this.callbacks.onDirectMessage?.(counterpartDm);

      if (counterpartParsed.needHuman) {
        const latest = this.syncStepIntoRun(run.id, step);
        this.pauseForHuman(latest, latest.steps[latest.currentStepIndex], counterpartParsed.needHuman);
        return;
      }

      // Auto-intercept generic safety fluff!
      if (fluffCheck.isFluff) {
        const interceptText = `[外交官自动拦截纠偏] 检测到空泛安全套话（${fluffCheck.matchedPhrases.join('、')}），已驳回！必须直接给出精确到文件路径、行号或 Unified Diff 的可执行改动，禁止免责声明。`;
        const redirectDm = this.hubManager.appendDirectMessage(run.workspacePath, {
          channelId,
          fromAgentId: diplomat.id,
          toAgentId: partner.id,
          roleTag: 'diplomat',
          content: interceptText,
          round: r,
          redirected: true,
          runId: run.id,
        });
        this.callbacks.onDirectMessage?.(redirectDm);
        step.handoffNote = interceptText;
        continue;
      }

      if (counterpartParsed.lgtm && !counterpartParsed.changesRequested) {
        // Final diplomat confirmation to persist plan.md artifact
        step.round = r + 1;
        const confirmTurn = await this.runAgentTurn({
          run,
          step,
          agent: diplomat,
          instruction: `对方已输出可执行方案并确认 [LGTM]：\n${counterpartContent}\n请汇总定稿并写入 .agent-hub/public/plan.md，末尾输出 [LGTM]。`,
          control,
          role: 'diplomat',
        });
        if (control.abortController.signal.aborted) return;
        const confirmContent = confirmTurn.handoffContent ?? confirmTurn.output;
        const confirmation = parseTurnOutcome(confirmTurn.output);
        const confirmDm = this.hubManager.appendDirectMessage(run.workspacePath, {
          channelId,
          fromAgentId: diplomat.id,
          toAgentId: partner.id,
          roleTag: 'diplomat',
          content: confirmContent,
          round: r,
          runId: run.id,
        });
        this.callbacks.onDirectMessage?.(confirmDm);
        if (confirmation.needHuman) {
          const latest = this.syncStepIntoRun(run.id, step);
          this.pauseForHuman(latest, latest.steps[latest.currentStepIndex], confirmation.needHuman);
          return;
        }
        agreed = confirmation.lgtm && !confirmation.changesRequested;
        lastSummary = confirmContent;
        lastOutput = confirmTurn.output;
        lastUiSummary = confirmTurn.summary;
        lastArtifactPaths = confirmTurn.artifactPaths;
        break;
      }

      step.handoffNote = counterpartContent;
    }

    const latestRun = this.syncStepIntoRun(run.id, step);
    const latestStep = latestRun.steps[latestRun.currentStepIndex];
    const nextStep = this.findNextActiveStep(latestRun, latestRun.currentStepIndex);
    const artifactPaths = this.mergeArtifactPaths(['.agent-hub/public/plan.md'], lastArtifactPaths);
    const changedFiles = await this.collectStepChangedFiles(latestRun.id, latestStep.id, latestRun.workspacePath);
    const handoffText = lastSummary || lastOutput || '对线完成';
    const persistedHandoffPath = this.persistStepVerbatimOutput(latestRun, latestStep, diplomat.name, handoffText, {
      toAgentId: nextStep?.agentId ?? partner.id,
      artifactPaths,
    });
    if (lastOutput || lastSummary) {
      this.recordModelSelfReportEvidences(
        latestStep,
        lastOutput || lastSummary,
        latestStep.round,
        persistedHandoffPath,
        changedFiles,
      );
    }

    if (!agreed) {
      if (stepDef?.gateCommand || stepDef?.acceptance?.requireGatePass) {
        this.recordGateNotRunEvidence(latestStep, stepDef, '对线未取得明确 [LGTM]，测试门禁未运行', persistedHandoffPath, changedFiles);
      }
      this.evaluateCurrentRoundAcceptance(latestStep, stepDef, latestStep.round);
      this.pauseForHuman(
        latestRun,
        latestStep,
        '对线尚未取得明确的 [LGTM]，请确认结果或重新执行。',
      );
      return;
    }

    if (stepDef?.acceptance?.criteria?.length) {
      this.appendStepEvidence(latestStep, {
        round: latestStep.round,
        criterion: `步骤自定义验收条件：${stepDef.acceptance.criteria.join('；')}`,
        verdict: 'claimed',
        source: 'output_protocol',
        summary: '对线双方已输出 [LGTM]，自定义验收条件不能仅凭对话结论自动判过，需门禁/审查/人工核验',
        required: false,
        changedFiles,
        handoffFilePath: persistedHandoffPath,
      });
    }

    const gateAborted = await this.runStepGateIfConfigured(
      latestRun,
      latestStep,
      stepDef,
      control,
      changedFiles,
      persistedHandoffPath,
      '对线后门禁',
    );
    if (gateAborted) return;

    const acceptanceCheck = this.evaluateCurrentRoundAcceptance(latestStep, stepDef, latestStep.round);
    if (!acceptanceCheck.ok) {
      const detail =
        latestStep.gateOutput && latestStep.latestGateStatus !== 'passed'
          ? `\n${latestStep.gateOutput.slice(0, 500)}`
          : '';
      this.pauseForHuman(
        latestRun,
        latestStep,
        `${acceptanceCheck.reason ?? '对线步骤必需验收条件未满足，已阻止自动交棒'}${detail}`,
      );
      return;
    }

    latestStep.summary = this.buildUiStepSummary(latestStep, lastOutput || lastSummary || '对线完成', lastUiSummary);

    if (nextStep) {
      this.applyStepHandoff(latestRun, latestStep, nextStep, handoffText, {
        artifactPaths,
        existingRelPath: persistedHandoffPath,
      });
      this.hubManager.updateRunRecord(latestRun.workspacePath, latestRun.id, {
        nextStep: `对线达成一致，交棒给 ${nextStep.agentId} 执行「${nextStep.name}」（交接原文: .agent-hub/${nextStep.handoffFilePath}）`,
      });
      latestRun.hopsUsed = control.circuitBreaker.recordHop();
    } else {
      this.emitIndexUpdated(latestRun.workspacePath);
    }
    this.completeStep(latestRun, latestStep);
  }

  private async executeDynamicStep(
    run: RunRecord,
    step: StepExecution,
    control: ActiveRunControl,
  ): Promise<void> {
    const agent = this.store.getAgent(step.agentId);
    if (!agent) {
      throw new Error(`动态节点 Agent "${step.agentId}" 不存在`);
    }

    step.status = 'running';
    step.round += 1;
    step.startedAt = step.startedAt ?? new Date().toISOString();
    run.updatedAt = new Date().toISOString();
    this.saveAndBroadcastRun(run);

    const turn = await this.runAgentTurn({
      run,
      step,
      agent,
      instruction: step.handoffNote
        ? `上一棒交接说明：\n${step.handoffNote}\n\n请继续完成用户目标，如需转交请输出 [HANDOFF @agentId: 原因]，全部完成请输出 [DONE]。`
        : `${run.prompt}\n完成后请输出 [DONE] 或通过 [HANDOFF @agentId: 原因] 动态交棒给下一位 Agent。`,
      control,
      role: 'primary',
    });

    if (control.pauseRequested || control.cancelRequested) return;

    const latestRun = this.store.getRun(run.id) ?? run;
    const latestStep = latestRun.steps[latestRun.currentStepIndex];
    const parsed = parseTurnOutcome(turn.output);
    const handoffText = turn.handoffContent ?? turn.output;

    if (parsed.needHuman) {
      this.pauseForHuman(latestRun, latestStep, parsed.needHuman);
      return;
    }
    if (parsed.done === Boolean(parsed.handoff) || parsed.changesRequested) {
      this.pauseForHuman(latestRun, latestStep, '动态接力需要明确的 [DONE] 或 [HANDOFF @agent: 原因]，请只提供一个结果。');
      return;
    }

    latestStep.summary = this.buildUiStepSummary(latestStep, turn.output, turn.summary);

    if (parsed.handoff) {
      const targetId = parsed.handoff.targetAgentId;
      const targetAgent = this.store.getAgent(targetId);
      if (!targetAgent) {
        this.pauseForHuman(
          latestRun,
          latestStep,
          `动态交棒目标 Agent "@${targetId}" 未注册，请人工指定下一步 Agent。`,
        );
        return;
      }
      if (!targetAgent.enabled) {
        this.pauseForHuman(
          latestRun,
          latestStep,
          `动态交棒目标 Agent "${targetAgent.name}" (@${targetId}) 当前已停用，请启用或人工指定其他 Agent。`,
        );
        return;
      }

      latestRun.hopsUsed = control.circuitBreaker.recordHop();
      const targetRole = targetAgent.defaultRoleId
        ? this.store.getRole(targetAgent.defaultRoleId)
        : undefined;
      const nextStep: StepExecution = {
        id: `step_${crypto.randomUUID().slice(0, 8)}`,
        stepDefId: `dynamic-hop-${latestRun.hopsUsed}`,
        name: `动态接力 (${targetAgent.name})`,
        kind: 'handoff',
        agentId: targetId,
        roleId: targetRole?.id,
        roleName: targetRole?.name,
        roleIcon: targetRole?.icon,
        status: 'pending',
        round: 0,
        maxRounds: 1,
      };
      this.applyStepHandoff(latestRun, latestStep, nextStep, handoffText, {
        headerLabel: `动态交棒原因: ${parsed.handoff.reason}`,
        artifactPaths: turn.artifactPaths,
      });
      latestRun.steps.push(nextStep);
    }

    this.completeStep(latestRun, latestStep);
  }

  private completeStep(run: RunRecord, step: StepExecution): void {
    if (!run.autoApprove) {
      this.pauseForHuman(run, step, '当前步骤已返回完成结果，请审批后继续。');
      return;
    }
    step.status = 'completed';
    step.finishedAt = new Date().toISOString();
    run.currentStepIndex += 1;
    run.updatedAt = step.finishedAt;
    this.saveAndBroadcastRun(run);
  }

  private activeStandbyTask(run: RunRecord): HandoffTask | undefined {
    const id = run.steps[run.currentStepIndex]?.standbyTaskId;
    return id ? this.hubManager.getHandoff(run.workspacePath, id) : undefined;
  }

  private checkModelOverride(model: unknown, agentId: AgentId): string | undefined {
    if (model === undefined) return undefined;
    if (!isModelId(model)) throw new Error('模型 ID 格式无效');
    const agent = this.store.getAgent(agentId);
    if (!agent || !supportsModelSelection(agent)) {
      throw new Error(`Agent ${agentId} 的驱动当前不支持指定模型，请配置 {{model}} 参数或使用桌面待命驱动。`);
    }
    return model;
  }

  private buildUiStepSummary(step: StepExecution, fallbackOutput: string, explicitSummary?: string): string {
    if (step.didWhat?.trim()) {
      return step.didWhat.trim().slice(0, 200);
    }
    const agent = this.store.getAgent(step.agentId);
    if (agent?.driver === 'standby-bridge' && explicitSummary?.trim()) {
      return explicitSummary.trim().slice(0, 200);
    }
    if (step.intent?.trim()) {
      return step.intent.trim().slice(0, 200);
    }
    return fallbackOutput.replace(/\s+/g, ' ').trim().slice(0, 180);
  }

  private appendStepEvidence(
    step: StepExecution,
    input: {
      round: number;
      criterion: string;
      verdict: EvidenceVerdict;
      source: EvidenceSource;
      summary: string;
      command?: string;
      exitCode?: number | null;
      durationMs?: number;
      required: boolean;
      changedFiles?: string[];
      handoffFilePath?: string;
      outputExcerpt?: string;
    },
  ): AcceptanceEvidence {
    if (!Array.isArray(step.evidences)) {
      step.evidences = [];
    }
    const evidence: AcceptanceEvidence = {
      id: `ev_${crypto.randomUUID().slice(0, 8)}`,
      stepId: step.id,
      stepDefId: step.stepDefId,
      round: input.round,
      criterion: input.criterion,
      verdict: input.verdict,
      source: input.source,
      summary: input.summary,
      ...(input.command !== undefined ? { command: input.command } : {}),
      ...(input.exitCode !== undefined ? { exitCode: input.exitCode } : {}),
      ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
      required: input.required,
      ...(input.changedFiles && input.changedFiles.length > 0 ? { changedFiles: [...input.changedFiles] } : {}),
      ...(input.handoffFilePath ? { handoffFilePath: input.handoffFilePath } : {}),
      ...(input.outputExcerpt ? { outputExcerpt: input.outputExcerpt } : {}),
      createdAt: new Date().toISOString(),
    };
    step.evidences.push(evidence);
    return evidence;
  }

  private recordModelSelfReportEvidences(
    step: StepExecution,
    output: string,
    round: number,
    handoffFilePath?: string,
    changedFiles?: string[],
  ): void {
    const claims = detectModelTestClaims(output);
    for (const claim of claims) {
      this.appendStepEvidence(step, {
        round,
        criterion: '模型自述验证（不可替代实测门禁）',
        verdict: 'claimed',
        source: 'model_self_report',
        summary: `模型自述：${claim}`,
        required: false,
        changedFiles,
        handoffFilePath,
      });
    }
  }

  private recordGateNotRunEvidence(
    step: StepExecution,
    stepDef: PipelineStepDef | undefined,
    reason: string,
    handoffFilePath?: string,
    changedFiles?: string[],
  ): void {
    step.latestGateStatus = 'not_run';
    step.latestGateExitCode = undefined;
    this.appendStepEvidence(step, {
      round: step.round,
      criterion: stepDef?.gateCommand ? `门禁命令通过: ${stepDef.gateCommand}` : '测试门禁执行',
      verdict: 'not_run',
      source: 'gate_command',
      summary: reason,
      command: stepDef?.gateCommand,
      exitCode: null,
      required: stepDef?.acceptance?.requireGatePass !== false,
      changedFiles,
      handoffFilePath,
    });
  }

  private async runStepGateIfConfigured(
    run: RunRecord,
    step: StepExecution,
    stepDef: PipelineStepDef | undefined,
    control: ActiveRunControl,
    changedFiles: string[],
    persistedHandoffPath: string,
    labelPrefix: string,
  ): Promise<boolean> {
    if (stepDef?.gateCommand) {
      const gateResult = await this.runGateCommand(
        run.workspacePath,
        stepDef.gateCommand,
        control.abortController.signal,
        stepDef.gateTimeoutMs,
      );
      if (control.abortController.signal.aborted) return true;
      step.gateOutput = gateResult.output;
      step.latestGateStatus = gateResult.status;
      step.latestGateExitCode = gateResult.exitCode;
      const gateVerdictLabel =
        gateResult.status === 'passed'
          ? `通过 (exit=${gateResult.exitCode})`
          : gateResult.status === 'timeout'
            ? '超时'
            : `失败 (exit=${gateResult.exitCode ?? 'unknown'})`;
      this.appendStepEvidence(step, {
        round: step.round,
        criterion: `门禁命令通过: ${stepDef.gateCommand}`,
        verdict: gateResult.status,
        source: 'gate_command',
        summary: `${labelPrefix} "${stepDef.gateCommand}" ${gateVerdictLabel}`,
        command: gateResult.command,
        exitCode: gateResult.exitCode,
        durationMs: gateResult.durationMs,
        required: stepDef.acceptance?.requireGatePass !== false,
        changedFiles,
        handoffFilePath: persistedHandoffPath,
        outputExcerpt: gateResult.output.slice(0, 600),
      });
      this.hubManager.updateRunRecord(run.workspacePath, run.id, {
        verifications: [`[R${step.round}] ${labelPrefix} "${stepDef.gateCommand}": ${gateVerdictLabel}`],
      });
      return false;
    }
    if (stepDef?.acceptance?.requireGatePass === true) {
      this.recordGateNotRunEvidence(
        step,
        stepDef,
        '步骤要求门禁通过，但未配置 gateCommand，测试未运行',
        persistedHandoffPath,
        changedFiles,
      );
    }
    return false;
  }

  private evaluateCurrentRoundAcceptance(
    step: StepExecution,
    stepDef: PipelineStepDef | undefined,
    round: number,
  ): { ok: boolean; configured: boolean; reason?: string } {
    const requiresGate = Boolean(
      (stepDef?.gateCommand && stepDef.acceptance?.requireGatePass !== false) ||
        stepDef?.acceptance?.requireGatePass === true,
    );
    const requiresReview =
      (step.kind === 'review' && stepDef?.acceptance?.requireReviewLgtm !== false) ||
      stepDef?.acceptance?.requireReviewLgtm === true;
    const hasCustomCriteria = Boolean(stepDef?.acceptance?.criteria?.length);

    if (!requiresGate && !requiresReview && !hasCustomCriteria) {
      step.acceptanceStatus = 'not_configured';
      step.acceptanceReason = undefined;
      return { ok: true, configured: false };
    }

    const roundEvidences = (step.evidences ?? []).filter((ev) => ev.round === round);
    const failures: string[] = [];

    if (requiresGate) {
      if (!stepDef?.gateCommand) {
        failures.push('步骤要求门禁通过，但未配置 gateCommand，测试未运行');
      } else {
        const gateEvs = roundEvidences.filter((ev) => ev.source === 'gate_command');
        const latestGate = gateEvs[gateEvs.length - 1];
        if (!latestGate) {
          failures.push(`第 ${round} 轮尚未运行门禁命令 "${stepDef.gateCommand}"`);
        } else if (latestGate.verdict === 'timeout') {
          failures.push(`第 ${round} 轮门禁命令 "${stepDef.gateCommand}" 执行超时，已阻止自动交棒`);
        } else if (latestGate.verdict === 'not_run') {
          failures.push(`第 ${round} 轮门禁命令 "${stepDef.gateCommand}" 未运行`);
        } else if (latestGate.verdict !== 'passed' || latestGate.exitCode !== 0) {
          failures.push(
            `第 ${round} 轮门禁命令 "${stepDef.gateCommand}" 执行失败 (exit=${latestGate.exitCode ?? 'unknown'})，已阻止自动交棒`,
          );
        }
      }
    }

    if (requiresReview) {
      const reviewEvs = roundEvidences.filter((ev) => ev.source === 'review_agent');
      const latestReview = reviewEvs[reviewEvs.length - 1];
      if (!latestReview || latestReview.verdict !== 'passed') {
        failures.push(latestReview?.summary || `第 ${round} 轮审查尚未通过 [LGTM]`);
      }
    }

    if (hasCustomCriteria && failures.length === 0) {
      // Custom free-text acceptance criteria cannot be auto-passed by generic [DONE],
      // generic [LGTM], or an unrelated shell gateCommand; require explicit per-criterion
      // passed evidence or human approval for the current round.
      const hasHumanApproval = roundEvidences.some(
        (ev) => ev.source === 'human_approval' && ev.verdict === 'approved',
      );
      if (!hasHumanApproval) {
        const unverifiedCriteria = stepDef!.acceptance!.criteria!.filter(
          (criterion) =>
            !roundEvidences.some(
              (ev) =>
                ev.criterion === criterion &&
                (ev.verdict === 'passed' || ev.verdict === 'approved') &&
                ev.source !== 'output_protocol' &&
                ev.source !== 'model_self_report',
            ),
        );
        if (unverifiedCriteria.length > 0) {
          failures.push(
            `第 ${round} 轮自定义验收条件（${unverifiedCriteria.join('；')}）缺少逐项验收证据或人工确认，不能仅凭 [DONE]、通用 [LGTM] 或通用门禁自动放行`,
          );
        }
      }
    }

    if (failures.length > 0) {
      step.acceptanceStatus = 'unsatisfied';
      step.acceptanceReason = failures.join('；');
      return { ok: false, configured: true, reason: step.acceptanceReason };
    }

    step.acceptanceStatus = 'satisfied';
    step.acceptanceReason = undefined;
    return { ok: true, configured: true };
  }

  private async collectStepChangedFiles(
    runId: string,
    stepId: string,
    workspacePath: string,
  ): Promise<string[]> {
    const files = new Set<string>();
    const page = this.store.getRunEventPage(runId, 200);
    for (const ev of page?.events ?? []) {
      if (ev.stepId !== stepId || ev.type !== 'file_changed') continue;
      const metaPath = typeof ev.meta?.filePath === 'string' ? ev.meta.filePath.trim() : '';
      if (metaPath) {
        files.add(metaPath);
      } else {
        const cleaned = ev.content.replace(/^(?:修改文件|变更文件|已更新|更新|写入)\s*[:：]?\s*/, '').trim();
        for (const item of cleaned.split(/,\s*/)) {
          const p = item.trim();
          if (p && p.length <= 200) files.add(p);
        }
      }
    }
    try {
      const diff = await this.gitManager.getDiff(workspacePath);
      if (diff.isGitRepo) {
        for (const f of diff.files) {
          if (f.path) files.add(f.path);
        }
      }
    } catch {
      // ignore git diff failures on non-git workspaces
    }
    return Array.from(files).slice(0, 30);
  }

  private persistStepVerbatimOutput(
    run: RunRecord,
    step: StepExecution,
    fromAgentName: string,
    fullOutput: string,
    options?: {
      toAgentId?: AgentId;
      artifactPaths?: string[];
    },
  ): string {
    const { relPath } = this.hubManager.writeRunHandoff(run.workspacePath, run.id, {
      stepDefId: step.stepDefId,
      stepName: step.name,
      fromAgentId: step.agentId,
      fromAgentName,
      toAgentId: options?.toAgentId,
      round: step.round,
      kind: step.kind,
      model: step.actualModel || step.requestedModel,
      roleLabel: step.roleName ? `${step.roleIcon ?? ''} ${step.roleName}`.trim() : undefined,
      intent: step.intent,
      didWhat: step.didWhat,
      artifactPaths: options?.artifactPaths,
      verbatimContent: fullOutput,
    });
    step.outputHandoffFilePath = relPath;
    this.emitIndexUpdated(run.workspacePath);
    return relPath;
  }

  private applyStepHandoff(
    run: RunRecord,
    fromStep: StepExecution,
    toStep: StepExecution,
    fullOutput: string,
    options?: {
      headerLabel?: string;
      artifactPaths?: string[];
      existingRelPath?: string;
    },
  ): void {
    const fromAgent = this.store.getAgent(fromStep.agentId);
    const relPath =
      options?.existingRelPath ??
      this.hubManager.writeRunHandoff(run.workspacePath, run.id, {
        stepDefId: fromStep.stepDefId,
        stepName: fromStep.name,
        fromAgentId: fromStep.agentId,
        fromAgentName: fromAgent?.name ?? fromStep.agentId,
        toAgentId: toStep.agentId,
        round: fromStep.round,
        kind: fromStep.kind,
        model: fromStep.actualModel || fromStep.requestedModel,
        roleLabel: fromStep.roleName ? `${fromStep.roleIcon ?? ''} ${fromStep.roleName}`.trim() : undefined,
        intent: fromStep.intent,
        didWhat: fromStep.didWhat,
        artifactPaths: options?.artifactPaths,
        verbatimContent: fullOutput,
      }).relPath;
    fromStep.outputHandoffFilePath = relPath;
    this.emitIndexUpdated(run.workspacePath);
    toStep.handoffFilePath = relPath;
    toStep.handoffSourceStepName = fromStep.name;
    toStep.handoffSourceAgentId = fromStep.agentId;
    toStep.handoffSourceRound = fromStep.round;
    toStep.handoffHeaderLabel = options?.headerLabel;
    toStep.handoffNote = this.buildHandoffPayload(fromStep, fullOutput, relPath, options?.headerLabel);
  }

  private buildHandoffPayload(
    step: StepExecution,
    fullOutput: string,
    handoffRelPath: string,
    headerLabel?: string,
  ): string {
    const parts: string[] = [];
    if (headerLabel) {
      parts.push(`【${headerLabel}】`);
    }
    parts.push(`【交接来源】${step.name} (@${step.agentId} · 第 ${step.round} 轮)`);
    parts.push(`【交接原文文件】.agent-hub/${handoffRelPath}`);
    const trimmed = fullOutput.trim();
    const trimmedStatements = new Set<string>();
    this.addNormalizedStatements(trimmedStatements, trimmed);
    if (step.intent && !this.isCoveredByStatements(step.intent, trimmedStatements)) {
      parts.push(`【上一棒意图】${step.intent}`);
    }
    if (step.didWhat && !this.isCoveredByStatements(step.didWhat, trimmedStatements)) {
      parts.push(`【上一棒简报】${step.didWhat}`);
    }
    if (trimmed) {
      if (trimmed.length <= CLI_HANDOFF_INLINE_LIMIT) {
        parts.push(`【上一棒完整交接原文】\n${trimmed}`);
      } else {
        parts.push(
          [
            `【交接原文较长 (${trimmed.length} 字符)，动手前必须先读取完整文件: .agent-hub/${handoffRelPath}】`,
            `涉及接口约束、整改意见或验收条件时，必须直接读取 .agent-hub/${handoffRelPath} 中的完整原文并逐条引用原句回执；仅定位特定细节时可按需读取相关段落。`,
          ].join('\n'),
        );
      }
    }
    return parts.join('\n');
  }

  private normalizeForDedup(text: string): string {
    return text
      .replace(/^[-*•]\s+/, '')
      .replace(/^\[(?:行动简报[^\]]*|[^\]]+\/[^\]]+|#\d+[^\]]*)\]\s*/i, '')
      .replace(/^人工介入指令\s*\([^)]+\)\s*[:：]\s*/i, '')
      .replace(/^\[(?:approve|inject|reject)\]\s*/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Extract normalized exact statement lines & structured protocol tag payloads
   * so deduplication matches identical statements without false-positive substring
   * suppression (e.g. "保留 X" must never match inside "不要保留 X").
   */
  private addNormalizedStatements(target: Set<string>, text: string): void {
    const tagRe = /\[(?:INTENT|DID|DECISION|REJECTED|VERIFIED|PUBLIC_NOTE)\s*[:：]\s*([^\]]+)\]/gi;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(text)) !== null) {
      const norm = this.normalizeForDedup(m[1]);
      if (norm.length >= 4) target.add(norm);
    }
    for (const rawLine of text.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      const norm = this.normalizeForDedup(trimmed);
      if (norm.length >= 4) target.add(norm);
    }
  }

  private isCoveredByStatements(candidate: string, covered: ReadonlySet<string>): boolean {
    const norm = this.normalizeForDedup(candidate);
    if (norm.length < 4) return false;
    return covered.has(norm);
  }

  private hashText(text: string): string {
    return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
  }

  private sameWorkspacePath(a: string, b: string): boolean {
    const norm = (v: string) => v.replaceAll('\\', '/').replace(/\/+$/, '');
    const left = norm(a);
    const right = norm(b);
    return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
  }

  private canUseVerifiedResumeDelta(params: {
    run: RunRecord;
    step: StepExecution;
    agent: AgentConfig;
    role: 'primary' | 'partner' | 'diplomat' | 'counterpart';
    activeRoleId?: string;
    systemPromptHash: string;
    rolePromptHash: string;
    resumeSessionId?: string;
    useLightweight: boolean;
  }): boolean {
    const {
      run,
      step,
      agent,
      role,
      activeRoleId,
      systemPromptHash,
      rolePromptHash,
      resumeSessionId,
      useLightweight,
    } = params;
    if (useLightweight || role !== 'primary' || !resumeSessionId) return false;
    const binding = step.sessionBinding;
    if (!binding) return false;
    const effectiveDriver =
      run.simulationMode || agent.mode === 'simulate' ? 'simulator' : agent.driver;
    const driverSupportsResume =
      run.simulationMode ||
      agent.driver === 'codex-cli' ||
      agent.driver === 'claude-cli' ||
      agent.driver === 'antigravity-cli';
    if (!driverSupportsResume) return false;
    if (binding.sessionId !== resumeSessionId) return false;
    if (binding.runId !== run.id) return false;
    if (binding.stepId !== step.id) return false;
    if (binding.agentId !== agent.id) return false;
    if (!this.sameWorkspacePath(binding.workspacePath, run.workspacePath)) return false;
    if (binding.driver !== effectiveDriver) return false;
    if ((binding.roleId ?? undefined) !== (activeRoleId ?? undefined)) return false;
    if ((binding.contextMode ?? 'standard') !== (run.contextMode ?? 'standard')) return false;
    if (binding.lastDeliveredRound < 1) return false;
    if (!binding.lastRulesHash || !binding.lastSystemPromptHash || !binding.lastRolePromptHash) return false;
    if (binding.lastSystemPromptHash !== systemPromptHash) return false;
    if (binding.lastRolePromptHash !== rolePromptHash) return false;
    if (!Array.isArray(binding.deliveredHumanConstraints) || !Array.isArray(binding.deliveredDecisions)) {
      return false;
    }
    return true;
  }

  private async assemblePrompt(
    run: RunRecord,
    step: StepExecution,
    agent: AgentConfig,
    stepInstruction: string,
    turnRole: 'primary' | 'partner' | 'diplomat' | 'counterpart' = 'primary',
    stepDef?: PipelineStepDef,
    resumeSessionId?: string,
  ): Promise<AssembledPromptResult> {
    type ContextBucket = 'fixed' | 'handoff' | 'runRecord' | 'deltaMessages' | 'taskMeta';
    const counts: Record<ContextBucket, number> = {
      fixed: 0,
      handoff: 0,
      runRecord: 0,
      deltaMessages: 0,
      taskMeta: 0,
    };
    const renderedSections: string[] = [];
    const addSection = (bucket: ContextBucket, text: string) => {
      const cleaned = text.trim();
      if (!cleaned) return;
      const prefix = renderedSections.length > 0 ? '\n\n' : '';
      const chunk = `${prefix}${cleaned}`;
      counts[bucket] += chunk.length;
      renderedSections.push(chunk);
    };

    const buildBreakdown = (
      mode: PromptDeliveryMode,
      handoffDelivery: 'none' | 'inline' | 'file_ref',
      dedupedItems: number,
    ): TurnContextBreakdown => {
      const prompt = renderedSections.join('');
      return {
        mode,
        fixedChars: counts.fixed,
        handoffChars: counts.handoff,
        runRecordChars: counts.runRecord,
        deltaMessagesChars: counts.deltaMessages,
        taskMetaChars: counts.taskMeta,
        totalChars: prompt.length,
        ...(dedupedItems > 0 ? { dedupedItems } : {}),
        handoffDelivery,
      };
    };

    const activeRoleId =
      turnRole === 'counterpart'
        ? step.partnerRoleId || agent.defaultRoleId
        : step.roleId || agent.defaultRoleId;
    const rolePreset = activeRoleId ? this.store.getRole(activeRoleId) : undefined;
    const rulesContent = this.hubManager.getRules(run.workspacePath).trim();
    const systemPromptHash = this.hashText(agent.systemPrompt ?? '');
    const rolePromptHash = this.hashText(rolePreset?.prompt ?? '');
    const runRec = this.hubManager.getRunRecord(run.workspacePath, run.id);
    const runRecMd = this.hubManager.getRunRecordMarkdown(run.workspacePath, run.id).trim();
    const deliverySnapshot: PromptDeliverySnapshot = {
      rulesHash: this.hashText(rulesContent),
      systemPromptHash,
      rolePromptHash,
      decisionsHash: this.hashText(runRecMd),
      humanConstraintCount: runRec?.humanConstraints.length ?? 0,
      rejectedCount: runRec?.rejected.length ?? 0,
      decisionCount: runRec?.decisions.length ?? 0,
      verificationCount: runRec?.verifications.length ?? 0,
      deliveredHumanConstraints: [...(runRec?.humanConstraints ?? [])],
      deliveredRejected: [...(runRec?.rejected ?? [])],
      deliveredDecisions: [...(runRec?.decisions ?? [])],
      deliveredVerifications: [...(runRec?.verifications ?? [])],
      handoffFilePath: step.handoffFilePath,
    };

    // Resolve handoff payload once (and guard API Agent read failure & overflow without silent fallback/truncation)
    let handoffSectionText = '';
    let handoffDelivery: 'none' | 'inline' | 'file_ref' = 'none';
    let inlinedHandoffRaw = '';
    if (agent.driver === 'openai-compat' && step.handoffFilePath) {
      let rawHandoff: string;
      try {
        rawHandoff = this.hubManager.readHubFile(run.workspacePath, step.handoffFilePath).trim();
      } catch (err) {
        return {
          prompt: '',
          contextBreakdown: buildBreakdown(
            run.contextMode === 'lightweight' ? 'lightweight' : 'full',
            'none',
            0,
          ),
          deliverySnapshot,
          handoffReadError: {
            filePath: step.handoffFilePath,
            reason: err instanceof Error ? err.message : String(err),
          },
        };
      }
      if (rawHandoff.length > this.apiInlineMaxChars) {
        return {
          prompt: '',
          contextBreakdown: buildBreakdown(
            run.contextMode === 'lightweight' ? 'lightweight' : 'full',
            'none',
            0,
          ),
          deliverySnapshot,
          overflow: {
            filePath: step.handoffFilePath,
            actualChars: rawHandoff.length,
            maxChars: this.apiInlineMaxChars,
          },
        };
      }
      const headerPrefix = step.handoffHeaderLabel ? `【${step.handoffHeaderLabel}】\n` : '';
      const sourceLine =
        step.handoffSourceStepName && step.handoffSourceAgentId
          ? `【交接来源】${step.handoffSourceStepName} (@${step.handoffSourceAgentId} · 第 ${step.handoffSourceRound ?? 1} 轮)\n`
          : '';
      handoffSectionText = [
        `=== 上一棒完整交接原文（已为 API Agent 完整内联: .agent-hub/${step.handoffFilePath}） ===`,
        `${headerPrefix}${sourceLine}${rawHandoff}`,
      ].join('\n');
      handoffDelivery = 'inline';
      inlinedHandoffRaw = rawHandoff;
    }
    if (!handoffSectionText && (step.handoffNote || step.handoffFilePath)) {
      const note = step.handoffNote?.trim() ?? '';
      if (note) {
        handoffSectionText = `=== 上一棒交接 ===\n${note}`;
        handoffDelivery = note.includes('动手前必须先读取完整文件') ? 'file_ref' : 'inline';
        if (handoffDelivery === 'inline') {
          inlinedHandoffRaw = note;
        }
      } else if (step.handoffFilePath) {
        handoffSectionText = `=== 上一棒交接 ===\n【交接原文文件】.agent-hub/${step.handoffFilePath}\n动手前请读取该完整交接文件。`;
        handoffDelivery = 'file_ref';
      }
    }

    // Check explicit lightweight context mode (steps requiring repo/review/gate/acceptance automatically stay full)
    const stepRequiresHeavyContext = Boolean(
      step.kind === 'review' ||
        step.kind === 'negotiate' ||
        stepDef?.gateCommand ||
        stepDef?.outputArtifact ||
        stepDef?.acceptance?.requireGatePass ||
        stepDef?.acceptance?.requireReviewLgtm ||
        stepDef?.acceptance?.criteria?.length,
    );
    const useLightweight = run.contextMode === 'lightweight' && !stepRequiresHeavyContext;

    if (useLightweight) {
      const explicitRole = step.roleId ? this.store.getRole(step.roleId) : undefined;
      addSection(
        'fixed',
        [
          `当前执行成员: ${agent.name} (${agent.id})${explicitRole ? ` · 角色: ${explicitRole.name}` : ''}`,
          '输出要求: 直接完成用户指令，结尾附带 [DONE]（如需人工介入请附带 [NEED_HUMAN: 问题]），不要输出原始思维链。',
        ].join('\n'),
      );

      const taskLines = [`用户指令: ${run.prompt}`];
      const trimmedInst = stepInstruction.trim();
      if (trimmedInst && trimmedInst !== run.prompt.trim()) {
        taskLines.push(`本步指令 (${step.name}): ${trimmedInst}`);
      }
      addSection('taskMeta', taskLines.join('\n'));

      if (runRec && runRec.humanConstraints.length > 0) {
        addSection(
          'runRecord',
          `必须遵守的人类限制:\n${runRec.humanConstraints.map((c) => `- ${c}`).join('\n')}`,
        );
      }

      if (handoffSectionText) {
        addSection('handoff', handoffSectionText);
      }

      if (step.humanFeedback?.trim()) {
        addSection('deltaMessages', `补充人工指令:\n${step.humanFeedback.trim()}`);
      }

      const prompt = renderedSections.join('');
      return {
        prompt,
        lastDeliveredSeq: undefined,
        contextBreakdown: buildBreakdown('lightweight', handoffDelivery, 0),
        deliverySnapshot,
      };
    }

    // Phase 2: Verified same-step session resume delta mode
    const useResumeDelta = this.canUseVerifiedResumeDelta({
      run,
      step,
      agent,
      role: turnRole,
      activeRoleId,
      systemPromptHash,
      rolePromptHash,
      resumeSessionId,
      useLightweight,
    });

    if (useResumeDelta && step.sessionBinding && resumeSessionId) {
      const binding = step.sessionBinding;
      let dedupedItems = 0;
      const coveredStatements = new Set<string>();

      const unreadMsgs = this.hubManager.getUnreadPublicDelta(run.workspacePath, agent.id);
      const diffStat = await this.gitManager.getDiffStatSummary(run.workspacePath);

      addSection(
        'fixed',
        [
          `=== 同步骤会话续接增量 (${resumeSessionId.slice(0, 12)}…) ===`,
          `当前执行成员: ${agent.name} (${agent.id}) · 续接步骤「${step.name}」第 ${step.round} 轮。`,
          '本会话已包含前置角色说明、项目基础规范与历史背景，本轮仅发送新增交接、变更约束与未读增量。',
          '回复请逐条引用关键新要求并附带 [INTENT: ...]、[DID: ...] 与协议终态标记（[DONE]/[LGTM]/[CHANGES_REQUESTED]/[NEED_HUMAN: ...]），严禁输出原始思维链。',
        ].join('\n'),
      );

      // Only send handoff if it is new/updated since last delivered to this session
      const isNewHandoffFile =
        Boolean(step.handoffFilePath) && step.handoffFilePath !== binding.lastDeliveredHandoffFilePath;
      let deltaHandoffDelivery: 'none' | 'inline' | 'file_ref' = 'none';
      if (isNewHandoffFile && handoffSectionText) {
        addSection('handoff', handoffSectionText);
        deltaHandoffDelivery = handoffDelivery;
        if (inlinedHandoffRaw) {
          this.addNormalizedStatements(coveredStatements, inlinedHandoffRaw);
        }
      } else if (!step.handoffFilePath && handoffSectionText) {
        addSection('handoff', handoffSectionText);
        deltaHandoffDelivery = handoffDelivery;
        if (inlinedHandoffRaw) {
          this.addNormalizedStatements(coveredStatements, inlinedHandoffRaw);
        }
      } else if (step.handoffFilePath) {
        dedupedItems += 1;
      }

      // Only send changed rules.md & newly added constraints/rejected/decisions (set-based diff so capped 12-item ring buffer never misses new entries!)
      const changedRecordLines: string[] = [];
      if (deliverySnapshot.rulesHash !== binding.lastRulesHash && rulesContent) {
        changedRecordLines.push(`【项目规范 rules.md 已更新，请按最新规则执行】\n${rulesContent}`);
      }
      if (runRec) {
        const prevConstraints = new Set(binding.deliveredHumanConstraints ?? []);
        const prevRejected = new Set(binding.deliveredRejected ?? []);
        const prevDecisions = new Set(binding.deliveredDecisions ?? []);
        const prevVerifications = new Set(binding.deliveredVerifications ?? []);
        const humanFeedbackNorm = step.humanFeedback ? this.normalizeForDedup(step.humanFeedback) : '';

        const newConstraints = runRec.humanConstraints.filter((item) => {
          if (prevConstraints.has(item)) return false;
          if (humanFeedbackNorm && this.normalizeForDedup(item) === humanFeedbackNorm) {
            dedupedItems += 1;
            return false;
          }
          return true;
        });
        if (newConstraints.length > 0) {
          changedRecordLines.push('【新增人类限制】');
          for (const item of newConstraints) {
            changedRecordLines.push(`- ${item}`);
            this.addNormalizedStatements(coveredStatements, item);
          }
        }
        const newRejected = runRec.rejected.filter((item) => !prevRejected.has(item));
        if (newRejected.length > 0) {
          changedRecordLines.push('【新增已排除方案（严禁改回）】');
          for (const item of newRejected) {
            changedRecordLines.push(`- ${item}`);
            this.addNormalizedStatements(coveredStatements, item);
          }
        }
        const newDecisions = runRec.decisions.filter((item) => {
          if (prevDecisions.has(item)) return false;
          if (this.isCoveredByStatements(item, coveredStatements)) {
            dedupedItems += 1;
            return false;
          }
          return true;
        });
        if (newDecisions.length > 0) {
          changedRecordLines.push('【新增已确认决定】');
          for (const item of newDecisions) {
            changedRecordLines.push(`- ${item}`);
            this.addNormalizedStatements(coveredStatements, item);
          }
        }
        const newVerifications = runRec.verifications.filter((item) => {
          if (prevVerifications.has(item)) return false;
          if (this.isCoveredByStatements(item, coveredStatements)) {
            dedupedItems += 1;
            return false;
          }
          return true;
        });
        if (newVerifications.length > 0) {
          changedRecordLines.push('【新增验证记录】');
          for (const item of newVerifications) {
            changedRecordLines.push(`- ${item}`);
            this.addNormalizedStatements(coveredStatements, item);
          }
        }
      }
      if (changedRecordLines.length > 0) {
        addSection(
          'runRecord',
          [
            `=== 变更约束与新增运行记录 (.agent-hub/runs/${run.id}/decisions.md) ===`,
            ...changedRecordLines,
          ].join('\n'),
        );
      }

      const acceptanceHintLines: string[] = [];
      if (stepDef?.gateCommand) {
        acceptanceHintLines.push(`本步门禁命令: ${stepDef.gateCommand}`);
      }
      if (stepDef?.acceptance?.criteria?.length) {
        acceptanceHintLines.push(`本步验收条件: ${stepDef.acceptance.criteria.join('；')}`);
      }
      addSection(
        'taskMeta',
        [
          '=== 本轮整改目标与步骤指令 ===',
          `任务目标: ${run.prompt}`,
          `当前步骤: ${step.name} (round=${step.round})`,
          `步骤指令: ${stepInstruction}`,
          ...acceptanceHintLines,
          `最近 Git 状态:\n${diffStat}`,
        ]
          .filter(Boolean)
          .join('\n'),
      );

      const deltaLines: string[] = [];
      const feedbackStatements = new Set(coveredStatements);
      if (step.humanFeedback) {
        this.addNormalizedStatements(feedbackStatements, step.humanFeedback);
      }
      for (const m of unreadMsgs) {
        if (m.runId === run.id && m.kind !== 'broadcast' && this.isCoveredByStatements(m.content, feedbackStatements)) {
          dedupedItems += 1;
          continue;
        }
        deltaLines.push(`- [#${m.seq} ${m.authorName}/${m.kind}] ${m.content}`);
      }
      if (step.humanFeedback?.trim()) {
        deltaLines.push(`【本轮人工追加指令】\n${step.humanFeedback.trim()}`);
      }
      if (deltaLines.length > 0) {
        addSection('deltaMessages', ['=== 新增未读消息与人工补充 ===', ...deltaLines].join('\n'));
      }

      const prompt = renderedSections.join('');
      return {
        prompt,
        lastDeliveredSeq: unreadMsgs.at(-1)?.seq,
        contextBreakdown: buildBreakdown('resume_delta', deltaHandoffDelivery, dedupedItems),
        deliverySnapshot,
      };
    }

    // Standard ('full') context assembly with exact statement-level same-turn deduplication
    let dedupedItems = 0;
    const coveredStatements = new Set<string>();
    if (inlinedHandoffRaw) {
      this.addNormalizedStatements(coveredStatements, inlinedHandoffRaw);
    }

    const indexContent = this.hubManager.getIndexContent(run.workspacePath).trim();
    const unreadMsgs = this.hubManager.getUnreadPublicDelta(run.workspacePath, agent.id);
    const diffStat = await this.gitManager.getDiffStatSummary(run.workspacePath);

    // 1. Static / fixed instructions first (friendly to upstream prompt caching)
    addSection(
      'fixed',
      [
        '=== 1. Agent 基础说明与当前所戴角色帽子 ===',
        `当前执行成员: ${agent.name} (${agent.id})`,
        agent.systemPrompt,
        rolePreset
          ? [
              '',
              `当前所戴角色帽子: ${rolePreset.icon} ${rolePreset.name} (${rolePreset.id})`,
              `角色简介: ${rolePreset.summary}`,
              rolePreset.prompt,
            ].join('\n')
          : '',
        '',
        '=== 2. 公共区代码规范与协作公约 (.agent-hub/public/rules.md) ===',
        rulesContent,
        '',
        '=== 3. .agent-hub/INDEX.md 轻索引 (<=30行) ===',
        indexContent,
        '',
        '=== 4. 透明行动简报、原句引用与结构化协议要求 (严禁输出原始思维链) ===',
        '1. 【逐条引用原句回执】若上一棒交接原文包含明确限制、接口要求或审查意见，请在回复中直接引用关键原句，并写清你做了什么改动、跑了什么验证；如有歧义请针对原句用 [NEED_HUMAN: 问题] 提问，严禁擅自改写原要求。',
        '2. 【公开行动简报】请在公开回复中包含：[INTENT: 一句话说明打算干什么]、[DID: 简述实际改动与取舍]，重要决策/排坑建议附带 [DECISION: ...]、[REJECTED: ...]、[VERIFIED: ...]。',
        '3. 输出末尾附带结构化协议标记：[DONE] / [LGTM] / [CHANGES_REQUESTED] / [HANDOFF @agentId: reason] / [NEED_HUMAN: question]。',
      ]
        .filter(Boolean)
        .join('\n'),
    );

    // 2. Deduplicated Run Record (decisions, rejected, verifications, humanConstraints)
    if (runRec) {
      const recordLines: string[] = [];
      const humanFeedbackNorm = step.humanFeedback ? this.normalizeForDedup(step.humanFeedback) : '';

      const uniqueConstraints = runRec.humanConstraints.filter((item) => {
        if (humanFeedbackNorm && this.normalizeForDedup(item) === humanFeedbackNorm) {
          dedupedItems += 1;
          return false;
        }
        return true;
      });
      if (uniqueConstraints.length > 0) {
        recordLines.push('【人类追加限制】');
        for (const item of uniqueConstraints) {
          recordLines.push(`- ${item}`);
          this.addNormalizedStatements(coveredStatements, item);
        }
      }

      if (runRec.rejected.length > 0) {
        recordLines.push('【已排除/失败的方案（严禁改回）】');
        for (const item of runRec.rejected) {
          recordLines.push(`- ${item}`);
          this.addNormalizedStatements(coveredStatements, item);
        }
      }

      const uniqueDecisions = runRec.decisions.filter((item) => {
        if (this.isCoveredByStatements(item, coveredStatements)) {
          dedupedItems += 1;
          return false;
        }
        return true;
      });
      if (uniqueDecisions.length > 0) {
        recordLines.push('【已确认决定】');
        for (const item of uniqueDecisions) {
          recordLines.push(`- ${item}`);
          this.addNormalizedStatements(coveredStatements, item);
        }
      }

      const uniqueVerifications = runRec.verifications.filter((item) => {
        if (this.isCoveredByStatements(item, coveredStatements)) {
          dedupedItems += 1;
          return false;
        }
        return true;
      });
      if (uniqueVerifications.length > 0) {
        recordLines.push('【已验证记录】');
        for (const item of uniqueVerifications) {
          recordLines.push(`- ${item}`);
          this.addNormalizedStatements(coveredStatements, item);
        }
      }

      if (recordLines.length > 0) {
        addSection(
          'runRecord',
          [
            `=== 本轮运行决策与排坑记录 (.agent-hub/runs/${run.id}/decisions.md) ===`,
            ...recordLines,
          ].join('\n'),
        );
      } else if (
        runRec.decisions.length > 0 ||
        runRec.humanConstraints.length > 0 ||
        runRec.verifications.length > 0
      ) {
        addSection(
          'runRecord',
          `=== 本轮运行决策记录引用 ===\n本轮已有决定已体现在交接正文或补充指令中，完整记录见 .agent-hub/runs/${run.id}/decisions.md。`,
        );
      }
    }

    // 3. Task header & step instruction & acceptance reminder & git status
    const acceptanceHintLines: string[] = [];
    if (stepDef?.gateCommand) {
      acceptanceHintLines.push(`本步门禁命令: ${stepDef.gateCommand}`);
    }
    if (stepDef?.acceptance?.criteria?.length) {
      acceptanceHintLines.push(`本步验收条件: ${stepDef.acceptance.criteria.join('；')}`);
    }
    addSection(
      'taskMeta',
      [
        '=== 当前任务与步骤指令 ===',
        `用户原始需求: ${run.prompt}`,
        `当前步骤: ${step.name} (round=${step.round})`,
        `步骤指令: ${stepInstruction}`,
        ...acceptanceHintLines,
        `最近 Git 状态:\n${diffStat}`,
      ]
        .filter(Boolean)
        .join('\n'),
    );

    // 4. Unified Handoff section (single occurrence, no duplicate path or prevDidWhat)
    if (handoffSectionText) {
      addSection('handoff', handoffSectionText);
    }

    // 5. Deduplicated unread public messages + user-injected feedback
    const deltaLines: string[] = [];
    const feedbackStatements = new Set(coveredStatements);
    if (step.humanFeedback) {
      this.addNormalizedStatements(feedbackStatements, step.humanFeedback);
    }
    for (const m of unreadMsgs) {
      // Suppress same-run auto-posted briefs/decisions that are already covered in this turn's handoff/runRecord/humanFeedback;
      // always preserve independent broadcasts and distinct messages.
      if (m.runId === run.id && m.kind !== 'broadcast' && this.isCoveredByStatements(m.content, feedbackStatements)) {
        dedupedItems += 1;
        continue;
      }
      deltaLines.push(`- [#${m.seq} ${m.authorName}/${m.kind}] ${m.content}`);
    }
    if (step.humanFeedback?.trim()) {
      deltaLines.push(`【本轮人工追加指令】\n${step.humanFeedback.trim()}`);
    }
    if (deltaLines.length > 0) {
      addSection('deltaMessages', ['=== 新增未读消息与人工补充 ===', ...deltaLines].join('\n'));
    }

    const prompt = renderedSections.join('');
    return {
      prompt,
      lastDeliveredSeq: unreadMsgs.at(-1)?.seq,
      contextBreakdown: buildBreakdown('full', handoffDelivery, dedupedItems),
      deliverySnapshot,
    };
  }

  private async runGateCommand(
    workspacePath: string,
    command: string,
    signal: AbortSignal,
    timeoutMs = 60_000,
  ): Promise<{
    ok: boolean;
    status: 'passed' | 'failed' | 'timeout';
    exitCode: number | null;
    durationMs: number;
    output: string;
    command: string;
  }> {
    signal.throwIfAborted();
    const startedMs = Date.now();
    return new Promise((resolve) => {
      const child = spawn(command, {
        cwd: workspacePath,
        shell: true,
        detached: process.platform !== 'win32',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      let timedOut = false;
      let termination: Promise<void> | undefined;
      const appendOutput = (chunk: string) => {
        output = (output + chunk).slice(-64_000);
      };
      const stop = () => {
        termination ??= killProcessTree(child.pid);
      };
      const effectiveTimeout = timeoutMs >= 100 ? timeoutMs : 60_000;
      const timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, effectiveTimeout);
      signal.addEventListener('abort', stop, { once: true });
      child.stdout.setEncoding('utf8').on('data', appendOutput);
      child.stderr.setEncoding('utf8').on('data', appendOutput);
      child.on('error', (err) => appendOutput(err.message));
      child.once('close', async (code) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
        await termination;
        if (timedOut) appendOutput('\n门禁执行超时');
        const ok = code === 0 && !timedOut && !signal.aborted;
        const status: 'passed' | 'failed' | 'timeout' = timedOut
          ? 'timeout'
          : ok
            ? 'passed'
            : 'failed';
        resolve({
          ok,
          status,
          exitCode: timedOut ? null : code,
          durationMs: Date.now() - startedMs,
          output: output.trim(),
          command,
        });
      });
    });
  }

  private pauseForHuman(run: RunRecord, step: StepExecution, reason: string): void {
    step.status = 'waiting_human';
    run.status = 'waiting_human';
    run.humanPrompt = reason;
    run.updatedAt = new Date().toISOString();
    this.saveAndBroadcastRun(run);

    this.recordAgentEvent(run.id, {
      runId: run.id,
      stepId: step.id,
      agentId: step.agentId,
      type: 'need_human',
      content: reason,
    });

    const alertMsg = this.hubManager.appendPublicMessage(run.workspacePath, {
      authorId: 'system',
      authorName: 'AgentRelay 护栏',
      kind: 'alert',
      content: `任务暂停等待人工决策: ${reason}`,
      runId: run.id,
    });
    this.callbacks.onPublicMessage?.(alertMsg);
    this.emitIndexUpdated(run.workspacePath);
    this.emitNotification(run.id, 'warning', '需要人工介入', reason);
  }

  private upsertRunTurn(runId: string, turn: TurnExecutionRecord): void {
    const latest = this.store.getRun(runId);
    if (!latest) return;
    if (!Array.isArray(latest.turns)) {
      latest.turns = [];
    }
    const idx = latest.turns.findIndex((t) => t.id === turn.id);
    const snapshot = structuredClone(turn);
    if (idx >= 0) {
      latest.turns[idx] = snapshot;
    } else {
      latest.turns.push(snapshot);
    }
    this.recomputeTelemetryOnRun(latest);
    latest.updatedAt = new Date().toISOString();
    this.saveAndBroadcastRun(latest);
  }

  private recomputeTelemetryOnRun(run: RunRecord): void {
    if (!Array.isArray(run.turns)) {
      run.telemetrySummary = computeRunTelemetrySummary(run);
      return;
    }
    for (const s of run.steps) {
      const stepTurns = run.turns.filter((t) => t.stepId === s.id);
      if (stepTurns.length === 0) continue;
      s.turnCount = stepTurns.length;
      s.reconnectCount = stepTurns.reduce((acc, t) => acc + (t.reconnectCount || 0), 0);
      s.logEventCount = stepTurns.reduce((acc, t) => acc + (t.logEventCount || 0), 0);
      const durations = stepTurns
        .map((t) => t.durationMs)
        .filter((d): d is number => typeof d === 'number' && Number.isFinite(d) && d >= 0);
      if (durations.length > 0) {
        s.durationMs = durations.reduce((a, b) => a + b, 0);
      }
      s.usage = summarizeTurnsUsage(stepTurns, 'step', { simulationMode: run.simulationMode });
      const latestTurn = stepTurns[stepTurns.length - 1];
      if (latestTurn?.status === 'unknown' || latestTurn?.missingTerminalReceipt) {
        s.outcomeUnknown = true;
      } else if (latestTurn?.status === 'completed') {
        s.outcomeUnknown = false;
      }
    }
    run.telemetrySummary = computeRunTelemetrySummary(run);
  }

  private syncStepIntoRun(runId: string, step: StepExecution): RunRecord {
    const latest = this.store.getRun(runId);
    if (!latest) {
      throw new Error(`运行记录不存在: ${runId}`);
    }
    latest.steps[latest.currentStepIndex] = structuredClone(step);
    this.recomputeTelemetryOnRun(latest);
    latest.updatedAt = new Date().toISOString();
    return latest;
  }

  private saveAndBroadcastRun(run: RunRecord): void {
    if (Array.isArray(run.turns)) {
      this.recomputeTelemetryOnRun(run);
    }
    this.store.saveRun(run);
    this.callbacks.onRunUpdated?.(this.store.getRun(run.id) ?? structuredClone(run));
  }

  private recordAgentEvent(
    runId: string,
    partial: Omit<AgentEvent, 'id' | 'timestamp'>,
  ): void {
    const event: AgentEvent = {
      ...partial,
      id: `evt_${crypto.randomUUID().slice(0, 8)}`,
      timestamp: new Date().toISOString(),
    };
    this.store.appendRunEvent(event);
    this.callbacks.onAgentEvent?.(event);
  }

  private emitIndexUpdated(workspacePath: string): void {
    if (this.callbacks.onIndexUpdated) {
      this.callbacks.onIndexUpdated(this.hubManager.getOverview(workspacePath));
    }
  }

  private emitNotification(
    runId: string,
    level: RelayNotification['level'],
    title: string,
    message: string,
  ): void {
    this.callbacks.onNotification?.({
      id: `notif_${crypto.randomUUID().slice(0, 8)}`,
      level,
      title,
      message,
      runId,
      timestamp: new Date().toISOString(),
    });
  }
}
