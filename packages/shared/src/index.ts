export type BuiltinAgentId = 'antigravity' | 'claude' | 'codex' | 'deepseek';
export type AgentId = BuiltinAgentId | (string & {});

export type AdapterDriverType =
  | 'antigravity-cli'
  | 'claude-cli'
  | 'codex-cli'
  | 'deepseek-cli'
  | 'custom-cli'
  | 'standby-bridge'
  | 'openai-compat';

export type AgentExecutionMode = 'real' | 'simulate';
export type ModelFallbackPolicy = 'strict' | 'fallback_same_agent';
export type SessionResumeFallbackPolicy = 'pause_on_fail' | 'fallback_fresh';

export interface RunHandoffRecord {
  runId: string;
  pipelineName: string;
  goal: string;
  decisions: string[];
  rejected: string[];
  humanConstraints: string[];
  verifications: string[];
  nextStep?: string;
  updatedAt: string;
}

export type AgentPermissionLevel = 'full' | 'workspace' | 'readonly' | 'default';
export type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';

export const CODEX_REASONING_EFFORTS: readonly CodexReasoningEffort[] = [
  'low',
  'medium',
  'high',
  'xhigh',
] as const;

export function isCodexReasoningEffort(value: unknown): value is CodexReasoningEffort {
  return (
    value === 'low' ||
    value === 'medium' ||
    value === 'high' ||
    value === 'xhigh'
  );
}

export const DEFAULT_AGENT_SYSTEM_PROMPT = [
  '【跨任务通用底线】',
  '1. 优先阅读 `.agent-hub/INDEX.md` 与公共区增量消息，按需读取详情文件，遵守 `.agent-hub/public/rules.md`。',
  '2. 具体职责与输出风格以本轮所戴「角色帽子」为准；所有结论与改动需落到具体文件与可执行事实，禁止空话套话。',
  '3. 回复中按需附带行动简报与协议标记：[INTENT: ...]、[DID: ...]、[DONE]、[LGTM]、[CHANGES_REQUESTED]、[HANDOFF @agentId: 原因] 或 [NEED_HUMAN: 问题]。',
].join('\n');

export interface AgentConfig {
  capabilityNote?: string;
  id: AgentId;
  name: string;
  role: string;
  description: string;
  driver: AdapterDriverType;
  builtin: boolean;
  enabled: boolean;
  color: string;
  badge: string;
  /** CLI binary name or absolute path */
  command: string;
  /** Extra CLI args template; supports {{prompt}}, {{workspace}}, {{model}} */
  argsTemplate: string[];
  /** CLI execution permission / sandbox level (defaults to 'full' for built-in CLI agents) */
  permissionLevel?: AgentPermissionLevel;
  /** Optional API endpoint for openai-compat driver */
  apiBaseUrl?: string;
  /** Optional API key environment variable name */
  apiKeyEnv?: string;
  /** Optional model identifier */
  model?: string;
  reasoningEffort?: CodexReasoningEffort;
  availableModels?: string[];
  /** Anti-ban / rate-limit guard: minimum cooldown between calls (ms) */
  cooldownMs: number;
  /** Per-step timeout (ms) */
  timeoutMs: number;
  /** System instructions injected before every prompt */
  systemPrompt: string;
  /** Default Role Preset ("hat") ID worn by this agent when none is specified */
  defaultRoleId?: string;
  /** Execution mode override */
  mode: AgentExecutionMode;
}

export function isModelId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(value);
}

export function supportsModelSelection(agent: Pick<AgentConfig, 'driver' | 'argsTemplate'>): boolean {
  return ['standby-bridge', 'openai-compat', 'codex-cli', 'claude-cli', 'antigravity-cli'].includes(agent.driver) ||
    agent.argsTemplate.some((arg) => arg.includes('{{model}}'));
}

export interface RolePreset {
  id: string;
  name: string;
  icon: string;
  summary: string;
  /** Role-specific system prompt dynamically composed with the chosen Agent */
  prompt: string;
  builtin: boolean;
  tags: string[];
}

export type AgentEventType =
  | 'activity'
  | 'thinking'
  | 'tool_call'
  | 'message'
  | 'file_changed'
  | 'need_human'
  | 'done'
  | 'error'
  | 'status'
  | 'reconnect';

export interface AgentEvent {
  id: string;
  runId: string;
  stepId: string;
  /** Parent Agent turn ID so stderr/reconnect/log events belong to their original turn */
  turnId?: string;
  agentId: AgentId;
  type: AgentEventType;
  content: string;
  timestamp: string;
  meta?: Record<string, unknown>;
}

/**
 * Task-level token usage normalized across CLI/API adapters.
 * Semantic contract: `cachedInputTokens` is ALWAYS a subset of `inputTokens`,
 * so `totalTokens === inputTokens + outputTokens` and cached input is never double-counted.
 */
export interface TokenUsage {
  inputTokens: number;
  cachedInputTokens?: number;
  outputTokens: number;
  totalTokens: number;
  cachedInputSemantics: 'included_in_input';
  source?: string;
}

export type UsageCoverage = 'complete' | 'partial' | 'unknown' | 'simulated' | 'historical';

export interface UsageSummary {
  scope: 'run' | 'step';
  coverage: UsageCoverage;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  turnsWithUsage: number;
  totalTurns: number;
  note?: string;
}

export type ContextMode = 'standard' | 'lightweight';

export type PromptDeliveryMode = 'full' | 'lightweight' | 'resume_delta';

export interface SessionContextWaterline {
  /** Conservative rotation signal, not measured context occupancy */
  currentTokens: number;
  /** Configured token threshold before automatic fresh-session rotation */
  maxTokens: number;
  /** Guard ratio (currentTokens / maxTokens), rounded to 3 decimals */
  ratio: number;
  /** 'actual' is retained only for legacy snapshots of reported input. */
  source: 'reported_input' | 'estimated' | 'actual';
  /** Last usable CLI input count. May be cumulative across a session or calls. */
  reportedInputTokens?: number;
  /** Estimate from the cumulative prompt text delivered by AgentRelay. */
  estimatedPromptTokens?: number;
  /** Current waterline health state */
  status: 'healthy' | 'warning' | 'rotated';
  /** Why automatic fresh-session rotation was triggered, if status === 'rotated' */
  rotatedReason?: 'token_waterline' | 'idle_ttl';
  /** Human-readable explanation when rotated */
  rotatedMessage?: string;
  /** Number of consecutive turns executed within the current CLI session */
  sessionTurnCount?: number;
}

/**
 * Character-count breakdown of the exact prompt sent for a single Agent turn.
 * Only counts are persisted (never raw prompt bodies).
 * Invariant: fixedChars + handoffChars + runRecordChars + deltaMessagesChars + taskMetaChars === totalChars.
 */
export interface TurnContextBreakdown {
  mode: PromptDeliveryMode;
  /** Fixed instructions: agent system prompt, role preset, rules.md, INDEX.md, protocol rules */
  fixedChars: number;
  /** Handoff payload (inline verbatim body or compact file reference) */
  handoffChars: number;
  /** Run decisions, rejected approaches, verifications, and human constraints */
  runRecordChars: number;
  /** Unread public messages (delta) and user-injected feedback */
  deltaMessagesChars: number;
  /** Task header, step instruction, and git status summary */
  taskMetaChars: number;
  /** Exact character length of the prompt string delivered to the adapter */
  totalChars: number;
  /** Number of duplicate entries suppressed within this turn */
  dedupedItems?: number;
  /** How upstream handoff was delivered for this turn */
  handoffDelivery?: 'none' | 'inline' | 'file_ref';
  /** Session context waterline snapshot & auto-rotation state for this turn */
  sessionWaterline?: SessionContextWaterline;
  /** Metadata when a long gate/error log was programmatically pruned before prompt injection */
  gateLogTrimmed?: {
    originalChars: number;
    trimmedChars: number;
    logFilePath?: string;
  };
}

export interface StepSessionBinding {
  codexTotals?: TokenUsage;
  sessionId: string;
  runId: string;
  stepId: string;
  agentId: AgentId;
  workspacePath: string;
  driver: AdapterDriverType | 'simulator';
  reasoningEffort?: CodexReasoningEffort;
  lastDeliveredRound: number;
  lastDeliveredHandoffFilePath?: string;
  lastRulesHash?: string;
  lastSystemPromptHash?: string;
  lastRolePromptHash?: string;
  lastDecisionsHash?: string;
  lastHumanConstraintCount?: number;
  lastRejectedCount?: number;
  lastDecisionCount?: number;
  lastVerificationCount?: number;
  /** Exact runRecord entries already delivered into this session (handles rolling list cap cleanly) */
  deliveredHumanConstraints?: string[];
  deliveredRejected?: string[];
  deliveredDecisions?: string[];
  deliveredVerifications?: string[];
  roleId?: string;
  contextMode?: ContextMode;
  /** ISO timestamp of the latest completed turn in this session (for idle cache-TTL check) */
  lastActivityAt?: string;
  /** Last usable input count (billing telemetry, not context occupancy) */
  latestInputTokens?: number;
  /** Cumulative prompt characters delivered into this session (independent estimate for the rotation guard) */
  accumulatedPromptChars?: number;
  /** Number of consecutive turns executed in this session */
  sessionTurnCount?: number;
}

export type TurnOutcomeStatus = 'running' | 'completed' | 'failed' | 'unknown' | 'aborted';

export interface TurnExecutionRecord {
  reportedUsage?: TokenUsage;
  id: string;
  runId: string;
  stepId: string;
  stepDefId: string;
  round: number;
  agentId: AgentId;
  role: 'primary' | 'partner' | 'diplomat' | 'counterpart';
  driver: AdapterDriverType | 'simulator';
  requestedModel?: string;
  actualModel?: string;
  cliSessionId?: string;
  resumedSession?: boolean;
  status: TurnOutcomeStatus;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  reconnectCount: number;
  logEventCount: number;
  missingTerminalReceipt?: boolean;
  usage?: TokenUsage;
  /** Persisted character-count breakdown of the actual prompt delivered for this turn */
  contextBreakdown?: TurnContextBreakdown;
  error?: string;
}

export interface RunTelemetrySummary {
  realTurnCount: number;
  simulatedTurnCount: number;
  reconnectCount: number;
  logEventCount: number;
  totalDurationMs?: number;
  usage: UsageSummary;
  metricsScope: 'task';
}

export function normalizeTokenUsage(raw: {
  inputTokens?: unknown;
  cachedInputTokens?: unknown;
  outputTokens?: unknown;
  /** Set true only when upstream reports non-cached input separately from cached input (e.g. Anthropic cache_read_input_tokens) */
  cachedInputSeparate?: boolean;
  cacheCreationInputTokens?: unknown;
  source?: string;
}): TokenUsage | undefined {
  const toNonNegInt = (v: unknown): number | undefined => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return undefined;
    return Math.round(v);
  };
  const rawInput = toNonNegInt(raw.inputTokens);
  const rawOutput = toNonNegInt(raw.outputTokens);
  if (rawInput === undefined && rawOutput === undefined) return undefined;

  const baseInput = rawInput ?? 0;
  const outputTokens = rawOutput ?? 0;
  const rawCached = toNonNegInt(raw.cachedInputTokens);
  const rawCacheCreate = toNonNegInt(raw.cacheCreationInputTokens) ?? 0;

  let inputTokens: number;
  let cachedInputTokens: number | undefined;
  if (raw.cachedInputSeparate) {
    cachedInputTokens = rawCached;
    inputTokens = baseInput + (rawCached ?? 0) + rawCacheCreate;
  } else {
    inputTokens = baseInput;
    cachedInputTokens = rawCached !== undefined ? Math.min(rawCached, inputTokens) : undefined;
  }

  return {
    inputTokens,
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cachedInputSemantics: 'included_in_input',
    ...(raw.source ? { source: raw.source } : {}),
  };
}

export function summarizeTurnsUsage(
  turns: TurnExecutionRecord[],
  scope: 'run' | 'step',
  options?: { simulationMode?: boolean; historical?: boolean },
): UsageSummary {
  if (options?.historical) {
    return {
      scope,
      coverage: 'historical',
      turnsWithUsage: 0,
      totalTurns: 0,
      note: '历史记录未采集任务级调用与用量统计',
    };
  }
  const realTurns = turns.filter((t) => t.driver !== 'simulator');
  if (options?.simulationMode || (turns.length > 0 && realTurns.length === 0)) {
    return {
      scope,
      coverage: 'simulated',
      turnsWithUsage: 0,
      totalTurns: turns.length,
      note: '演练模式未调用真实模型，不产生真实用量',
    };
  }
  if (realTurns.length === 0) {
    return {
      scope,
      coverage: 'unknown',
      turnsWithUsage: 0,
      totalTurns: 0,
      note: '暂无真实模型调用',
    };
  }

  const withUsage = realTurns.filter((t): t is TurnExecutionRecord & { usage: TokenUsage } => Boolean(t.usage));
  if (withUsage.length === 0) {
    return {
      scope,
      coverage: 'unknown',
      turnsWithUsage: 0,
      totalTurns: realTurns.length,
      note: '当前适配器未上报用量数据',
    };
  }

  let inputTokens = 0;
  let outputTokens = 0;
  let cachedSum = 0;
  let hasCached = false;
  for (const turn of withUsage) {
    inputTokens += turn.usage.inputTokens;
    outputTokens += turn.usage.outputTokens;
    if (turn.usage.cachedInputTokens !== undefined) {
      hasCached = true;
      cachedSum += turn.usage.cachedInputTokens;
    }
  }
  const coverage: UsageCoverage = withUsage.length === realTurns.length ? 'complete' : 'partial';
  return {
    scope,
    coverage,
    inputTokens,
    ...(hasCached ? { cachedInputTokens: Math.min(cachedSum, inputTokens) } : {}),
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    turnsWithUsage: withUsage.length,
    totalTurns: realTurns.length,
    note:
      coverage === 'partial'
        ? `部分统计：${withUsage.length}/${realTurns.length} 个真实回合上报了用量，其余回合缺少数据`
        : undefined,
  };
}

export function computeRunTelemetrySummary(run: Pick<RunRecord, 'turns' | 'simulationMode' | 'events' | 'createdAt' | 'updatedAt' | 'status'>): RunTelemetrySummary {
  if (!Array.isArray(run.turns)) {
    return {
      realTurnCount: 0,
      simulatedTurnCount: 0,
      reconnectCount: 0,
      logEventCount: run.events?.length ?? 0,
      usage: summarizeTurnsUsage([], 'run', {
        simulationMode: run.simulationMode,
        historical: !run.simulationMode,
      }),
      metricsScope: 'task',
    };
  }

  const realTurns = run.turns.filter((t) => t.driver !== 'simulator');
  const simulatedTurns = run.turns.filter((t) => t.driver === 'simulator');
  const reconnectCount = run.turns.reduce((acc, t) => acc + (t.reconnectCount || 0), 0);
  const logEventCount = run.turns.reduce((acc, t) => acc + (t.logEventCount || 0), 0);
  const durations = run.turns
    .map((t) => t.durationMs)
    .filter((d): d is number => typeof d === 'number' && Number.isFinite(d) && d >= 0);
  const totalDurationMs = durations.length > 0 ? durations.reduce((a, b) => a + b, 0) : undefined;

  return {
    realTurnCount: realTurns.length,
    simulatedTurnCount: simulatedTurns.length,
    reconnectCount,
    logEventCount,
    totalDurationMs,
    usage: summarizeTurnsUsage(run.turns, 'run', { simulationMode: run.simulationMode }),
    metricsScope: 'task',
  };
}

export type PipelineStepKind = 'handoff' | 'review' | 'negotiate';

export type EvidenceVerdict =
  | 'passed'
  | 'failed'
  | 'timeout'
  | 'not_run'
  | 'claimed'
  | 'rejected'
  | 'approved';

export type EvidenceSource =
  | 'gate_command'
  | 'review_agent'
  | 'model_self_report'
  | 'human_approval'
  | 'output_protocol';

export interface StepAcceptanceRequirement {
  /** Require passing gateCommand in current round before auto-handoff */
  requireGatePass?: boolean;
  /** Require explicit [LGTM] review in current round */
  requireReviewLgtm?: boolean;
  /** Optional human-readable acceptance criteria descriptions */
  criteria?: string[];
}

export interface AcceptanceEvidence {
  id: string;
  stepId: string;
  stepDefId: string;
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
  /** Relative path under .agent-hub/ to the full persisted gate/error log file */
  logFilePath?: string;
  outputExcerpt?: string;
  createdAt: string;
}

export interface PipelineStepDef {
  id: string;
  name: string;
  kind: PipelineStepKind;
  agentId: AgentId;
  /** Partner agent for negotiate / review loop */
  partnerAgentId?: AgentId;
  /** Default role preset ID ("hat") for this step */
  defaultRoleId?: string;
  /** Default role preset ID for partner agent in negotiate steps */
  partnerRoleId?: string;
  defaultModel?: string;
  partnerModel?: string;
  reasoningEffort?: CodexReasoningEffort;
  partnerReasoningEffort?: CodexReasoningEffort;
  /** Step-level instruction template */
  instruction: string;
  /** Max loop iterations for review/negotiate */
  maxRounds?: number;
  /** Optional shell command gate after step succeeds (e.g. npm test) */
  gateCommand?: string;
  /** Optional gate command timeout in ms (defaults to 60000) */
  gateTimeoutMs?: number;
  /** Opt-in for a review step to return a failed required gate to rejectTargetStepId. */
  retryOnGateFailure?: boolean;
  /** Optional structured acceptance requirements for this step */
  acceptance?: StepAcceptanceRequirement;
  /** Optional flag: when true, preflight allows explicitly skipping this step */
  optional?: boolean;
  /** Optional flag: when true (or non-empty fallbackAgentIds), preflight allows substituting another Agent (defaults to false) */
  allowAgentSubstitution?: boolean;
  /** Optional preferred fallback agent IDs when substituting */
  fallbackAgentIds?: AgentId[];
  /** Optional flag: strictly require the specified model even if other models are online */
  strictModel?: boolean;
  /** Target stepId to loop back to on CHANGES_REQUESTED */
  rejectTargetStepId?: string;
  /** Artifact file relative to .agent-hub/public/ to write/highlight */
  outputArtifact?: string;
}

export interface PipelineTemplate {
  id: string;
  name: string;
  description: string;
  builtin: boolean;
  steps: PipelineStepDef[];
}

export type RunMode = 'pipeline' | 'dynamic';

export type RunStatus =
  | 'queued'
  | 'running'
  | 'waiting_human'
  | 'waiting_worker'
  | 'pausing'
  | 'cancelling'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type StepStatus =
  | 'pending'
  | 'running'
  | 'waiting_human'
  | 'completed'
  | 'rejected'
  | 'failed'
  | 'skipped';

export interface StepExecution {
  id: string;
  stepDefId: string;
  name: string;
  kind: PipelineStepKind;
  agentId: AgentId;
  partnerAgentId?: AgentId;
  roleId?: string;
  roleName?: string;
  roleIcon?: string;
  partnerRoleId?: string;
  partnerRoleName?: string;
  requestedModel?: string;
  partnerModel?: string;
  reasoningEffort?: CodexReasoningEffort;
  partnerReasoningEffort?: CodexReasoningEffort;
  /** Resolve the Agent default again on subsequent turns. */
  reasoningEffortUsesAgentDefault?: boolean;
  partnerReasoningEffortUsesAgentDefault?: boolean;
  actualModel?: string;
  partnerActualModel?: string;
  standbyTaskId?: string;
  standbyRound?: number;
  /** Bound CLI session/thread ID for resuming the exact same step */
  cliSessionId?: string;
  /** Verified ownership & delivery watermark for incremental session resume */
  sessionBinding?: StepSessionBinding;
  /** True when the latest turn in this step resumed an existing CLI session */
  resumedSession?: boolean;
  /** True when waiting_human requires retrying this step with a fresh session instead of skipping it */
  awaitingFreshRetry?: boolean;
  /** Latest human feedback injected via resumeRun (kept distinct from upstream handoff) */
  humanFeedback?: string;
  /** Source metadata for the latest handoff attached to this step */
  handoffSourceStepName?: string;
  handoffSourceAgentId?: AgentId;
  handoffSourceRound?: number;
  handoffHeaderLabel?: string;
  /** Public human-readable brief: what the agent intends to do */
  intent?: string;
  /** Public human-readable brief: what the agent actually did */
  didWhat?: string;
  status: StepStatus;
  round: number;
  maxRounds: number;
  startedAt?: string;
  finishedAt?: string;
  /** Accumulated execution duration of this step in ms */
  durationMs?: number;
  /** Number of real/simulated Agent turns executed for this step */
  turnCount?: number;
  /** Underlying transport/CLI reconnect attempts belonging to this step */
  reconnectCount?: number;
  /** Raw log events recorded for this step */
  logEventCount?: number;
  /** Task-level token usage summary for this step */
  usage?: UsageSummary;
  /** True when the latest turn disconnected without a terminal receipt */
  outcomeUnknown?: boolean;
  summary?: string;
  handoffNote?: string;
  /** Relative path under .agent-hub/ to the full verbatim handoff document for this step */
  handoffFilePath?: string;
  /** Relative path under .agent-hub/ to the full verbatim output produced by this step */
  outputHandoffFilePath?: string;
  channelId?: string;
  gateOutput?: string;
  /** Relative path under .agent-hub/ to the latest full gate command log */
  gateLogFilePath?: string;
  /** Original character count of the latest gate output before pruning */
  gateOutputOriginalChars?: number;
  /** Latest session context waterline & auto-rotation state */
  latestContextWaterline?: SessionContextWaterline;
  /** Latest gate execution status for this step */
  latestGateStatus?: 'not_run' | 'passed' | 'failed' | 'timeout';
  /** Latest gate command exit code (null when timed out or killed) */
  latestGateExitCode?: number | null;
  /** Overall acceptance status for required step criteria */
  acceptanceStatus?: 'not_configured' | 'satisfied' | 'unsatisfied';
  /** Concise reason when acceptance is unsatisfied */
  acceptanceReason?: string;
  /** Why plain approval is unavailable while the step waits for human input. */
  approvalBlockedReason?: string;
  /** Original Agent ID if substituted during preflight */
  substitutedFromAgentId?: AgentId;
  /** Explicit skip reason when step.status === 'skipped' */
  skippedReason?: string;
  /** Structured per-round acceptance/gate/review/human evidence trail */
  evidences?: AcceptanceEvidence[];
  error?: string;
}

export interface PreflightStepResolution {
  stepId: string;
  action: 'run' | 'skip' | 'substitute';
  agentId?: AgentId;
  model?: string;
  partnerAgentId?: AgentId;
  partnerModel?: string;
}

export interface RunPreflightSnapshot {
  configFingerprint: string;
  checkedAt: string;
  stepDecisions: Array<{
    stepId: string;
    stepName: string;
    action: 'run' | 'skip' | 'substitute';
    originalAgentId: AgentId;
    effectiveAgentId: AgentId;
    requestedModel?: string;
    gate?: StepGatePlan;
  }>;
}

export interface RunRecord {
  activeDiscussion?: { roomId: string; linkId: string };
  discussionSource?: DiscussionSource;
  consultations?: ExecutorConsultation[];
  id: string;
  workspacePath: string;
  mode: RunMode;
  pipelineId?: string;
  pipelineName: string;
  /** Snapshot of custom step definitions when launched with customSteps (for restart recovery) */
  customSteps?: PipelineStepDef[];
  /** Confirmed preflight preview snapshot saved with the run */
  preflightSnapshot?: RunPreflightSnapshot;
  entryAgentId?: AgentId;
  codexModel?: string;
  codexReasoningEffort?: CodexReasoningEffort;
  stepReasoningEffortOverrides?: Record<string, CodexReasoningEffort>;
  modelFallbackPolicy?: ModelFallbackPolicy;
  resumeFallbackPolicy?: SessionResumeFallbackPolicy;
  /** Context assembly mode: standard (default) or lightweight for simple output tasks */
  contextMode?: ContextMode;
  handoffRecordPath?: string;
  prompt: string;
  simulationMode: boolean;
  autoApprove: boolean;
  status: RunStatus;
  currentStepIndex: number;
  maxHops: number;
  hopsUsed: number;
  humanPrompt?: string;
  /** Individual Agent turn execution records (separated from reconnects and raw log events) */
  turns?: TurnExecutionRecord[];
  /** Task-level execution & usage summary (distinct from account quota) */
  telemetrySummary?: RunTelemetrySummary;
  steps: StepExecution[];
  events: AgentEvent[];
  hasEarlierEvents?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RunEventPage {
  events: AgentEvent[];
  before?: number;
}

export type HandoffAction = 'done' | 'lgtm' | 'changes_requested' | 'need_human' | 'handoff' | 'reply';

export interface HandoffResult {
  outcome: HandoffAction;
  summary: string;
  verbatimContent?: string;
  artifactPath?: string;
  nextAgentId?: string;
  actualModel?: string;
  intent?: string;
  didWhat?: string;
}

export interface HandoffTask {
  id: string;
  runId?: string;
  stepId?: string;
  turnRole?: 'primary' | 'partner' | 'diplomat' | 'counterpart';
  fromAgentId: string;
  toAgentId: string;
  workspacePath: string;
  requestedModel?: string;
  modelFallbackPolicy?: ModelFallbackPolicy;
  summary: string;
  artifactPath?: string;
  status: 'pending' | 'claimed' | 'acked' | 'failed';
  claimedBy?: string;
  claimedModel?: string;
  leaseExpiresAt?: string;
  result?: HandoffResult;
  error?: string;
  attempts: number;
  createdAt: string;
  updatedAt: string;
}

export interface HandoffClaim {
  task: HandoffTask;
  claimToken: string;
}

export interface StandbyWorkerInfo {
  workerId: string;
  agentId: string;
  modelTag?: string;
  workspacePath: string;
  status: 'waiting' | 'busy';
  currentTaskId?: string;
}

export type AntigravityStandbyResult =
  | { status: 'online'; workspacePath: string; modelTag?: string }
  | { status: 'prefilled' | 'manual'; workspacePath: string; modelTag?: string; prompt: string; message: string; canConfirmWorkspace?: boolean };

export function buildStandbyPrompt(options: {
  entryPath: string;
  serverUrl: string;
  agentId: string;
  workspacePath: string;
  tokenFile: string;
  modelTag?: string;
}): string {
  const args = [options.entryPath, '--server', options.serverUrl, '--agent', options.agentId,
    '--workspace', options.workspacePath, '--token-file', options.tokenFile,
    ...(options.modelTag ? ['--model', options.modelTag] : [])];
  return [
    '请先确认此会话在下方工作区，且当前模型符合待命模型标签（留空时使用当前模型）。将下列命令作为一个后台任务运行，然后结束当前回合等待系统回传任务结束事件。',
    `node ${args.map((value) => `"${value.replaceAll('"', '\\"')}"`).join(' ')}`,
    '收到 wake: true 后，使用 task 中的工作区和指令。任务已经领取，保留 task.id 与 claimToken，并用 relay_read_hub 获取规则。后续 MCP 调用都传入 task.workspacePath。',
    '完成后调用 relay_ack_handoff，提供 taskId、claimToken、workspacePath、实际模型，并用 resultSummary 提交给界面展示的精简简报；若需向下一棒完整传递长方案或含方括号的代码/原句，请同时填入 verbatimContent（原样落盘并交棒，不做转义），有产物文件时可传 artifactPath。审查用 lgtm/changes_requested，普通完成用 done，动态交棒用 handoff 并指定 nextAgentId。等待人的决定用 need_human。发布简报时不要包含领取凭据。',
    '需要更长时间时调用 relay_renew_handoff。任务失败或被停止时调用 relay_fail_handoff。每次提交完成或失败后，重新运行待命命令。',
  ].join('\n');
}

export interface PublicMessage {
  seq: number;
  id: string;
  authorId: AgentId | 'human' | 'system';
  authorName: string;
  kind: 'broadcast' | 'report' | 'decision' | 'alert';
  content: string;
  pinned?: boolean;
  runId?: string;
  timestamp: string;
}

export interface DirectMessage {
  id: string;
  channelId: string;
  fromAgentId: AgentId | 'human' | 'system';
  toAgentId: AgentId | 'human' | 'system';
  roleTag?: 'diplomat' | 'counterpart' | 'reviewer' | 'coder' | 'human';
  content: string;
  round?: number;
  redirected?: boolean;
  runId?: string;
  timestamp: string;
}

export interface DirectChannelSummary {
  channelId: string;
  participants: string[];
  messageCount: number;
  lastMessagePreview: string;
  updatedAt: string;
}

export interface HubFileNode {
  name: string;
  relPath: string;
  isDir: boolean;
  size?: number;
  children?: HubFileNode[];
}

export interface HubOverview {
  workspacePath: string;
  initialized: boolean;
  indexContent: string;
  rulesContent: string;
  watermarks: Record<string, number>;
  publicMessages: PublicMessage[];
  directChannels: DirectChannelSummary[];
  files: HubFileNode[];
}

export interface WorkspaceInfo {
  currentPath: string;
  recentPaths: string[];
  isGitRepo: boolean;
  gitBranch?: string;
  hubInitialized: boolean;
}

export interface GitDiffFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
}

export interface GitDiffResponse {
  isGitRepo: boolean;
  branch?: string;
  clean: boolean;
  files: GitDiffFile[];
  rawDiff: string;
  lastSnapshot?: string;
}

export type DoctorCheckStatus = 'ready' | 'desktop_only' | 'missing' | 'error';

export type CliInstallStatus = 'installed' | 'desktop_only' | 'missing' | 'not_applicable' | 'error';
export type ModelDiscoveryStatus = 'discovered' | 'configured_only' | 'failed' | 'not_checked' | 'not_applicable';
export type AccountExecutionStatus = 'verified' | 'unverified' | 'failed';

export interface AgentReadinessDetail {
  cliInstall: {
    status: CliInstallStatus;
    version?: string;
    resolvedPath?: string;
    message: string;
  };
  modelDiscovery: {
    status: ModelDiscoveryStatus;
    source?: AgentModelDiscoveryResponse['source'];
    models: string[];
    defaultModel?: string;
    error?: string;
    message: string;
    checkedAt?: string;
  };
  accountExecution: {
    status: AccountExecutionStatus;
    verifiedModel?: string;
    verifiedAt?: string;
    error?: string;
    message: string;
  };
}

export interface DoctorAgentCheck {
  agentId: AgentId;
  name: string;
  driver: AdapterDriverType;
  command: string;
  status: DoctorCheckStatus;
  resolvedPath?: string;
  desktopAppDetected?: string;
  version?: string;
  installHint: string;
  message: string;
  readiness?: AgentReadinessDetail;
}

export interface DoctorReport {
  timestamp: string;
  nodeVersion: string;
  gitAvailable: boolean;
  gitVersion?: string;
  configFingerprint?: string;
  checks: DoctorAgentCheck[];
}

export interface DiscoveredModel {
  id: string;
  name?: string;
  description?: string;
}

export interface AgentModelDiscoveryResponse {
  agentId: AgentId;
  connected: boolean;
  status: DoctorCheckStatus;
  version?: string;
  resolvedPath?: string;
  source: 'live_api' | 'local_cache' | 'standby_workers' | 'cli_probe' | 'configured';
  defaultModel?: string;
  models: DiscoveredModel[];
  message: string;
  error?: string;
  readiness?: AgentReadinessDetail;
}

export interface AgentExecutionVerifyResponse {
  agentId: AgentId;
  ok: boolean;
  status: AccountExecutionStatus;
  verifiedModel?: string;
  latencyMs: number;
  message: string;
  error?: string;
  readiness: AgentReadinessDetail;
}

export interface StepGatePlan {
  command: string;
  required: boolean;
  timeoutMs: number;
  retry?: {
    targetStepId: string;
    targetStepName: string;
    maxRounds: number;
    enabled: boolean;
  };
}

export interface PreflightStepCheck {
  stepId: string;
  stepName: string;
  kind: PipelineStepKind;
  optional: boolean;
  allowAgentSubstitution: boolean;
  originalAgentId: AgentId;
  effectiveAgentId: AgentId;
  effectiveAgentName: string;
  requestedModel?: string;
  reasoningEffort?: CodexReasoningEffort;
  strictModel: boolean;
  partnerAgentId?: AgentId;
  partnerModel?: string;
  partnerReasoningEffort?: CodexReasoningEffort;
  gate?: StepGatePlan;
  gateConfigurationErrors?: string[];
  status: 'ready' | 'warning' | 'blocked' | 'skipped';
  blockingReasons: string[];
  warnings: string[];
  readiness?: AgentReadinessDetail;
  suggestedSubstituteAgentIds: AgentId[];
}

export interface RunPreflightResponse {
  canLaunch: boolean;
  mode: RunMode;
  simulationMode: boolean;
  configFingerprint: string;
  checkedAt: string;
  steps: PreflightStepCheck[];
  blockingReasons: string[];
  warnings: string[];
  dynamicNote?: string;
}

export interface CreateRunRequest {
  discussionSource?: DiscussionSource;
  mode: RunMode;
  pipelineId?: string;
  /** Custom step definitions submitted directly from the visual pipeline editor */
  customSteps?: PipelineStepDef[];
  /** Confirmed per-step preflight actions (skip optional / substitute agent) */
  preflightResolutions?: PreflightStepResolution[];
  /** Preflight fingerprint; rejected with 409 if agent config or the gate plan changed. */
  preflightFingerprint?: string;
  /** When true, strictly enforce CLI availability during launch in real mode */
  enforcePreflight?: boolean;
  entryAgentId?: AgentId;
  /** Model override for Codex CLI turns in this run. */
  codexModel?: string;
  codexReasoningEffort?: CodexReasoningEffort;
  stepReasoningEffortOverrides?: Record<string, CodexReasoningEffort>;
  stepModelOverrides?: Record<string, string>;
  partnerModelOverrides?: Record<string, string>;
  entryModel?: string;
  modelFallbackPolicy?: ModelFallbackPolicy;
  resumeFallbackPolicy?: SessionResumeFallbackPolicy;
  /** Explicit lightweight context option for simple output tasks (defaults to 'standard') */
  contextMode?: ContextMode;
  /** Role preset ("hat") for the entry agent in dynamic mode */
  entryRoleId?: string;
  /** Per-step role preset overrides: stepDefId -> roleId */
  stepRoleOverrides?: Record<string, string>;
  /** Per-step agent overrides: stepDefId -> agentId */
  stepAgentOverrides?: Record<string, AgentId>;
  prompt: string;
  workspacePath?: string;
  simulationMode?: boolean;
  autoApprove?: boolean;
  maxHops?: number;
}

export interface ResumeRunRequest {
  action: 'approve' | 'reject' | 'inject';
  feedback?: string;
  nextAgentId?: AgentId;
}

export type DiscussionPermissionLevel = 'full' | 'readonly';

export type DiscussionStatus =
  | 'idle'
  | 'running'
  | 'stopping'
  | 'stopped'
  | 'consensus'
  | 'waiting_human'
  | 'failed';

export interface DiscussionParticipant {
  codexTotals?: TokenUsage;
  agentId: AgentId;
  /** 角色开关关闭时保留该值 */
  roleId?: string;
  /** 留空时使用 Agent 的默认模型 */
  model?: string;
  reasoningEffort?: CodexReasoningEffort;
  /** 后端维护的圆桌专用 CLI 会话 */
  cliSessionId?: string;
  /** 该会话已收到的最后一条消息序号 */
  lastDeliveredSeq?: number;
  /** 角色、模型或提示词变化后开启新会话 */
  configFingerprint?: string;
}

export interface DiscussionMessage {
  pinned?: boolean;
  independent?: boolean;
  id: string;
  seq: number;
  roomId: string;
  authorType: 'human' | 'agent' | 'system';
  agentId?: AgentId;
  authorName: string;
  roleId?: string;
  roleName?: string;
  roleIcon?: string;
  model?: string;
  reasoningEffort?: CodexReasoningEffort;
  content: string;
  timestamp: string;
  usage?: TokenUsage;
  durationMs?: number;
  mentions?: AgentId[];
  signal?: 'consensus' | 'need_human' | 'stopped';
}

export interface DiscussionRoomSummary {
  revision?: number;
  links?: RunDiscussionLink[];
  id: string;
  title: string;
  workspacePath: string;
  status: DiscussionStatus;
  permissionLevel: DiscussionPermissionLevel;
  participants: DiscussionParticipant[];
  rolesEnabled: boolean;
  maxTurns: number;
  currentTurns: number;
  activeAgentId?: AgentId;
  stopReason?: string;
  messageCount: number;
  lastMessagePreview?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DiscussionRoom extends DiscussionRoomSummary {
  messages: DiscussionMessage[];
}

export interface CreateDiscussionRequest {
  title?: string;
  participants?: Array<{ agentId: AgentId; roleId?: string; model?: string; reasoningEffort?: CodexReasoningEffort }>;
  rolesEnabled?: boolean;
  maxTurns?: number;
  permissionLevel?: DiscussionPermissionLevel;
}

export interface UpdateDiscussionConfigRequest {
  title?: string;
  participants?: Array<{ agentId: AgentId; roleId?: string; model?: string; reasoningEffort?: CodexReasoningEffort }>;
  rolesEnabled?: boolean;
  maxTurns?: number;
  permissionLevel?: DiscussionPermissionLevel;
}

export interface SendDiscussionMessageRequest {
  independent?: boolean;
  content: string;
  mentionAgentIds?: AgentId[];
  participants?: Array<{ agentId: AgentId; roleId?: string; model?: string; reasoningEffort?: CodexReasoningEffort }>;
  rolesEnabled?: boolean;
  maxTurns?: number;
  permissionLevel?: DiscussionPermissionLevel;
}

export interface DistillDiscussionRequest {
  target: 'plan' | 'rules' | 'custom';
  customPath?: string;
  synthesizerAgentId?: AgentId;
  model?: string;
  extraInstruction?: string;
}

export interface DistillDiscussionResponse {
  target: 'plan' | 'rules' | 'custom';
  targetPath: string;
  draftContent: string;
  existingContent: string;
  synthesizerAgentId: AgentId;
}

export interface SaveWorkspaceDocRequest {
  target: 'plan' | 'rules' | 'custom';
  customPath?: string;
  content: string;
}

export interface SaveWorkspaceDocResponse {
  ok: true;
  target: 'plan' | 'rules' | 'custom';
  targetPath: string;
}

export type WsMessageType =
  | 'run:updated'
  | 'agent:event'
  | 'hub:public_message'
  | 'hub:direct_message'
  | 'hub:index_updated'
  | 'discussion:updated'
  | 'discussion:message'
  | 'discussion:stream'
  | 'standby:updated'
  | 'notification';

export interface WsEnvelope<T = unknown> {
  type: WsMessageType;
  payload: T;
  timestamp: string;
}

export interface RelayNotification {
  id: string;
  level: 'info' | 'warning' | 'success' | 'error';
  title: string;
  message: string;
  runId?: string;
  timestamp: string;
}

export interface DiscussionSource {
  roomId: string;
  messageIds: string[];
  title: string;
  revision: number;
}
export interface DiscussionTaskDraft {
  prompt: string;
  source: DiscussionSource;
  steps?: PipelineStepDef[];
  warning?: string;
}
export interface RunDiscussionLink {
  id: string;
  runId: string;
  stepId: string;
  round: number;
  pausedAt: string;
  status: 'open' | 'resolved' | 'dismissed';
  executors: { stepId: string; name: string; agentId: AgentId }[];
}
export interface ExecutorConsultation {
  stepId: string;
  roomId: string;
  at: string;
  usage?: TokenUsage;
  reportedUsage?: TokenUsage;
}
