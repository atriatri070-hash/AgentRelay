import type {
  AgentConfig,
  AgentExecutionVerifyResponse,
  AgentId,
  AgentModelDiscoveryResponse,
  AntigravityStandbyResult,
  CreateDiscussionRequest,
  CreateRunRequest,
  DirectMessage,
  DiscussionMessage,
  DiscussionRoom,
  DiscussionRoomSummary,
  DiscussionTaskDraft,
  DistillDiscussionRequest,
  DistillDiscussionResponse,
  DoctorReport,
  GitDiffResponse,
  HubOverview,
  PipelineTemplate,
  PublicMessage,
  ResumeRunRequest,
  RolePreset,
  RunPreflightResponse,
  RunRecord,
  RunEventPage,
  SaveWorkspaceDocRequest,
  SaveWorkspaceDocResponse,
  SendDiscussionMessageRequest,
  StandbyWorkerInfo,
  UpdateDiscussionConfigRequest,
  WorkspaceInfo,
} from '@agent-relay/shared';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

let sessionReady = false;
let sessionRequest: Promise<void> | undefined;

export function ensureConsoleSession(force = false): Promise<void> {
  if (sessionRequest) return sessionRequest;
  if (sessionReady && !force) return Promise.resolve();
  sessionReady = false;
  sessionRequest = fetch('/api/session', {
    method: 'POST',
    headers: { 'X-AgentRelay-Session': '1' },
  }).then((res) => {
    if (!res.ok) throw new ApiError(res.status, '无法建立本地控制台会话');
    sessionReady = true;
  }).finally(() => {
    sessionRequest = undefined;
  });
  return sessionRequest;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const options = {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  };
  await ensureConsoleSession();
  let res = await fetch(url, options);
  if (res.status === 401) {
    await ensureConsoleSession(true);
    res = await fetch(url, options);
  }

  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string; message?: string };
      message = data.error || data.message || message;
    } catch {
      const text = await res.text().catch(() => '');
      if (text) message = text;
    }
    throw new ApiError(res.status, message);
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return (await res.json()) as T;
  }
  return (await res.text()) as unknown as T;
}

export interface DoctorTestResult {
  ok: boolean;
  status?: string;
  message: string;
  latencyMs?: number;
  version?: string;
}

export interface McpToolInfo {
  name: string;
  description: string;
}

export interface McpClientPreset {
  agentId: string;
  name: string;
  configPathHint: string;
  mcpConfigJson: string;
  promptSnippet: string;
}

export interface McpBridgeConfig {
  mcpEntryPath: string;
  serverUrl: string;
  standbyEntryPath: string;
  mcpTokenFile: string;
  tools: McpToolInfo[];
  clients: McpClientPreset[];
  roles?: RolePreset[];
}

export interface CreateRolePayload {
  id?: string;
  name: string;
  icon: string;
  summary: string;
  prompt: string;
  tags: string[];
}

export interface CreateAgentPayload {
  id?: string;
  name: string;
  role: string;
  description: string;
  driver: 'custom-cli' | 'openai-compat';
  color: string;
  badge: string;
  command: string;
  argsTemplate: string[];
  apiBaseUrl?: string;
  apiKeyEnv?: string;
  model?: string;
  cooldownMs: number;
  timeoutMs: number;
  systemPrompt: string;
  capabilityNote?: string;
  mode: 'real' | 'simulate';
  enabled?: boolean;
}

export const apiClient = {
  health: () => request<{ ok: boolean; status?: string }>('/api/health'),
  shutdownServer: () =>
    request<{ ok: boolean; shuttingDown: boolean; hadActiveRuns: boolean }>('/api/shutdown', {
      method: 'POST',
    }),

  getWorkspace: () => request<WorkspaceInfo>('/api/workspace'),
  switchWorkspace: (path: string) =>
    request<WorkspaceInfo>('/api/workspace', {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),

  getAgents: () => request<AgentConfig[]>('/api/agents'),
  updateAgent: (id: string, patch: Partial<AgentConfig>) =>
    request<AgentConfig>(`/api/agents/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  createAgent: (payload: CreateAgentPayload) =>
    request<AgentConfig>('/api/agents', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteAgent: (id: string) =>
    request<{ ok?: boolean }>(`/api/agents/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  prepareAntigravityStandby: (workspacePath: string, modelTag?: string, confirmWorkspace = false) =>
    request<AntigravityStandbyResult>('/api/agents/antigravity/desktop-standby', {
      method: 'POST',
      body: JSON.stringify({ workspacePath, modelTag, confirmWorkspace }),
    }),
  discoverAgentModels: (
    id: string,
    overrides?: Partial<Pick<AgentConfig, 'command' | 'driver' | 'apiBaseUrl' | 'apiKeyEnv' | 'model'>>,
  ) =>
    request<AgentModelDiscoveryResponse>(`/api/agents/${encodeURIComponent(id)}/discover-models`, {
      method: 'POST',
      body: JSON.stringify(overrides ?? {}),
    }),

  getRoles: () => request<RolePreset[]>('/api/roles'),
  createRole: (payload: CreateRolePayload) =>
    request<RolePreset>('/api/roles', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateRole: (id: string, patch: Partial<RolePreset>) =>
    request<RolePreset>(`/api/roles/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  deleteRole: (id: string) =>
    request<{ ok?: boolean; id?: string }>(`/api/roles/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getDoctor: () => request<DoctorReport>('/api/doctor'),
  testDoctorAgent: (id: string) =>
    request<DoctorTestResult>(`/api/doctor/test/${encodeURIComponent(id)}`, {
      method: 'POST',
    }),
  verifyDoctorAgentExecution: (id: string, model?: string) =>
    request<AgentExecutionVerifyResponse>(`/api/doctor/verify-execution/${encodeURIComponent(id)}`, {
      method: 'POST',
      body: JSON.stringify(model ? { model } : {}),
    }),
  preflightRun: (payload: CreateRunRequest) =>
    request<RunPreflightResponse>('/api/runs/preflight', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getMcpConfig: () => request<McpBridgeConfig>('/api/mcp/config'),
  getStandbyWorkers: () => request<StandbyWorkerInfo[]>('/api/standby/status'),

  getHubOverview: () => request<HubOverview>('/api/hub/overview'),
  getHubFile: async (relPath: string): Promise<{ relPath: string; content: string }> => {
    const res = await request<{ relPath?: string; path?: string; content: string } | string>(
      `/api/hub/file?path=${encodeURIComponent(relPath)}`,
    );
    if (typeof res === 'string') {
      return { relPath, content: res };
    }
    return {
      relPath: res.relPath || res.path || relPath,
      content: res.content ?? '',
    };
  },
  updateHubRules: (content: string) =>
    request<{ ok?: boolean; rulesContent?: string }>('/api/hub/rules', {
      method: 'PUT',
      body: JSON.stringify({ content }),
    }),
  getHubPlan: () => request<{ targetPath: string; content: string }>('/api/hub/plan'),
  saveHubPlan: (content: string) =>
    request<SaveWorkspaceDocResponse>('/api/hub/plan', {
      method: 'PUT',
      body: JSON.stringify({ content }),
    }),
  saveWorkspaceDoc: (payload: SaveWorkspaceDocRequest) =>
    request<SaveWorkspaceDocResponse>('/api/hub/workspace-doc', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  getDiscussions: () => request<DiscussionRoomSummary[]>('/api/discussions'),
  createDiscussion: (payload?: CreateDiscussionRequest) =>
    request<DiscussionRoom>('/api/discussions', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),
  getDiscussion: (id: string) =>
    request<DiscussionRoom>(`/api/discussions/${encodeURIComponent(id)}`),
  updateDiscussion: (id: string, payload: UpdateDiscussionConfigRequest) =>
    request<DiscussionRoom>(`/api/discussions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteDiscussion: (id: string) =>
    request<{ ok: boolean }>(`/api/discussions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  sendDiscussionMessage: (id: string, payload: SendDiscussionMessageRequest) =>
    request<{ room: DiscussionRoom; userMessage: DiscussionMessage }>(
      `/api/discussions/${encodeURIComponent(id)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  stopDiscussion: (id: string) =>
    request<DiscussionRoom>(`/api/discussions/${encodeURIComponent(id)}/stop`, {
      method: 'POST',
    }),
  distillDiscussion: (id: string, payload: DistillDiscussionRequest) =>
    request<DistillDiscussionResponse>(`/api/discussions/${encodeURIComponent(id)}/distill`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  pinDiscussionMessage: (id: string, payload: { messageId: string; pinned: boolean }) =>
    request<DiscussionRoom>(`/api/discussions/${encodeURIComponent(id)}/pin`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  createTaskFromDiscussion: (
    id: string,
    payload: {
      mode: 'direct' | 'summarize' | 'plan';
      messageIds?: string[];
      synthesizerAgentId?: string;
    },
  ) =>
    request<DiscussionTaskDraft>(`/api/discussions/${encodeURIComponent(id)}/task`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  returnDiscussionToRun: (
    id: string,
    payload: { linkId: string; feedback: string; nextAgentId?: AgentId },
  ) =>
    request<RunRecord>(`/api/discussions/${encodeURIComponent(id)}/return`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  askDiscussionExecutor: (
    id: string,
    payload: { linkId: string; stepId: string; question: string },
  ) =>
    request<DiscussionRoom>(`/api/discussions/${encodeURIComponent(id)}/ask`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  broadcastPublicMessage: (content: string, pin?: boolean) =>
    request<PublicMessage>('/api/hub/broadcast', {
      method: 'POST',
      body: JSON.stringify({ content, pin }),
    }),
  clearPublicMessages: (options?: { keepPinned?: boolean; onlyCompletedRuns?: boolean }) =>
    request<{ ok: boolean; removedCount: number; remainingCount: number; overview: HubOverview }>('/api/hub/public', {
      method: 'DELETE',
      body: JSON.stringify(options ?? {}),
    }),
  deletePublicMessage: (id: string) =>
    request<{ ok: boolean; id: string; overview: HubOverview }>(`/api/hub/public/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  getDirectChannel: async (channelId: string): Promise<DirectMessage[]> => {
    const res = await request<DirectMessage[] | { messages?: DirectMessage[] }>(
      `/api/hub/direct/${encodeURIComponent(channelId)}`,
    );
    if (Array.isArray(res)) return res;
    return res.messages ?? [];
  },

  getGitDiff: () => request<GitDiffResponse>('/api/git/diff'),
  createGitSnapshot: () =>
    request<{ ok?: boolean; message?: string; snapshot?: string; lastSnapshot?: string }>(
      '/api/git/snapshot',
      { method: 'POST' },
    ),

  getPipelines: () => request<PipelineTemplate[]>('/api/pipelines'),
  createPipeline: (template: Omit<PipelineTemplate, 'builtin'>) =>
    request<PipelineTemplate>('/api/pipelines', {
      method: 'POST',
      body: JSON.stringify(template),
    }),
  deletePipeline: (id: string) =>
    request<{ ok?: boolean; id?: string }>(`/api/pipelines/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getRuns: () => request<RunRecord[]>('/api/runs'),
  getRun: (runId: string) => request<RunRecord>(`/api/runs/${encodeURIComponent(runId)}`),
  getRunEvents: (runId: string, before?: number) => request<RunEventPage>(
    `/api/runs/${encodeURIComponent(runId)}/events?limit=${before === undefined ? 160 : 100}${before === undefined ? '' : `&before=${before}`}`,
  ),
  createRun: (payload: CreateRunRequest) =>
    request<RunRecord>('/api/runs', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  resumeRun: (runId: string, payload: ResumeRunRequest) =>
    request<RunRecord>(`/api/runs/${encodeURIComponent(runId)}/resume`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  pauseRun: (runId: string) =>
    request<RunRecord>(`/api/runs/${encodeURIComponent(runId)}/pause`, {
      method: 'POST',
    }),
  cancelRun: (runId: string) =>
    request<RunRecord>(`/api/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
    }),
  discussRun: (runId: string, payload?: { roomId?: string; question?: string }) =>
    request<DiscussionRoom>(`/api/runs/${encodeURIComponent(runId)}/discuss`, {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),
};
