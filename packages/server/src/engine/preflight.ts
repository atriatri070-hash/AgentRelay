import crypto from 'node:crypto';
import type {
  AgentId,
  CodexReasoningEffort,
  CreateRunRequest,
  PipelineStepDef,
  PreflightStepCheck,
  PreflightStepResolution,
  RunPreflightResponse,
  StepExecution,
  StepGatePlan,
} from '@agent-relay/shared';
import { isCodexReasoningEffort, isModelId, supportsModelSelection } from '@agent-relay/shared';
import type { AdapterRegistry } from '../adapters/registry.js';
import type { ConfigStore } from '../config/store.js';
import type { EnvironmentDoctor } from '../doctor/doctor.js';
import { getGateTimeoutMs, requiresStepGate } from './acceptance.js';

const GATE_RETRY_MAX_ROUNDS = 2;

interface PreflightContext {
  store: ConfigStore;
  doctor: EnvironmentDoctor;
  registry: AdapterRegistry;
}

function isAgentSubstitutionAllowed(def: PipelineStepDef | undefined): boolean {
  if (!def) return false;
  if (def.allowAgentSubstitution === true) return true;
  if (def.allowAgentSubstitution === false) return false;
  return Array.isArray(def.fallbackAgentIds) && def.fallbackAgentIds.length > 0;
}

export function checkModelOverride(store: ConfigStore, model: unknown, agentId: AgentId): string | undefined {
  if (model === undefined) return undefined;
  if (!isModelId(model)) throw new Error('模型 ID 格式无效');
  const agent = store.getAgent(agentId);
  if (!agent || !supportsModelSelection(agent)) {
    throw new Error(`Agent ${agentId} 的驱动当前不支持指定模型，请配置 {{model}} 参数或使用桌面待命驱动。`);
  }
  return model;
}

type RunReasoningOptions = Pick<CreateRunRequest, 'codexReasoningEffort' | 'stepReasoningEffortOverrides'>;

function checkReasoningEffort(value: unknown): CodexReasoningEffort | undefined {
  if (value === undefined || isCodexReasoningEffort(value)) return value;
  throw new Error('思考强度必须为 low、medium、high 或 xhigh');
}

export function getStepReasoningEffortOverrides(
  def: Pick<PipelineStepDef, 'id' | 'reasoningEffort' | 'partnerReasoningEffort'>,
  req?: RunReasoningOptions,
) {
  const stepOverrides = req?.stepReasoningEffortOverrides;
  const stepOverride = stepOverrides && Object.hasOwn(stepOverrides, def.id) ? stepOverrides[def.id] : undefined;
  const defaultEffort = checkReasoningEffort(req?.codexReasoningEffort);
  const stepEffort = checkReasoningEffort(def.reasoningEffort);
  const partnerEffort = checkReasoningEffort(def.partnerReasoningEffort);
  return {
    reasoningEffort: checkReasoningEffort(stepOverride) ?? stepEffort ?? defaultEffort,
    partnerReasoningEffort: partnerEffort ?? defaultEffort,
  };
}

export function createStepExecution(
  store: ConfigStore,
  def: PipelineStepDef,
  overrides?: {
    agentId?: AgentId;
    partnerReasoningAgentId?: AgentId;
    roleId?: string;
    partnerRoleId?: string;
    model?: string;
    partnerModel?: string;
  },
  req?: RunReasoningOptions,
): StepExecution {
  const effectiveAgentId = overrides?.agentId || def.agentId;
  const agentCfg = store.getAgent(effectiveAgentId);
  const effectiveRoleId = overrides?.roleId || def.defaultRoleId || agentCfg?.defaultRoleId;
  const rolePreset = effectiveRoleId ? store.getRole(effectiveRoleId) : undefined;

  const partnerCfg = def.partnerAgentId ? store.getAgent(def.partnerAgentId) : undefined;
  const effectivePartnerRoleId =
    overrides?.partnerRoleId || def.partnerRoleId || partnerCfg?.defaultRoleId;
  const partnerRolePreset = effectivePartnerRoleId
    ? store.getRole(effectivePartnerRoleId)
    : undefined;
  const partnerEffortAgentId = overrides?.partnerReasoningAgentId ?? def.partnerAgentId ?? 'codex';
  const partner = def.kind === 'negotiate' ? store.getAgent(partnerEffortAgentId) : undefined;
  const effort = getStepReasoningEffortOverrides(def, req);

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
    reasoningEffort: agentCfg?.driver === 'codex-cli' ? effort.reasoningEffort ?? agentCfg.reasoningEffort : undefined,
    partnerReasoningEffort: partner?.driver === 'codex-cli' ? effort.partnerReasoningEffort ?? partner.reasoningEffort : undefined,
    reasoningEffortUsesAgentDefault: agentCfg?.driver === 'codex-cli' && effort.reasoningEffort === undefined ? true : undefined,
    partnerReasoningEffortUsesAgentDefault: partner?.driver === 'codex-cli' && effort.partnerReasoningEffort === undefined ? true : undefined,
    status: 'pending',
    round: 0,
    maxRounds: def.retryOnGateFailure === true ? GATE_RETRY_MAX_ROUNDS : def.maxRounds ?? (def.kind === 'handoff' ? 1 : 3),
  };
}

export function resolvePipelineSteps(
  store: ConfigStore,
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
    const template = store.getPipeline(targetPipelineId);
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
      if (sc?.status !== 'skipped' && !store.getAgent(effectiveAgentId)) {
        throw new Error(`步骤 "${def.name}" 指定的 Agent "${effectiveAgentId}" 不存在`);
      }
      const overrideRoleId = req.stepRoleOverrides?.[def.id]?.trim();
      if (overrideRoleId && !store.getRole(overrideRoleId)) {
        throw new Error(`步骤 "${def.name}" 指定的角色帽子 "${overrideRoleId}" 不存在`);
      }
      const effectivePartnerId = sc?.partnerAgentId || def.partnerAgentId || 'codex';
      const resolvedModel =
        sc?.status === 'skipped'
          ? undefined
          : sc
            ? checkModelOverride(store, sc.requestedModel, effectiveAgentId)
            : checkModelOverride(store, req.stepModelOverrides?.[def.id], effectiveAgentId);
      const resolvedPartnerModel =
        sc?.status === 'skipped'
          ? undefined
          : sc
            ? checkModelOverride(store, sc.partnerModel, effectivePartnerId)
            : checkModelOverride(store, req.partnerModelOverrides?.[def.id], effectivePartnerId);
      return createStepExecution(store, def, {
        agentId: effectiveAgentId,
        partnerReasoningAgentId: sc?.partnerAgentId,
        roleId: overrideRoleId || undefined,
        model: resolvedModel,
        partnerModel: resolvedPartnerModel,
      }, req);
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

  const template = req.pipelineId ? store.getPipeline(req.pipelineId) : undefined;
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
    if (sc?.status !== 'skipped' && (!effectiveAgentId || !store.getAgent(effectiveAgentId))) {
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
        if (sc?.status !== 'skipped' && !store.getAgent(trimmedPartner)) {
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
        if (!store.getRole(trimmedRole)) {
          throw new Error(`步骤 "${name}" 指定的角色帽子 "${trimmedRole}" 不存在`);
        }
        defaultRoleId = trimmedRole;
      }
    }
    const overrideRoleId = req.stepRoleOverrides?.[id]?.trim();
    if (overrideRoleId && !store.getRole(overrideRoleId)) {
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
        if (!store.getRole(trimmedPartnerRole)) {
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
          ? checkModelOverride(store, sc.requestedModel, effectiveAgentId)
          : checkModelOverride(
              store,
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
          ? checkModelOverride(store, sc.partnerModel, partnerTargetForModel)
          : checkModelOverride(
              store,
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
      reasoningEffort: raw.reasoningEffort,
      partnerReasoningEffort: raw.partnerReasoningEffort,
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
      retryOnGateFailure: raw.retryOnGateFailure,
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
    return createStepExecution(store, normalizedDef, undefined, req);
  });

  return {
    pipelineId: template?.id,
    pipelineName: template ? template.name : '自定义流水线 (Custom)',
    stepDefs,
    steps,
  };
}

export function planGate(
  def: PipelineStepDef,
  earlierSteps: PipelineStepDef[],
  resolutions: Map<string, PreflightStepResolution>,
  autoApprove: boolean,
): { gate?: StepGatePlan; errors: string[] } {
  const command = typeof def.gateCommand === 'string' ? def.gateCommand.trim() : '';
  const required = requiresStepGate({ ...def, gateCommand: command });
  const gate: StepGatePlan | undefined = command
    ? { command, required, timeoutMs: getGateTimeoutMs(def.gateTimeoutMs) }
    : undefined;
  const errors: string[] = [];
  if (def.retryOnGateFailure !== undefined && typeof def.retryOnGateFailure !== 'boolean') {
    errors.push('门禁失败自动返工必须为布尔值');
  }
  if (def.retryOnGateFailure === true) {
    if (def.kind !== 'review') errors.push('仅审查步骤支持门禁失败自动返工');
    if (!gate?.required) errors.push('启用门禁失败自动返工需要配置必测门禁命令');
    if (def.maxRounds !== undefined && def.maxRounds !== GATE_RETRY_MAX_ROUNDS) {
      errors.push('门禁失败自动返工的审查轮次上限必须为 2（最多自动返工一次）');
    }
    const targetId = typeof def.rejectTargetStepId === 'string' ? def.rejectTargetStepId.trim() : '';
    const target = earlierSteps.find((step) => step.id === targetId);
    if (!target || target.kind !== 'handoff' || (target.optional && resolutions.get(target.id)?.action === 'skip')) {
      errors.push('门禁失败自动返工需要显式指定一个位于审查前且未跳过的实现（handoff）步骤');
    } else if (gate && errors.length === 0) {
      gate.retry = { targetStepId: target.id, targetStepName: target.name.trim(), maxRounds: GATE_RETRY_MAX_ROUNDS, enabled: autoApprove };
    }
  }
  return { gate, errors };
}

export async function preflightRun(
  { store, doctor, registry }: PreflightContext,
  req: CreateRunRequest,
): Promise<RunPreflightResponse> {
  checkReasoningEffort(req.codexReasoningEffort);
  const effortOverrides = req.stepReasoningEffortOverrides;
  if (effortOverrides !== undefined) {
    if (!effortOverrides || typeof effortOverrides !== 'object' || Array.isArray(effortOverrides)) {
      throw new Error('stepReasoningEffortOverrides 必须为步骤 ID 到思考强度的映射');
    }
    for (const effort of Object.values(effortOverrides)) checkReasoningEffort(effort);
  }
  const workspacePath = req.workspacePath?.trim()
    ? req.workspacePath.trim()
    : store.getWorkspaceState().currentPath;
  const simulationMode = req.simulationMode ?? false;
  const modelFallbackPolicy = req.modelFallbackPolicy ?? 'strict';
  const agentFingerprint = doctor.getConfigFingerprint();
  const checkedAt = new Date().toISOString();
  const allAgents = store.getAgents();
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
      const template = store.getPipeline(targetPipelineId);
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

  for (const [index, def] of candidateDefs.entries()) {
    const effort = getStepReasoningEffortOverrides(def, req);
    const resolution = resolutionMap.get(def.id);
    const optional = def.optional === true;
    const allowSub = isAgentSubstitutionAllowed(def);
    const originalAgentId = req.stepAgentOverrides?.[def.id]?.trim() || def.agentId;
    let effectiveAgentId = originalAgentId;
    let effectivePartnerAgentId = def.partnerAgentId;
    const stepBlockers: string[] = [];
    const stepWarnings: string[] = [];

    if (resolution?.action === 'skip') {
      if (!optional) {
        stepBlockers.push(`步骤「${def.name}」为必需步骤，不允许跳过`);
      } else {
        const origAgent = store.getAgent(originalAgentId);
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
          reasoningEffort: origAgent?.driver === 'codex-cli' ? effort.reasoningEffort ?? origAgent.reasoningEffort : undefined,
          strictModel: Boolean(def.strictModel),
          status: 'skipped',
          blockingReasons: [],
          warnings: ['已按发车前确认显式跳过此可选步骤'],
          suggestedSubstituteAgentIds: [],
        });
        continue;
      }
    }

    const gatePlan = planGate(def, candidateDefs.slice(0, index), resolutionMap, req.autoApprove !== false);
    stepBlockers.push(...gatePlan.errors);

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

    const agent = store.getAgent(effectiveAgentId);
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
    const partnerAgent = resolvedPartnerId ? store.getAgent(resolvedPartnerId) : undefined;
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
      readiness = await doctor.getReadinessForPreflight(agent);
      const isRealExec = !simulationMode && agent.mode !== 'simulate';

      if (isRealExec) {
        if (agent.driver === 'openai-compat') {
          if (!agent.apiBaseUrl?.trim()) {
            stepBlockers.push(`Agent「${agent.name}」尚未配置 API Base URL`);
          }
        } else if (agent.driver === 'standby-bridge') {
          const wsWorkers = registry.standby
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
      const partner = store.getAgent(pId);
      if (!partner) {
        stepBlockers.push(`对端 Agent "${pId}" 不存在`);
      } else if (!partner.enabled) {
        stepBlockers.push(`对端 Agent「${partner.name}」(${partner.id}) 已停用`);
      } else if (!simulationMode && partner.mode !== 'simulate') {
        const pReadiness = await doctor.getReadinessForPreflight(partner);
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
      reasoningEffort: agent?.driver === 'codex-cli' ? effort.reasoningEffort ?? agent.reasoningEffort : undefined,
      strictModel,
      partnerAgentId: effectivePartnerAgentId,
      partnerModel: resolvedPartnerModel,
      partnerReasoningEffort: def.kind === 'negotiate' && partnerAgent?.driver === 'codex-cli'
        ? effort.partnerReasoningEffort ?? partnerAgent.reasoningEffort
        : undefined,
      status,
      gate: gatePlan.gate,
      gateConfigurationErrors: gatePlan.errors.length ? gatePlan.errors : undefined,
      blockingReasons: stepBlockers,
      warnings: stepWarnings,
      readiness,
      suggestedSubstituteAgentIds,
    });
  }

  if (stepChecks.every((s) => s.status === 'skipped')) {
    topBlockers.push('至少需要保留 1 个未跳过的执行步骤');
  }

  const gatePlans = stepChecks.flatMap((step) => step.gate ? [[step.stepId, step.gate]] : []);
  const configFingerprint = gatePlans.length
    ? crypto.createHash('sha256').update(JSON.stringify([agentFingerprint, gatePlans])).digest('hex')
    : agentFingerprint;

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
