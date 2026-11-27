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

export interface AgentConfig {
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
  /** Optional API endpoint for openai-compat driver */
  apiBaseUrl?: string;
  /** Optional API key environment variable name */
  apiKeyEnv?: string;
  /** Optional model identifier */
  model?: string;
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
  | 'status';

export interface AgentEvent {
  id: string;
  runId: string;
  stepId: string;
  agentId: AgentId;
  type: AgentEventType;
  content: string;
  timestamp: string;
  meta?: Record<string, unknown>;
}

export type PipelineStepKind = 'handoff' | 'review' | 'negotiate';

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
  /** Step-level instruction template */
  instruction: string;
  /** Max loop iterations for review/negotiate */
  maxRounds?: number;
  /** Optional shell command gate after step succeeds (e.g. npm test) */
  gateCommand?: string;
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
  actualModel?: string;
  partnerActualModel?: string;
  standbyTaskId?: string;
  standbyRound?: number;
  /** Bound CLI session/thread ID for resuming the exact same step */
  cliSessionId?: string;
  /** True when the latest turn in this step resumed an existing CLI session */
  resumedSession?: boolean;
  /** True when waiting_human requires retrying this step with a fresh session instead of skipping it */
  awaitingFreshRetry?: boolean;
  /** Public human-readable brief: what the agent intends to do */
  intent?: string;
  /** Public human-readable brief: what the agent actually did */
  didWhat?: string;
  status: StepStatus;
  round: number;
  maxRounds: number;
  startedAt?: string;
  finishedAt?: string;
  summary?: string;
  handoffNote?: string;
  /** Relative path under .agent-hub/ to the full verbatim handoff document for this step */
  handoffFilePath?: string;
  channelId?: string;
  gateOutput?: string;
  error?: string;
}

export interface RunRecord {
  id: string;
  workspacePath: string;
  mode: RunMode;
  pipelineId?: string;
  pipelineName: string;
  /** Snapshot of custom step definitions when launched with customSteps (for restart recovery) */
  customSteps?: PipelineStepDef[];
  entryAgentId?: AgentId;
  codexModel?: string;
  modelFallbackPolicy?: ModelFallbackPolicy;
  resumeFallbackPolicy?: SessionResumeFallbackPolicy;
  handoffRecordPath?: string;
  prompt: string;
  simulationMode: boolean;
  autoApprove: boolean;
  status: RunStatus;
  currentStepIndex: number;
  maxHops: number;
  hopsUsed: number;
  humanPrompt?: string;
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
}

export interface DoctorReport {
  timestamp: string;
  nodeVersion: string;
  gitAvailable: boolean;
  gitVersion?: string;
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
}

export interface CreateRunRequest {
  mode: RunMode;
  pipelineId?: string;
  /** Custom step definitions submitted directly from the visual pipeline editor */
  customSteps?: PipelineStepDef[];
  entryAgentId?: AgentId;
  /** Model override for Codex CLI turns in this run. */
  codexModel?: string;
  stepModelOverrides?: Record<string, string>;
  partnerModelOverrides?: Record<string, string>;
  entryModel?: string;
  modelFallbackPolicy?: ModelFallbackPolicy;
  resumeFallbackPolicy?: SessionResumeFallbackPolicy;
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

export type WsMessageType =
  | 'run:updated'
  | 'agent:event'
  | 'hub:public_message'
  | 'hub:direct_message'
  | 'hub:index_updated'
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
