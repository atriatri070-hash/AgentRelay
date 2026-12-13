import { canResumeAgent, sessionUsage } from './sessionUsage.js';
import crypto from 'node:crypto';
import type {
  AgentConfig,
  AgentEvent,
  AgentId,
  CreateRunRequest,
  DirectMessage,
  HandoffTask,
  HubOverview,
  PipelineStepDef,
  PreflightStepCheck,
  PreflightStepResolution,
  PublicMessage,
  RelayNotification,
  ResumeRunRequest,
  RunPreflightResponse,
  RunPreflightSnapshot,
  RunRecord,
  SessionContextWaterline,
  StepExecution,
  StepSessionBinding,
  TurnExecutionRecord,
} from '@agent-relay/shared';
import {
  computeRunTelemetrySummary,
  isModelId,
  summarizeTurnsUsage,
  supportsModelSelection,
} from '@agent-relay/shared';
import type { AdapterRegistry } from '../adapters/registry.js';
import type { ConfigStore } from '../config/store.js';
import { EnvironmentDoctor } from '../doctor/doctor.js';
import type { GitManager } from '../hub/gitManager.js';
import type { HubManager } from '../hub/hubManager.js';
import {
  appendStepEvidence,
  collectStepChangedFiles,
  evaluateCurrentRoundAcceptance,
  getGateApprovalBlock,
  recordGateNotRunEvidence,
  recordModelSelfReportEvidences,
  runStepGateIfConfigured,
} from './acceptance.js';
import {
  CircuitBreaker,
  CooldownManager,
  GuardrailError,
  WorkspaceLockManager,
} from './guardrails.js';
import { checkModelOverride, createStepExecution, getStepReasoningEffortOverrides, planGate, preflightRun, resolvePipelineSteps } from './preflight.js';
import {
  assemblePrompt,
  buildHandoffPayload,
  buildSessionWaterlineSnapshot,
  DEFAULT_API_INLINE_MAX_CHARS,
  DEFAULT_MAX_SESSION_INPUT_TOKENS,
  DEFAULT_SESSION_IDLE_TTL_MS,
  evaluateSessionWaterline,
  hashText,
} from './promptBuilder.js';
import {
  detectGenericSafetyFluff,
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

export class Orchestrator {
  private readonly store: ConfigStore;
  private readonly hubManager: HubManager;
  private readonly gitManager: GitManager;
  private readonly registry: AdapterRegistry;
  private readonly doctor: EnvironmentDoctor;
  private readonly callbacks: OrchestratorCallbacks;
  private readonly simCooldownMs?: number;
  private readonly apiInlineMaxChars: number;
  private readonly maxSessionInputTokens: number;
  private readonly sessionIdleTtlMs: number;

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
    maxSessionInputTokens?: number;
    sessionIdleTtlMs?: number;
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
    this.maxSessionInputTokens =
      typeof deps.maxSessionInputTokens === 'number' && deps.maxSessionInputTokens >= 100
        ? Math.round(deps.maxSessionInputTokens)
        : DEFAULT_MAX_SESSION_INPUT_TOKENS;
    this.sessionIdleTtlMs =
      typeof deps.sessionIdleTtlMs === 'number' && deps.sessionIdleTtlMs >= 1_000
        ? Math.round(deps.sessionIdleTtlMs)
        : DEFAULT_SESSION_IDLE_TTL_MS;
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

  public preflightRun(req: CreateRunRequest): Promise<RunPreflightResponse> {
    return preflightRun({ store: this.store, doctor: this.doctor, registry: this.registry }, req);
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

    const workspacePath = req.workspacePath?.trim()
      ? req.workspacePath.trim()
      : this.store.getWorkspaceState().currentPath;

    const hasExplicitPreflight = Boolean(
      req.preflightFingerprint || req.enforcePreflight || (req.preflightResolutions && req.preflightResolutions.length > 0),
    );
    const preflightReport = await this.preflightRun(req);
    if (req.preflightFingerprint && req.preflightFingerprint !== preflightReport.configFingerprint) {
      throw new Error('STALE_PREFLIGHT: 预览后 Agent 配置或门禁计划已发生变化，请刷新发车预检后再启动。');
    }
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
      if (sc.gateConfigurationErrors?.length) {
        throw new Error(`步骤「${sc.stepName}」无法启动：${sc.gateConfigurationErrors.join('；')}`);
      }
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

    const stepDefs = new Map<string, PipelineStepDef>();
    let steps: StepExecution[] = [];
    let pipelineName = '动态自由交棒 (Dynamic)';
    let pipelineId = req.pipelineId;
    let entryAgentId = req.entryAgentId;

    if (req.mode === 'pipeline') {
      const resolved = resolvePipelineSteps(this.store, req, preflightByStepId);
      const resolvedDefs = Array.from(resolved.stepDefs.values());
      for (const [index, def] of resolvedDefs.entries()) {
        const checked = preflightByStepId.get(def.id);
        if (checked?.status === 'skipped') continue;
        const actual = planGate(def, resolvedDefs.slice(0, index), resolutionMap, req.autoApprove !== false);
        if (actual.errors.length || JSON.stringify(actual.gate) !== JSON.stringify(checked?.gate)) {
          throw new Error('STALE_PREFLIGHT: 门禁计划已发生变化，请刷新发车预检后再启动。');
        }
      }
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
      const confirmedEntryModel = checkModelOverride(this.store, entryCheck?.requestedModel ?? req.entryModel, entry);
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
      const entryStep = createStepExecution(this.store, initialDef, {
        roleId: overrideRoleId || undefined,
        model: confirmedEntryModel,
      }, req);
      if (entryCheck && entryCheck.effectiveAgentId !== entryCheck.originalAgentId) {
        entryStep.substitutedFromAgentId = entryCheck.originalAgentId;
      }
      steps = [entryStep];
    }

    this.hubManager.initHub(workspacePath);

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
          ? checkModelOverride(this.store, sc.requestedModel, sc.effectiveAgentId)
          : undefined;
        if (step.kind === 'negotiate') {
          const nextPartnerId = sc.partnerAgentId || step.partnerAgentId || 'codex';
          step.partnerAgentId = nextPartnerId;
          step.partnerModel = sc.partnerModel
            ? checkModelOverride(this.store, sc.partnerModel, nextPartnerId)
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
        gate: sc.gate,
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
      discussionSource: req.discussionSource ? structuredClone(req.discussionSource) : undefined,
      id: runId,
      workspacePath,
      mode: req.mode,
      pipelineId,
      pipelineName,
      customSteps: req.mode === 'pipeline' ? structuredClone(Array.from(stepDefs.values())) : undefined,
      preflightSnapshot,
      entryAgentId,
      codexModel: req.codexModel,
      codexReasoningEffort: req.codexReasoningEffort,
      stepReasoningEffortOverrides: req.stepReasoningEffortOverrides,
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
    return this.withRunLock(runId, () => this.stopRun(runId, false));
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

    delete run.activeDiscussion;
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

  private readonly busyRuns = new Set<string>();

  public isBusy(runId: string) { return this.busyRuns.has(runId); }

  public async withRunLock<T>(runId: string, fn: () => Promise<T>): Promise<T> {
    if (this.isBusy(runId)) throw new Error('任务正在询问执行者或切换状态');
    this.busyRuns.add(runId);
    try { return await fn(); } finally { this.busyRuns.delete(runId); }
  }

  public async resumeRun(runId: string, req: ResumeRunRequest): Promise<RunRecord> {
    return this.withRunLock(runId, () => this.resumeLocked(runId, req));
  }

  private async resumeLocked(runId: string, req: ResumeRunRequest): Promise<RunRecord> {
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

    delete run.activeDiscussion;
    if (req.action === 'reject') {
      run.status = 'cancelled';
      run.humanPrompt = undefined;
      run.updatedAt = new Date().toISOString();
      const curStep = run.steps[run.currentStepIndex];
      if (curStep) {
        appendStepEvidence(curStep, {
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
    const curStep = run.steps[run.currentStepIndex];
    if (curStep?.status === 'waiting_human' && req.action === 'approve' && !feedback && !req.nextAgentId && !curStep.awaitingFreshRetry) {
      const block = getGateApprovalBlock(curStep, this.getStepDefinition(run, curStep));
      if (block) throw new Error(block);
    }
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

    if (curStep) {
      curStep.approvalBlockedReason = undefined;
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
          appendStepEvidence(curStep, {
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
    if (requestedModel) checkModelOverride(this.store, requestedModel, agent.id);
    if (role === 'counterpart') step.partnerModel = requestedModel;
    else step.requestedModel = requestedModel;

    let emittedIntentActivity = false;
    let emittedDoneActivity = false;
    let capturedIntent: string | undefined;
    let capturedDidWhat: string | undefined;

    const activeStepDef = control.stepDefs.get(step.stepDefId);
    const effortOverrides = getStepReasoningEffortOverrides(activeStepDef ?? { id: step.stepDefId }, run);
    const effortField = role === 'counterpart' ? 'partnerReasoningEffort' : 'reasoningEffort';
    const usesDefaultField = role === 'counterpart' ? 'partnerReasoningEffortUsesAgentDefault' : 'reasoningEffortUsesAgentDefault';
    const configuredEffort = (step[usesDefaultField] ? undefined : step[effortField]) ?? effortOverrides[effortField];
    const reasoningEffort = agent.driver === 'codex-cli' ? configuredEffort ?? agent.reasoningEffort : undefined;
    step[effortField] = reasoningEffort;
    step[usesDefaultField] = agent.driver === 'codex-cli' && configuredEffort === undefined ? true : undefined;
    const signal = control.abortController.signal;
    signal.throwIfAborted();

    const effectiveDriver =
      run.simulationMode || agent.mode === 'simulate' ? 'simulator' : agent.driver;
    if (role === 'primary' && step.cliSessionId && step.sessionBinding?.reasoningEffort !== reasoningEffort) {
      step.cliSessionId = undefined;
      step.sessionBinding = undefined;
      step.resumedSession = false;
      step.latestContextWaterline = undefined;
      this.saveAndBroadcastRun(this.syncStepIntoRun(run.id, step));
    }
    const canAttemptResume =
      role === 'primary' &&
      Boolean(step.cliSessionId) &&
      (run.simulationMode || canResumeAgent(agent));
    let activeResumeSessionId = canAttemptResume ? step.cliSessionId : undefined;
    let usedResumeSession = Boolean(activeResumeSessionId);
    let rotatedWaterline: SessionContextWaterline | undefined;
    let preTurnWaterline: SessionContextWaterline | undefined;

    if (canAttemptResume && step.sessionBinding) {
      const waterlineEval = evaluateSessionWaterline({
        binding: step.sessionBinding,
        maxSessionInputTokens: this.maxSessionInputTokens,
        sessionIdleTtlMs: this.sessionIdleTtlMs,
      });
      if (waterlineEval) {
        if (waterlineEval.shouldRotate) {
          rotatedWaterline = waterlineEval.waterline;
          activeResumeSessionId = undefined;
          usedResumeSession = false;
          step.cliSessionId = undefined;
          step.sessionBinding = undefined;
          step.latestContextWaterline = rotatedWaterline;
          const runBeforeRotate = this.store.getRun(run.id);
          const stepBeforeRotate = runBeforeRotate?.steps[runBeforeRotate.currentStepIndex];
          if (runBeforeRotate && stepBeforeRotate?.id === step.id) {
            stepBeforeRotate.cliSessionId = undefined;
            stepBeforeRotate.sessionBinding = undefined;
            stepBeforeRotate.latestContextWaterline = rotatedWaterline;
            runBeforeRotate.updatedAt = new Date().toISOString();
            this.saveAndBroadcastRun(runBeforeRotate);
          }
          this.recordAgentEvent(run.id, {
            runId: run.id,
            stepId: step.id,
            agentId: agent.id,
            type: 'status',
            content: rotatedWaterline.rotatedMessage ?? '同步骤会话已触发上下文水位熔断，自动切换全新干净会话',
            meta: {
              waterlineRotated: true,
              rotatedReason: rotatedWaterline.rotatedReason,
              currentTokens: rotatedWaterline.currentTokens,
              maxTokens: rotatedWaterline.maxTokens,
            },
          });
        } else {
          preTurnWaterline = waterlineEval.waterline;
        }
      }
    }

    const runExecute = async (resumeSessionId?: string) => {
      const assembled = await assemblePrompt(
        {
          store: this.store,
          hubManager: this.hubManager,
          gitManager: this.gitManager,
          apiInlineMaxChars: this.apiInlineMaxChars,
        },
        run,
        step,
        agent,
        instruction,
        role,
        activeStepDef,
        resumeSessionId,
      );
      signal.throwIfAborted();

      if (rotatedWaterline) {
        assembled.contextBreakdown.sessionWaterline = rotatedWaterline;
      } else if (preTurnWaterline && resumeSessionId) {
        assembled.contextBreakdown.sessionWaterline = preTurnWaterline;
      }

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
          reasoningEffortOverride: reasoningEffort,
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
      const accounting = sessionUsage(res.usage,
        Boolean(resumeSessionId && resumeSessionId === turnRecord.cliSessionId),
        step.sessionBinding?.sessionId === resumeSessionId ? step.sessionBinding?.codexTotals : undefined);
      turnRecord.usage = accounting.usage;
      turnRecord.reportedUsage = accounting.totals;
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
      const roleTag = activeRole ? ` · ${activeRole.name}` : '';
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
      (run.simulationMode || canResumeAgent(agent))
    ) {
      const latestRec = this.hubManager.getRunRecord(run.workspacePath, run.id);
      const latestRecMd = this.hubManager.getRunRecordMarkdown(run.workspacePath, run.id).trim();
      const prevBinding =
        usedResumeSession && step.sessionBinding?.sessionId === step.cliSessionId
          ? step.sessionBinding
          : undefined;
      const deliveredChars = turnRecord.contextBreakdown?.totalChars ?? 0;
      const nextBinding: StepSessionBinding = {
        sessionId: step.cliSessionId,
        runId: run.id,
        stepId: step.id,
        agentId: agent.id,
        workspacePath: run.workspacePath,
        driver: effectiveDriver,
        reasoningEffort,
        lastDeliveredRound: step.round,
        lastDeliveredHandoffFilePath: deliverySnapshot.handoffFilePath,
        lastRulesHash: deliverySnapshot.rulesHash,
        lastSystemPromptHash: deliverySnapshot.systemPromptHash,
        lastRolePromptHash: deliverySnapshot.rolePromptHash,
        lastDecisionsHash: hashText(latestRecMd),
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
        lastActivityAt: new Date().toISOString(),
        codexTotals: turnRecord.reportedUsage,
        latestInputTokens: turnRecord.usage?.inputTokens ?? (turnRecord.reportedUsage ? undefined : prevBinding?.latestInputTokens),
        accumulatedPromptChars: (prevBinding?.accumulatedPromptChars ?? 0) + deliveredChars,
        sessionTurnCount: (prevBinding?.sessionTurnCount ?? 0) + 1,
      };
      const postTurnWaterline = buildSessionWaterlineSnapshot(nextBinding, this.maxSessionInputTokens);
      const stepWaterline: SessionContextWaterline = rotatedWaterline
        ? {
            ...postTurnWaterline,
            rotatedReason: rotatedWaterline.rotatedReason,
            rotatedMessage: rotatedWaterline.rotatedMessage,
          }
        : postTurnWaterline;
      if (turnRecord.contextBreakdown && !rotatedWaterline) {
        turnRecord.contextBreakdown.sessionWaterline = postTurnWaterline;
        this.upsertRunTurn(run.id, turnRecord);
      }
      step.sessionBinding = nextBinding;
      step.latestContextWaterline = stepWaterline;
      const runForBinding = this.store.getRun(run.id);
      const storedStepForBinding = runForBinding?.steps[runForBinding.currentStepIndex];
      if (runForBinding && storedStepForBinding?.id === step.id) {
        storedStepForBinding.sessionBinding = structuredClone(nextBinding);
        storedStepForBinding.cliSessionId = step.cliSessionId;
        storedStepForBinding.latestContextWaterline = structuredClone(stepWaterline);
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
    const changedFiles = await collectStepChangedFiles(
      { store: this.store, gitManager: this.gitManager },
      latestRun.id,
      latestStep.id,
      latestRun.workspacePath,
    );
    const persistedHandoffPath = this.persistStepVerbatimOutput(latestRun, latestStep, agent.name, handoffText, {
      toAgentId: nextStep?.agentId,
      artifactPaths,
    });
    recordModelSelfReportEvidences(latestStep, turn.output, latestStep.round, persistedHandoffPath, changedFiles);

    if (parsed.needHuman) {
      if (stepDef?.gateCommand || stepDef?.acceptance?.requireGatePass) {
        recordGateNotRunEvidence(latestStep, stepDef, '模型请求人工介入，测试门禁未运行', persistedHandoffPath, changedFiles);
      }
      evaluateCurrentRoundAcceptance(latestStep, stepDef, latestStep.round);
      this.pauseForHuman(latestRun, latestStep, parsed.needHuman);
      return;
    }
    if (!parsed.done || parsed.changesRequested) {
      if (stepDef?.gateCommand || stepDef?.acceptance?.requireGatePass) {
        recordGateNotRunEvidence(latestStep, stepDef, '步骤未输出 [DONE]，测试门禁未运行', persistedHandoffPath, changedFiles);
      }
      evaluateCurrentRoundAcceptance(latestStep, stepDef, latestStep.round);
      this.pauseForHuman(latestRun, latestStep, '当前步骤需要明确的 [DONE] 才能自动交棒。');
      return;
    }

    if (stepDef?.acceptance?.criteria?.length) {
      appendStepEvidence(latestStep, {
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

    const gate = await runStepGateIfConfigured(
      this.hubManager,
      latestRun,
      latestStep,
      stepDef,
      control.abortController.signal,
      changedFiles,
      persistedHandoffPath,
      '门禁',
    );
    if (gate.aborted) return;

    const acceptanceCheck = evaluateCurrentRoundAcceptance(latestStep, stepDef, latestStep.round);
    if (!acceptanceCheck.ok) {
      const detail =
        latestStep.gateOutput && latestStep.latestGateStatus !== 'passed'
          ? `\n${latestStep.gateOutput.slice(0, 900)}${latestStep.gateLogFilePath ? `\n完整门禁日志: .agent-hub/${latestStep.gateLogFilePath}` : ''}`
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
    const changedFiles = await collectStepChangedFiles(
      { store: this.store, gitManager: this.gitManager },
      latestRun.id,
      latestStep.id,
      latestRun.workspacePath,
    );
    const persistedHandoffPath = this.persistStepVerbatimOutput(latestRun, latestStep, reviewer.name, handoffText, {
      toAgentId: nextStep?.agentId ?? partnerId,
      artifactPaths: turn.artifactPaths,
    });
    recordModelSelfReportEvidences(latestStep, turn.output, latestStep.round, persistedHandoffPath, changedFiles);

    if (parsed.needHuman) {
      appendStepEvidence(latestStep, {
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
        recordGateNotRunEvidence(latestStep, stepDef, '审查请求人工介入，测试门禁未运行', persistedHandoffPath, changedFiles);
      }
      evaluateCurrentRoundAcceptance(latestStep, stepDef, latestStep.round);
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
      appendStepEvidence(latestStep, {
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
        recordGateNotRunEvidence(latestStep, stepDef, '审查打回修改，测试门禁未运行', persistedHandoffPath, changedFiles);
      }
      evaluateCurrentRoundAcceptance(latestStep, stepDef, latestStep.round);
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
        this.returnReviewForRework(latestRun, latestStep, targetIndex, handoffText, control, {
          headerLabel: `审查打回 Round ${latestStep.round}`,
          artifactPaths: turn.artifactPaths,
          existingRelPath: persistedHandoffPath,
        });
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
      appendStepEvidence(latestStep, {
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
        recordGateNotRunEvidence(latestStep, stepDef, '审查缺少明确 [LGTM]，测试门禁未运行', persistedHandoffPath, changedFiles);
      }
      evaluateCurrentRoundAcceptance(latestStep, stepDef, latestStep.round);
      this.pauseForHuman(latestRun, latestStep, '审查需要明确的 [LGTM] 才能自动通过。');
      return;
    }

    appendStepEvidence(latestStep, {
      round: latestStep.round,
      criterion: `${reviewer.name} 代码审查结论`,
      verdict: 'passed',
      source: 'review_agent',
      summary: `第 ${latestStep.round} 轮代码审查通过 [LGTM]`,
      required: true,
      changedFiles,
      handoffFilePath: persistedHandoffPath,
    });

    const gate = await runStepGateIfConfigured(
      this.hubManager,
      latestRun,
      latestStep,
      stepDef,
      control.abortController.signal,
      changedFiles,
      persistedHandoffPath,
      '审查后门禁',
    );
    if (gate.aborted) return;

    const acceptanceCheck = evaluateCurrentRoundAcceptance(latestStep, stepDef, latestStep.round);
    if (!acceptanceCheck.ok) {
      let retryBlocked: string | undefined;
      if (stepDef?.retryOnGateFailure === true && latestRun.autoApprove && gate.retryableFailure) {
        const targetIndex = latestRun.steps.findIndex((candidate) =>
          candidate.stepDefId === stepDef.rejectTargetStepId?.trim() && candidate.kind === 'handoff' && candidate.status !== 'skipped');
        if (latestStep.round >= latestStep.maxRounds || latestRun.hopsUsed >= latestRun.maxHops) {
          retryBlocked = `门禁失败，自动返工预算已用完（审查 ${latestStep.round}/${latestStep.maxRounds} 轮，交棒 ${latestRun.hopsUsed}/${latestRun.maxHops} 次）。`;
        } else if (targetIndex < 0 || targetIndex >= latestRun.currentStepIndex) {
          retryBlocked = '门禁失败，预检指定的实现步骤当前不可执行。';
        } else {
          const failure = gate.retryableFailure;
          const reworkText = [
            '审查已通过，但本轮必测门禁失败。请修复导致失败的问题，并保持已确认的验收命令和验收范围。',
            `门禁命令: ${failure.command}`,
            `退出码: ${failure.exitCode}`,
            failure.outputExcerpt ? `关键日志:\n${failure.outputExcerpt}` : '',
            failure.logFilePath ? `完整门禁日志: .agent-hub/${failure.logFilePath}` : '',
            `本轮审查原文: .agent-hub/${persistedHandoffPath}`,
          ].filter(Boolean).join('\n\n');
          latestStep.status = 'rejected';
          latestStep.summary = `第 ${latestStep.round} 轮门禁失败，已打回返工`;
          this.returnReviewForRework(latestRun, latestStep, targetIndex, reworkText, control, {
            headerLabel: `门禁失败打回 Round ${latestStep.round}`,
            artifactPaths: turn.artifactPaths,
            preserveSourceOutput: true,
          });
          return;
        }
      }
      const detail =
        latestStep.gateOutput && latestStep.latestGateStatus !== 'passed'
          ? `\n${latestStep.gateOutput.slice(0, 900)}${latestStep.gateLogFilePath ? `\n完整门禁日志: .agent-hub/${latestStep.gateLogFilePath}` : ''}`
          : '';
      this.pauseForHuman(
        latestRun,
        latestStep,
        `${retryBlocked ? `${retryBlocked}\n` : ''}${acceptanceCheck.reason ?? '审查后必需验收条件未满足'}${detail}`,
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

  private returnReviewForRework(
    run: RunRecord,
    review: StepExecution,
    targetIndex: number,
    handoffText: string,
    control: ActiveRunControl,
    handoff: {
      headerLabel: string;
      artifactPaths?: string[];
      existingRelPath?: string;
      preserveSourceOutput?: boolean;
    },
  ): void {
    run.hopsUsed = control.circuitBreaker.recordHop();
    for (let i = targetIndex; i < run.currentStepIndex; i++) {
      if (run.steps[i].status === 'skipped') continue;
      run.steps[i].status = 'pending';
      run.steps[i].finishedAt = undefined;
    }
    const target = run.steps[targetIndex];
    this.applyStepHandoff(run, review, target, handoffText, handoff);
    this.hubManager.updateRunRecord(run.workspacePath, run.id, {
      nextStep: `${handoff.headerLabel}给 ${target.agentId} 修复（原文: .agent-hub/${target.handoffFilePath}）`,
    });
    run.currentStepIndex = targetIndex;
    run.updatedAt = new Date().toISOString();
    this.saveAndBroadcastRun(run);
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
    const changedFiles = await collectStepChangedFiles(
      { store: this.store, gitManager: this.gitManager },
      latestRun.id,
      latestStep.id,
      latestRun.workspacePath,
    );
    const handoffText = lastSummary || lastOutput || '对线完成';
    const persistedHandoffPath = this.persistStepVerbatimOutput(latestRun, latestStep, diplomat.name, handoffText, {
      toAgentId: nextStep?.agentId ?? partner.id,
      artifactPaths,
    });
    if (lastOutput || lastSummary) {
      recordModelSelfReportEvidences(
        latestStep,
        lastOutput || lastSummary,
        latestStep.round,
        persistedHandoffPath,
        changedFiles,
      );
    }

    if (!agreed) {
      if (stepDef?.gateCommand || stepDef?.acceptance?.requireGatePass) {
        recordGateNotRunEvidence(latestStep, stepDef, '对线未取得明确 [LGTM]，测试门禁未运行', persistedHandoffPath, changedFiles);
      }
      evaluateCurrentRoundAcceptance(latestStep, stepDef, latestStep.round);
      this.pauseForHuman(
        latestRun,
        latestStep,
        '对线尚未取得明确的 [LGTM]，请确认结果或重新执行。',
      );
      return;
    }

    if (stepDef?.acceptance?.criteria?.length) {
      appendStepEvidence(latestStep, {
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

    const gate = await runStepGateIfConfigured(
      this.hubManager,
      latestRun,
      latestStep,
      stepDef,
      control.abortController.signal,
      changedFiles,
      persistedHandoffPath,
      '对线后门禁',
    );
    if (gate.aborted) return;

    const acceptanceCheck = evaluateCurrentRoundAcceptance(latestStep, stepDef, latestStep.round);
    if (!acceptanceCheck.ok) {
      const detail =
        latestStep.gateOutput && latestStep.latestGateStatus !== 'passed'
          ? `\n${latestStep.gateOutput.slice(0, 900)}${latestStep.gateLogFilePath ? `\n完整门禁日志: .agent-hub/${latestStep.gateLogFilePath}` : ''}`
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
      const nextStep = createStepExecution(this.store, {
        id: `dynamic-hop-${latestRun.hopsUsed}`,
        name: `动态接力 (${targetAgent.name})`,
        kind: 'handoff',
        agentId: targetId,
        instruction: '',
        maxRounds: 1,
      }, undefined, latestRun);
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
      preserveSourceOutput?: boolean;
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
    if (!options?.preserveSourceOutput) fromStep.outputHandoffFilePath = relPath;
    this.emitIndexUpdated(run.workspacePath);
    toStep.handoffFilePath = relPath;
    toStep.handoffSourceStepName = fromStep.name;
    toStep.handoffSourceAgentId = fromStep.agentId;
    toStep.handoffSourceRound = fromStep.round;
    toStep.handoffHeaderLabel = options?.headerLabel;
    toStep.handoffNote = buildHandoffPayload(fromStep, fullOutput, relPath, options?.headerLabel);
  }

  private getStepDefinition(run: RunRecord, step: StepExecution): PipelineStepDef | undefined {
    return this.activeControls.get(run.id)?.stepDefs.get(step.stepDefId) ??
      (run.customSteps ?? (run.pipelineId ? this.store.getPipeline(run.pipelineId)?.steps : undefined))
        ?.find((def) => def.id === step.stepDefId);
  }

  private pauseForHuman(run: RunRecord, step: StepExecution, reason: string): void {
    step.status = 'waiting_human';
    step.approvalBlockedReason = step.awaitingFreshRetry ? undefined : getGateApprovalBlock(step, this.getStepDefinition(run, step));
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
