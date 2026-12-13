import React, { useEffect, useState } from 'react';
import {
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Edit3,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  DEFAULT_AGENT_SYSTEM_PROMPT,
  type AgentConfig,
  type AgentExecutionMode,
  type AgentModelDiscoveryResponse,
  type AgentPermissionLevel,
  type CodexReasoningEffort,
  type RolePreset,
  type StandbyWorkerInfo,
} from '@agent-relay/shared';
import { apiClient, type CreateAgentPayload, type CreateRolePayload } from '../api/client';
import { AntigravityStandbyControls } from './AntigravityStandbyControls';
import { AgentAvatar } from './ui/AgentAvatar';
import { CustomSelect } from './ui/Select';
import { ModelCombobox } from './ui/Combobox';
import { ROLE_ICON_OPTIONS, RoleIcon, normalizeRoleIconKey } from './ui/RoleIcon';

interface AgentManagerProps {
  agents: AgentConfig[];
  roles: RolePreset[];
  workspacePath?: string;
  standbyWorkers: StandbyWorkerInfo[];
  onUpdateAgent: (id: string, patch: Partial<AgentConfig>) => Promise<AgentConfig>;
  onCreateAgent: (payload: CreateAgentPayload) => Promise<AgentConfig>;
  onDeleteAgent: (id: string) => Promise<void>;
  onCreateRole: (payload: CreateRolePayload) => Promise<RolePreset>;
  onUpdateRole: (id: string, patch: Partial<RolePreset>) => Promise<RolePreset>;
  onDeleteRole: (id: string) => Promise<void>;
}

type ManagerTab = 'agents' | 'roles';

export const AgentManager: React.FC<AgentManagerProps> = ({
  agents,
  roles,
  workspacePath,
  standbyWorkers,
  onUpdateAgent,
  onCreateAgent,
  onDeleteAgent,
  onCreateRole,
  onUpdateRole,
  onDeleteRole,
}) => {
  const [activeTab, setActiveTab] = useState<ManagerTab>('agents');
  const [agentModalOpen, setAgentModalOpen] = useState(false);
  const [roleModalOpen, setRoleModalOpen] = useState(false);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)]">
      <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-6 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-4">
            <h2 className="text-base font-semibold tracking-tight text-[var(--text-primary)]">
              成员与角色
            </h2>

            {/* 双 Tab 切换 */}
            <div className="inline-flex rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-0.5">
              <button
                type="button"
                onClick={() => setActiveTab('agents')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition ${
                  activeTab === 'agents'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-card)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Bot className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                AI 成员
                <span className="font-mono text-[11px] text-[var(--text-muted)]">{agents.length}</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('roles')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition ${
                  activeTab === 'roles'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[var(--shadow-card)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                角色帽子
                <span className="font-mono text-[11px] text-[var(--text-muted)]">{roles.length}</span>
              </button>
            </div>
          </div>

          {activeTab === 'agents' ? (
            <button
              type="button"
              onClick={() => setAgentModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-[var(--accent-primary-hover)]"
            >
              <Plus className="h-3.5 w-3.5" />
              新增成员
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setRoleModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-[var(--accent-primary-hover)]"
            >
              <Plus className="h-3.5 w-3.5" />
              新增帽子
            </button>
          )}
        </div>
      </div>

      {activeTab === 'agents' ? (
        <div className="flex-1 overflow-y-auto px-6 py-5">
          <div className="mx-auto max-w-4xl space-y-3.5">
            {agents.map((agent) => (
              <AgentEditorCard
                key={agent.id}
                agent={agent}
                roles={roles}
                workspacePath={workspacePath}
                standbyWorkers={standbyWorkers}
                onSave={onUpdateAgent}
                onDelete={onDeleteAgent}
              />
            ))}
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto px-6 py-5">
          <div className="mx-auto max-w-5xl">
            {roles.length === 0 ? (
              <div className="rounded-[var(--radius-md)] border border-dashed border-[var(--border-default)] py-12 text-center text-xs text-[var(--text-muted)]">
                暂无角色帽子，点击右上角「新增帽子」创建。
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 @3xl:grid-cols-2">
                {roles.map((role) => (
                  <RolePresetCard
                    key={role.id}
                    role={role}
                    onSave={onUpdateRole}
                    onDelete={onDeleteRole}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <CreateAgentModal
        open={agentModalOpen}
        onClose={() => setAgentModalOpen(false)}
        onCreate={onCreateAgent}
      />

      <CreateRoleModal
        open={roleModalOpen}
        onClose={() => setRoleModalOpen(false)}
        onCreate={onCreateRole}
      />
    </div>
  );
};

const PERMISSION_OPTIONS: Array<{
  value: AgentPermissionLevel;
  label: string;
  hint: string;
}> = [
  { value: 'full', label: '最高权限', hint: '免审批跳过沙箱，自由读写文件、执行命令与联网（推荐自动化接力）' },
  { value: 'workspace', label: '工作区可写', hint: '自动放行工作区内文件编辑与常见命令' },
  { value: 'readonly', label: '安全只读', hint: '仅允许读取与分析规划，不直接改写文件' },
  { value: 'default', label: '跟随 CLI 默认', hint: '不额外注入权限参数，完全按本机 CLI 配置执行' },
];

const PERMISSION_LABEL: Record<AgentPermissionLevel, string> = {
  full: '最高权限',
  workspace: '工作区可写',
  readonly: '安全只读',
  default: '跟随默认',
};

const AgentEditorCard: React.FC<{
  agent: AgentConfig;
  roles: RolePreset[];
  workspacePath?: string;
  standbyWorkers: StandbyWorkerInfo[];
  onSave: (id: string, patch: Partial<AgentConfig>) => Promise<AgentConfig>;
  onDelete: (id: string) => Promise<void>;
}> = ({ agent, roles, workspacePath, standbyWorkers, onSave, onDelete }) => {
  const [command, setCommand] = useState(agent.command);
  const [argsText, setArgsText] = useState(agent.argsTemplate.join(' '));
  const [permissionLevel, setPermissionLevel] = useState<AgentPermissionLevel>(
    agent.permissionLevel ?? 'full',
  );
  const [mode, setMode] = useState<AgentExecutionMode>(agent.mode);
  const [defaultRoleId, setDefaultRoleId] = useState(agent.defaultRoleId ?? '');
  const [cooldownMs, setCooldownMs] = useState(agent.cooldownMs);
  const [timeoutMs, setTimeoutMs] = useState(agent.timeoutMs);
  const [enabled, setEnabled] = useState(agent.enabled);
  const [systemPrompt, setSystemPrompt] = useState(agent.systemPrompt);
  const [capabilityNote, setCapabilityNote] = useState(agent.capabilityNote ?? '');
  const [apiBaseUrl, setApiBaseUrl] = useState(agent.apiBaseUrl ?? '');
  const [apiKeyEnv, setApiKeyEnv] = useState(agent.apiKeyEnv ?? '');
  const [model, setModel] = useState(agent.model ?? '');
  const [reasoningEffort, setReasoningEffort] = useState<CodexReasoningEffort | ''>(
    agent.reasoningEffort ?? '',
  );
  const [availableModels, setAvailableModels] = useState(agent.availableModels?.join(', ') ?? '');
  const [standby, setStandby] = useState(agent.driver === 'standby-bridge');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [discovery, setDiscovery] = useState<AgentModelDiscoveryResponse | null>(null);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const [modelFilter, setModelFilter] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [copiedCommand, setCopiedCommand] = useState(false);

  useEffect(() => {
    setCommand(agent.command);
    setArgsText(agent.argsTemplate.join(' '));
    setPermissionLevel(agent.permissionLevel ?? 'full');
    setMode(agent.mode);
    setDefaultRoleId(agent.defaultRoleId ?? '');
    setCooldownMs(agent.cooldownMs);
    setTimeoutMs(agent.timeoutMs);
    setEnabled(agent.enabled);
    setSystemPrompt(agent.systemPrompt);
    setCapabilityNote(agent.capabilityNote ?? '');
    setApiBaseUrl(agent.apiBaseUrl ?? '');
    setApiKeyEnv(agent.apiKeyEnv ?? '');
    setModel(agent.model ?? '');
    setReasoningEffort(agent.reasoningEffort ?? '');
    setAvailableModels(agent.availableModels?.join(', ') ?? '');
    setStandby(agent.driver === 'standby-bridge');
  }, [agent]);

  const supportsCliPermissions =
    !standby &&
    (agent.driver === 'antigravity-cli' ||
      agent.driver === 'claude-cli' ||
      agent.driver === 'codex-cli');

  const saveConfiguration = async (activateDesktop = false) => {
    await onSave(agent.id, {
      driver: activateDesktop || standby ? 'standby-bridge' : agent.id === 'antigravity' && agent.driver === 'standby-bridge' ? 'antigravity-cli' : agent.driver,
      command: command.trim(),
      argsTemplate: argsText.trim().split(/\s+/).filter(Boolean),
      permissionLevel,
      mode: activateDesktop ? 'real' : mode,
      defaultRoleId: defaultRoleId.trim(),
      cooldownMs: Number(cooldownMs) || 0,
      timeoutMs: Number(timeoutMs) || 60000,
      enabled: activateDesktop || enabled,
      systemPrompt,
      capabilityNote: capabilityNote.trim(),
      model: model.trim(),
      ...(agent.driver === 'codex-cli'
        ? { reasoningEffort: reasoningEffort as unknown as CodexReasoningEffort }
        : {}),
      availableModels: availableModels.split(/[,，\r\n]+/).map((item) => item.trim()).filter(Boolean),
      ...(agent.driver === 'openai-compat'
        ? {
            apiBaseUrl: apiBaseUrl.trim(),
            apiKeyEnv: apiKeyEnv.trim(),
          }
        : {}),
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    try {
      await saveConfiguration();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await onDelete(agent.id);
    } finally {
      setDeleting(false);
    }
  };

  const handleDiscoverModels = async () => {
    setDiscovering(true);
    setDiscovery(null);
    setDiscoveryError(null);
    setModelFilter('');
    try {
      const effectiveDriver = standby
        ? 'standby-bridge'
        : agent.id === 'antigravity' && agent.driver === 'standby-bridge'
          ? 'antigravity-cli'
          : agent.driver;
      const res = await apiClient.discoverAgentModels(agent.id, {
        driver: effectiveDriver,
        command: command.trim(),
        apiBaseUrl: apiBaseUrl.trim() || undefined,
        apiKeyEnv: apiKeyEnv.trim() || undefined,
        model: model.trim() || undefined,
      });
      setDiscovery(res);
      if (res.error || res.readiness?.modelDiscovery.status === 'failed') return;
      if (res.models.length > 0 && !availableModels.trim()) {
        setAvailableModels(res.models.map((m) => m.id).join(', '));
      }
      if (res.defaultModel && !model.trim()) {
        setModel(res.defaultModel);
      }
    } catch (err) {
      setDiscoveryError(err instanceof Error ? err.message : '拉取模型列表失败');
    } finally {
      setDiscovering(false);
    }
  };

  const discoveryFailed = Boolean(discovery?.error || discovery?.readiness?.modelDiscovery.status === 'failed');
  const discoveredModels = discoveryFailed ? [] : discovery?.models ?? [];
  const parsedModelChoices = Array.from(
    new Set([
      ...discoveredModels.map((m) => m.id),
      ...availableModels
        .split(/[,，\r\n]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    ]),
  );

  const matchedDefaultRole = defaultRoleId
    ? roles.find((r) => r.id === defaultRoleId)
    : undefined;
  const driverLabel = standby
    ? '桌面待命'
    : agent.driver === 'openai-compat'
      ? 'API'
      : mode === 'simulate'
        ? '演练模拟'
        : 'CLI';

  return (
    <form
      onSubmit={handleSave}
      className={`rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-card)] transition ${
        enabled ? '' : 'opacity-70'
      }`}
    >
      {/* 头部信息：仅展示核心身份与动态状态，不展示写死的角色备注 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <AgentAvatar agentId={agent.id} agents={[agent]} size="lg" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">
                {agent.name}
              </span>
              <span className="rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
                {driverLabel}
              </span>
              {agent.driver === 'codex-cli' && reasoningEffort && (
                <span className="rounded-full bg-[var(--accent-primary-soft)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--accent-primary)]">
                  思考: {reasoningEffort}
                </span>
              )}
              {matchedDefaultRole && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-primary-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-primary)]">
                  <RoleIcon
                    icon={matchedDefaultRole.icon}
                    roleId={matchedDefaultRole.id}
                    className="h-3 w-3 shrink-0"
                  />
                  <span>{matchedDefaultRole.name}</span>
                </span>
              )}
              {!agent.builtin && (
                <span className="rounded-full bg-[var(--agent-custom-soft)] px-2 py-0.5 text-[11px] text-[var(--agent-custom)]">
                  自定义
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="accent-[var(--accent-primary)]"
            />
            启用
          </label>

          {!agent.builtin && (
            <button
              type="button"
              disabled={deleting}
              onClick={() => void handleDelete()}
              className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-2.5 py-1.5 text-xs text-[var(--status-danger)] hover:brightness-105 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              删除
            </button>
          )}

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? '保存中...' : '保存'}
          </button>
        </div>
      </div>

      {/* 高频核心配置 */}
      <div className="mt-4 grid grid-cols-1 gap-3.5 @2xl:grid-cols-3">
        <div>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <label className="text-xs font-medium text-[var(--text-secondary)]">
              默认模型
            </label>
            <button
              type="button"
              disabled={discovering}
              onClick={() => void handleDiscoverModels()}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent-primary)] transition hover:underline disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${discovering ? 'animate-spin' : ''}`} />
              {discovering ? '探测中…' : '探测模型'}
            </button>
          </div>
          <ModelCombobox
            ariaLabel={`${agent.name} 默认模型`}
            value={model}
            onChange={setModel}
            options={parsedModelChoices.map((id) => {
              const found = discoveredModels.find((m) => m.id === id);
              return { value: id, label: found?.name };
            })}
            placeholder="留空跟随默认，或点右上角探测"
            inputClassName="py-2"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
            默认帽子
          </label>
          <CustomSelect
            ariaLabel={`${agent.name} 默认帽子`}
            value={defaultRoleId}
            onChange={setDefaultRoleId}
            className="py-2"
            options={[
              { value: '', label: '不指定' },
              ...roles.map((r) => ({
                value: r.id,
                label: r.name,
                icon: <RoleIcon icon={r.icon} roleId={r.id} className="h-3.5 w-3.5 opacity-80" />,
              })),
            ]}
          />
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
            执行模式
          </label>
          <CustomSelect
            ariaLabel={`${agent.name} 执行模式`}
            value={mode}
            onChange={(next) => setMode(next as AgentExecutionMode)}
            className="py-2"
            options={[
              { value: 'real', label: '真实调用' },
              { value: 'simulate', label: '演练模拟' },
            ]}
          />
        </div>
      </div>

      {/* 能力备注（仅供 AI 规划参考） */}
      <div className="mt-3.5">
        <div className="mb-1 flex items-center justify-between gap-2">
          <label className="text-xs font-medium text-[var(--text-secondary)]">
            能力备注
          </label>
          <span className="text-[11px] text-[var(--text-muted)]">
            仅供 AI 规划流水线分工参考，不注入普通提示词
          </span>
        </div>
        <input
          type="text"
          value={capabilityNote}
          onChange={(e) => setCapabilityNote(e.target.value)}
          placeholder="例如：擅长前端交互与 CSS 排查、复杂代码审查或后端重构（可留空）"
          className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-3 py-1.5 text-xs text-[var(--text-primary)] outline-none placeholder:text-[var(--text-disabled)] focus:border-[var(--border-focus)]"
        />
      </div>

      {/* Codex 专属思考强度开关 */}
      {agent.driver === 'codex-cli' && !standby && (
        <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/45 px-3 py-2">
          <div>
            <div className="text-xs font-medium text-[var(--text-primary)]">默认思考强度</div>
            <div className="text-[11px] text-[var(--text-muted)]">
              运行时自动注入 <code className="font-mono">-c model_reasoning_effort</code>，留空跟随本机 <code className="font-mono">~/.codex/config.toml</code>
            </div>
          </div>
          <div className="inline-flex flex-wrap items-center gap-1 rounded-[var(--radius-sm)] bg-[var(--bg-surface)] p-0.5 border border-[var(--border-subtle)]">
            {(
              [
                { value: '', label: '跟随配置' },
                { value: 'low', label: 'Low' },
                { value: 'medium', label: 'Medium' },
                { value: 'high', label: 'High' },
                { value: 'xhigh', label: 'XHigh' },
              ] as Array<{ value: CodexReasoningEffort | ''; label: string }>
            ).map((opt) => {
              const active = reasoningEffort === opt.value;
              return (
                <button
                  key={opt.value || 'default'}
                  type="button"
                  onClick={() => setReasoningEffort(opt.value)}
                  className={`rounded px-2.5 py-1 text-[11px] font-medium transition ${
                    active
                      ? 'bg-[var(--accent-primary)] text-white shadow-xs'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 探测结果反馈 */}
      {discoveryError && (
        <div className="mt-3 flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3 py-2 text-xs text-[var(--status-danger)]">
          <XCircle className="h-3.5 w-3.5 shrink-0" />
          <span>{discoveryError}</span>
        </div>
      )}

      {discovery && (() => {
        const q = modelFilter.trim().toLowerCase();
        const visibleModels = q
          ? discoveredModels.filter(
              (m) =>
                m.id.toLowerCase().includes(q) ||
                (m.name && m.name.toLowerCase().includes(q)),
            )
          : discoveredModels;
        return (
          <div className="mt-3 rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-elevated)]/65 p-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-start gap-2" role={discoveryFailed ? 'alert' : 'status'}>
                {discoveryFailed || !discovery.connected ? (
                  <XCircle className="h-4 w-4 shrink-0 text-[var(--status-danger)]" />
                ) : discovery.readiness?.modelDiscovery.status === 'discovered' ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--status-success)]" />
                ) : (
                  <Tag className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                )}
                <div className="min-w-0 space-y-1">
                  <p className={`break-words font-medium ${discoveryFailed ? 'text-[var(--status-danger)]' : 'text-[var(--text-primary)]'}`}>
                    {discovery.message}
                  </p>
                  {discoveryFailed && discovery.source === 'configured' && discovery.models.length > 0 && (
                    <p className="text-[var(--text-secondary)]">
                      已保留 {discovery.models.length} 个已保存模型 ID，当前可用性尚未验证。
                    </p>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {discoveredModels.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setAvailableModels(discoveredModels.map((m) => m.id).join(', '));
                      if (discovery.defaultModel) setModel(discovery.defaultModel);
                    }}
                    className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                  >
                    填入可选列表
                  </button>
                )}
                <button
                  type="button"
                  title="收起探测结果"
                  onClick={() => {
                    setDiscovery(null);
                    setModelFilter('');
                  }}
                  className="rounded-[var(--radius-sm)] p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {discoveredModels.length > 6 && (
              <div className="relative mt-2.5">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={modelFilter}
                  onChange={(e) => setModelFilter(e.target.value)}
                  placeholder={`筛选 ${discoveredModels.length} 个模型…`}
                  className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-input)] py-1.5 pr-7 pl-8 text-xs text-[var(--text-primary)] outline-none placeholder:text-[var(--text-disabled)] focus:border-[var(--border-focus)]"
                />
                {modelFilter && (
                  <button
                    type="button"
                    onClick={() => setModelFilter('')}
                    className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            )}

            {discoveredModels.length > 0 && (
              <div className="mt-2.5 max-h-56 overflow-y-auto pr-0.5">
                {visibleModels.length === 0 ? (
                  <div className="py-4 text-center text-xs text-[var(--text-muted)]">
                    未找到匹配的模型
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-1.5 @lg:grid-cols-2 @3xl:grid-cols-3">
                    {visibleModels.map((item) => {
                      const isSelected = model.trim() === item.id;
                      const primaryLabel = item.name || item.id;
                      const showSubId = Boolean(item.name && item.name !== item.id);
                      return (
                        <button
                          key={item.id}
                          type="button"
                          title={item.description || item.id}
                          onClick={() => setModel(item.id)}
                          className={`flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-2.5 py-2 text-left transition ${
                            isSelected
                              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          <span className="min-w-0 flex-1">
                            <span
                              className={`block truncate text-xs font-medium ${
                                isSelected ? 'text-[var(--accent-primary)]' : 'text-[var(--text-primary)]'
                              }`}
                            >
                              {primaryLabel}
                            </span>
                            {showSubId && (
                              <span className="mt-0.5 block truncate font-mono text-[10px] text-[var(--text-muted)]">
                                {item.id}
                              </span>
                            )}
                          </span>
                          {isSelected && (
                            <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* Antigravity 桌面待命接棒 */}
      {agent.id === 'antigravity' && (
        <div className="mt-3.5 space-y-2 border-t border-[var(--border-subtle)] pt-3.5">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-primary)]">
            <input
              type="checkbox"
              checked={standby}
              onChange={(event) => setStandby(event.target.checked)}
              className="accent-[var(--accent-primary)]"
            />
            通过 Antigravity 桌面待命接棒
          </label>
          <AntigravityStandbyControls
            key={workspacePath}
            workspacePath={workspacePath}
            workers={standbyWorkers}
            modelChoices={availableModels.split(/[,，\r\n]+/).map((item) => item.trim()).filter(Boolean)}
            disabled={saving}
            onEnable={async () => {
              if (agent.enabled && agent.mode === 'real' && agent.driver === 'standby-bridge') return;
              setSaving(true);
              try {
                await saveConfiguration(true);
              } finally {
                setSaving(false);
              }
            }}
          />
        </div>
      )}

      {saveError && (
        <p role="alert" className="mt-3 text-xs text-[var(--status-danger)]">
          {saveError}
        </p>
      )}

      {/* CLI 权限级别一键选择（适用于 agy / claude / codex 原生 CLI） */}
      {supportsCliPermissions && (
        <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/45 px-3 py-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
            <Shield className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
            <span>CLI 权限</span>
          </div>
          <div className="inline-flex flex-wrap items-center gap-1 rounded-[var(--radius-sm)] bg-[var(--bg-input)] p-0.5">
            {PERMISSION_OPTIONS.map((opt) => {
              const active = permissionLevel === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  title={opt.hint}
                  onClick={() => setPermissionLevel(opt.value)}
                  className={`rounded px-2.5 py-1 text-[11px] font-medium transition ${
                    active
                      ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 低频参数折叠区 */}
      <div className="mt-3.5 border-t border-[var(--border-subtle)] pt-3">
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          className="flex w-full items-center justify-between gap-3 text-left text-xs text-[var(--text-muted)] transition hover:text-[var(--text-primary)]"
        >
          <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap">
            {advancedOpen ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            )}
            <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
            <span>高级参数</span>
          </span>
          <span className="flex shrink-0 items-center gap-2 font-mono text-[11px] text-[var(--text-muted)]">
            {supportsCliPermissions && (
              <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.2 font-sans text-[10px] text-[var(--text-secondary)]">
                {PERMISSION_LABEL[permissionLevel]}
              </span>
            )}
            <span>超时 {Math.round(timeoutMs / 1000)}s</span>
          </span>
        </button>

        {advancedOpen && (
          <div className="mt-3.5 space-y-3.5">
            <div className="grid grid-cols-1 gap-3 @xl:grid-cols-2 @4xl:grid-cols-4">
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="text-[11px] text-[var(--text-secondary)]">
                    {agent.driver === 'openai-compat' ? '标识命令名' : 'CLI 命令 / 路径'}
                  </label>
                  {command.trim() && (
                    <button
                      type="button"
                      title="复制完整命令路径"
                      onClick={() => {
                        void navigator.clipboard.writeText(command.trim());
                        setCopiedCommand(true);
                        window.setTimeout(() => setCopiedCommand(false), 1500);
                      }}
                      className="inline-flex items-center gap-0.5 text-[10px] text-[var(--text-muted)] transition hover:text-[var(--text-primary)]"
                    >
                      {copiedCommand ? (
                        <>
                          <Check className="h-2.5 w-2.5 text-[var(--status-success)]" />
                          已复制
                        </>
                      ) : (
                        <>
                          <Copy className="h-2.5 w-2.5" />
                          复制
                        </>
                      )}
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                  参数模板
                </label>
                <input
                  type="text"
                  value={argsText}
                  onChange={(e) => setArgsText(e.target.value)}
                  placeholder="例如：-p {{prompt}}"
                  className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                  冷却间隔 (ms)
                </label>
                <input
                  type="number"
                  min={0}
                  step={500}
                  value={cooldownMs}
                  onChange={(e) => setCooldownMs(Number(e.target.value))}
                  className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                  单步超时 (ms)
                </label>
                <input
                  type="number"
                  min={5000}
                  step={5000}
                  value={timeoutMs}
                  onChange={(e) => setTimeoutMs(Number(e.target.value))}
                  className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                />
              </div>
            </div>

            {agent.driver === 'openai-compat' && (
              <div className="grid grid-cols-1 gap-3 @2xl:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                    API Base URL
                  </label>
                  <input
                    type="text"
                    value={apiBaseUrl}
                    onChange={(e) => setApiBaseUrl(e.target.value)}
                    placeholder="https://api.deepseek.com/v1"
                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                    API Key 环境变量
                  </label>
                  <input
                    type="text"
                    value={apiKeyEnv}
                    onChange={(e) => setApiKeyEnv(e.target.value)}
                    placeholder="DEEPSEEK_API_KEY"
                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                  />
                </div>
              </div>
            )}

            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                可选模型列表（逗号分隔）
              </label>
              <input
                value={availableModels}
                onChange={(event) => setAvailableModels(event.target.value)}
                placeholder="使用上方「探测模型」自动填充，或用逗号分隔手动填写"
                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <label className="text-[11px] text-[var(--text-secondary)]">
                  通用约束（所有成员统一默认，专项职责由「角色帽子」定义）
                </label>
                {systemPrompt.trim() !== DEFAULT_AGENT_SYSTEM_PROMPT && (
                  <button
                    type="button"
                    onClick={() => setSystemPrompt(DEFAULT_AGENT_SYSTEM_PROMPT)}
                    className="inline-flex items-center gap-1 text-[10px] text-[var(--accent-primary)] transition hover:underline"
                  >
                    <RotateCcw className="h-2.5 w-2.5" />
                    恢复统一默认
                  </button>
                )}
              </div>
              <textarea
                rows={4}
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                placeholder="填写跨任务生效的通用底线，具体角色职责由「角色帽子」定义"
                className="w-full resize-y rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-3 py-2 text-xs leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-disabled)] focus:border-[var(--border-focus)]"
              />
            </div>
          </div>
        )}
      </div>
    </form>
  );
};

const CreateAgentModal: React.FC<{
  open: boolean;
  onClose: () => void;
  onCreate: (payload: CreateAgentPayload) => Promise<AgentConfig>;
}> = ({ open, onClose, onCreate }) => {
  const [driver, setDriver] = useState<'custom-cli' | 'openai-compat'>('custom-cli');
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState('自定义协同工程师');
  const [description, setDescription] = useState('用户自定义的扩展 AI Agent');
  const [color, setColor] = useState('#a855f7');
  const [badge, setBadge] = useState('CU');
  const [command, setCommand] = useState('my-agent-cli');
  const [argsText, setArgsText] = useState('--prompt {{prompt}}');
  const [apiBaseUrl, setApiBaseUrl] = useState('https://api.openai.com/v1');
  const [apiKeyEnv, setApiKeyEnv] = useState('OPENAI_API_KEY');
  const [model, setModel] = useState('gpt-4o');
  const [cooldownMs, setCooldownMs] = useState(2000);
  const [timeoutMs, setTimeoutMs] = useState(180000);
  const [mode, setMode] = useState<AgentExecutionMode>('real');
  const [systemPrompt, setSystemPrompt] = useState(DEFAULT_AGENT_SYSTEM_PROMPT);
  const [capabilityNote, setCapabilityNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写 Agent 名称');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onCreate({
        id: id.trim() || undefined,
        name: name.trim(),
        role: role.trim() || '自定义成员',
        description: description.trim(),
        driver,
        color,
        badge: badge.trim() || name.slice(0, 2).toUpperCase(),
        command: driver === 'custom-cli' ? command.trim() : model.trim() || 'openai-compat',
        argsTemplate:
          driver === 'custom-cli'
            ? argsText.trim().split(/\s+/).filter(Boolean)
            : [],
        apiBaseUrl: driver === 'openai-compat' ? apiBaseUrl.trim() : undefined,
        apiKeyEnv: driver === 'openai-compat' ? apiKeyEnv.trim() : undefined,
        model: driver === 'openai-compat' ? model.trim() : undefined,
        cooldownMs,
        timeoutMs,
        systemPrompt,
        capabilityNote: capabilityNote.trim() || undefined,
        mode,
        enabled: true,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建 Agent 失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-overlay)] p-4 backdrop-blur-xs">
      <form
        onSubmit={handleSubmit}
        className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-[var(--radius-lg)] border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-panel)]"
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">
            + 新增自定义 Agent
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3.5 overflow-y-auto p-5 text-xs">
          {/* 驱动类型选择 */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setDriver('custom-cli')}
              className={`rounded-[var(--radius-sm)] border p-2.5 text-left transition ${
                driver === 'custom-cli'
                  ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--text-primary)]'
                  : 'border-[var(--border-default)] bg-[var(--bg-input)] text-[var(--text-secondary)]'
              }`}
            >
              <div className="font-semibold">Custom CLI (custom-cli)</div>
              <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                调用本地任意 CLI 工具，支持 {'{{prompt}}'} 模板占位符
              </div>
            </button>
            <button
              type="button"
              onClick={() => setDriver('openai-compat')}
              className={`rounded-[var(--radius-sm)] border p-2.5 text-left transition ${
                driver === 'openai-compat'
                  ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--text-primary)]'
                  : 'border-[var(--border-default)] bg-[var(--bg-input)] text-[var(--text-secondary)]'
              }`}
            >
              <div className="font-semibold">OpenAI 兼容接口 (openai-compat)</div>
              <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                直连兼容 /v1/chat/completions 的云端或本地 Ollama 模型
              </div>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-[var(--text-secondary)]">显示名称 *</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：Qwen Coder"
                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[var(--text-secondary)]">ID（可选）</label>
              <input
                type="text"
                value={id}
                onChange={(e) => setId(e.target.value)}
                placeholder="qwen-coder"
                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-[var(--text-secondary)]">徽章</label>
                <input
                  type="text"
                  maxLength={4}
                  value={badge}
                  onChange={(e) => setBadge(e.target.value)}
                  className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1.5 text-center font-mono text-[var(--text-primary)] outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--text-secondary)]">主题色</label>
                <input
                  type="color"
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                  className="h-8 w-full cursor-pointer rounded border border-[var(--border-default)] bg-[var(--bg-input)]"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[var(--text-secondary)]">团队角色</label>
              <input
                type="text"
                value={role}
                onChange={(e) => setRole(e.target.value)}
                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[var(--text-primary)] outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[var(--text-secondary)]">简介</label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[var(--text-primary)] outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[var(--text-secondary)]">
              能力备注（仅供 AI 规划参考，可选）
            </label>
            <input
              type="text"
              value={capabilityNote}
              onChange={(e) => setCapabilityNote(e.target.value)}
              placeholder="例如：擅长前端界面、测试编写或安全审查"
              className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
            />
          </div>

          {driver === 'custom-cli' ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[var(--text-secondary)]">CLI 命令或路径</label>
                <input
                  type="text"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[var(--text-primary)] outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--text-secondary)]">参数模板</label>
                <input
                  type="text"
                  value={argsText}
                  onChange={(e) => setArgsText(e.target.value)}
                  className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[var(--text-primary)] outline-none"
                />
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[var(--text-secondary)]">API Base URL</label>
                <input
                  type="text"
                  value={apiBaseUrl}
                  onChange={(e) => setApiBaseUrl(e.target.value)}
                  className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[var(--text-primary)] outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--text-secondary)]">API Key 环境变量 / Key</label>
                <input
                  type="text"
                  value={apiKeyEnv}
                  onChange={(e) => setApiKeyEnv(e.target.value)}
                  className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[var(--text-primary)] outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[var(--text-secondary)]">模型名称</label>
                <input
                  type="text"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[var(--text-primary)] outline-none"
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="mb-1 block text-[var(--text-secondary)]">执行模式</label>
              <CustomSelect
                ariaLabel="执行模式"
                value={mode}
                onChange={(next) => setMode(next as AgentExecutionMode)}
                options={[
                  { value: 'real', label: '真实调用' },
                  { value: 'simulate', label: '演练模拟' },
                ]}
              />
            </div>
            <div>
              <label className="mb-1 block text-[var(--text-secondary)]">冷却间隔 (ms)</label>
              <input
                type="number"
                value={cooldownMs}
                onChange={(e) => setCooldownMs(Number(e.target.value))}
                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[var(--text-primary)] outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[var(--text-secondary)]">超时 (ms)</label>
              <input
                type="number"
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(Number(e.target.value))}
                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[var(--text-primary)] outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[var(--text-secondary)]">系统提示词</label>
            <textarea
              rows={3}
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[var(--text-primary)] outline-none"
            />
          </div>

          {error && (
            <div className="rounded bg-[var(--status-danger-soft)] px-3 py-2 text-[var(--status-danger)]">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-[var(--radius-sm)] border border-[var(--border-default)] px-3.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-4 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
          >
            {submitting ? '创建中...' : '确认新增'}
          </button>
        </div>
      </form>
    </div>
  );
};

function parseTagsInput(raw: string): string[] {
  return raw
    .split(/[,，\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

const RolePresetCard: React.FC<{
  role: RolePreset;
  onSave: (id: string, patch: Partial<RolePreset>) => Promise<RolePreset>;
  onDelete: (id: string) => Promise<void>;
}> = ({ role, onSave, onDelete }) => {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(role.name);
  const [icon, setIcon] = useState(() => normalizeRoleIconKey(role.icon, role.id));
  const [summary, setSummary] = useState(role.summary);
  const [tagsText, setTagsText] = useState(role.tags.join(', '));
  const [prompt, setPrompt] = useState(role.prompt);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setName(role.name);
    setIcon(normalizeRoleIconKey(role.icon, role.id));
    setSummary(role.summary);
    setTagsText(role.tags.join(', '));
    setPrompt(role.prompt);
  }, [role]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      await onSave(role.id, {
        name: name.trim(),
        icon,
        summary: summary.trim(),
        tags: parseTagsInput(tagsText),
        prompt,
      });
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (role.builtin) return;
    setDeleting(true);
    try {
      await onDelete(role.id);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="flex flex-col justify-between rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-card)]">
      {!editing ? (
        <>
          <div>
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                  <RoleIcon icon={role.icon} roleId={role.id} className="h-4 w-4" />
                </span>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                      {role.name}
                    </h3>
                    {!role.builtin && (
                      <span className="rounded-full bg-[var(--agent-custom-soft)] px-2 py-0.5 text-[10px] text-[var(--agent-custom)]">
                        自定义
                      </span>
                    )}
                  </div>
                  {role.summary && (
                    <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                      {role.summary}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                >
                  <Edit3 className="h-3 w-3" />
                  编辑
                </button>
                {!role.builtin && (
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={() => void handleDelete()}
                    className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-2 py-1 text-[11px] text-[var(--status-danger)] transition hover:brightness-105 disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    删除
                  </button>
                )}
              </div>
            </div>

            {role.tags.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                {role.tags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]"
                  >
                    <Tag className="h-2.5 w-2.5 text-[var(--text-muted)]" />
                    {tag}
                  </span>
                ))}
              </div>
            )}

            <div className="mt-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
              <p className="line-clamp-3 whitespace-pre-wrap">{role.prompt}</p>
            </div>
          </div>
        </>
      ) : (
        <form onSubmit={handleSave} className="space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[var(--text-primary)]">
              编辑角色帽子 · <code className="font-mono text-[var(--text-muted)]">{role.id}</code>
            </span>
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">帽子名称</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">图标</label>
            <div className="flex flex-wrap gap-1.5">
              {ROLE_ICON_OPTIONS.map(({ key, label, Icon }) => (
                <button
                  key={key}
                  type="button"
                  title={label}
                  aria-label={label}
                  onClick={() => setIcon(key)}
                  className={`flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] border transition ${
                    icon === key
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" strokeWidth={1.65} />
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">简介</label>
            <input
              type="text"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
              标签（逗号或空格分隔）
            </label>
            <input
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="例如：架构, 设计, 契约"
              className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
              角色 Prompt
            </label>
            <textarea
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              className="w-full resize-y rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-2 text-xs leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
            />
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="rounded-[var(--radius-sm)] border border-[var(--border-default)] px-3 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-3 py-1 text-xs font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
            >
              <Save className="h-3 w-3" />
              {saving ? '保存中...' : '保存帽子'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
};

const CreateRoleModal: React.FC<{
  open: boolean;
  onClose: () => void;
  onCreate: (payload: CreateRolePayload) => Promise<RolePreset>;
}> = ({ open, onClose, onCreate }) => {
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [icon, setIcon] = useState(() => normalizeRoleIconKey('sparkles'));
  const [summary, setSummary] = useState('');
  const [tagsText, setTagsText] = useState('自定义, 协作');
  const [prompt, setPrompt] = useState(
    '你当前承担专项协作角色。请先阅读 .agent-hub/public/rules.md 与上一棒行动简报，使用 [INTENT: ...] 与 [DID: ...] 清晰汇报进展，并遵守项目既有代码规范。',
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('请填写角色帽子名称');
      return;
    }
    if (!prompt.trim()) {
      setError('请填写角色 Prompt');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onCreate({
        id: id.trim() || undefined,
        name: name.trim(),
        icon,
        summary: summary.trim() || `${name.trim()} 专项角色帽子`,
        tags: parseTagsInput(tagsText),
        prompt: prompt.trim(),
      });
      setId('');
      setName('');
      setSummary('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建角色帽子失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-overlay)] p-4 backdrop-blur-xs">
      <form
        onSubmit={handleSubmit}
        className="flex max-h-[90vh] w-full max-w-xl flex-col rounded-[var(--radius-lg)] border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-panel)]"
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">
            + 新增自定义角色帽子
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3.5 overflow-y-auto p-5 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_160px]">
            <div>
              <label className="mb-1 block text-[var(--text-secondary)]">帽子名称 *</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：数据库调优专家"
                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[var(--text-secondary)]">ID（可选）</label>
              <input
                type="text"
                value={id}
                onChange={(e) => setId(e.target.value)}
                placeholder="db-tuner"
                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-[var(--text-secondary)]">图标</label>
            <div className="flex flex-wrap gap-1.5">
              {ROLE_ICON_OPTIONS.map(({ key, label, Icon }) => (
                <button
                  key={key}
                  type="button"
                  title={label}
                  aria-label={label}
                  onClick={() => setIcon(key)}
                  className={`flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] border transition ${
                    icon === key
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-4 w-4" strokeWidth={1.65} />
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[var(--text-secondary)]">一句话简介</label>
            <input
              type="text"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="例如：专注 SQL 索引分析、慢查询定位与事务隔离检查"
              className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
            />
          </div>

          <div>
            <label className="mb-1 block text-[var(--text-secondary)]">标签（逗号分隔）</label>
            <input
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
            />
          </div>

          <div>
            <label className="mb-1 block text-[var(--text-secondary)]">角色 Prompt *</label>
            <textarea
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              className="w-full resize-y rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-2 leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
            />
          </div>

          {error && (
            <div className="rounded bg-[var(--status-danger-soft)] px-3 py-2 text-[var(--status-danger)]">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-[var(--radius-sm)] border border-[var(--border-default)] px-3.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-4 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
          >
            {submitting ? '创建中...' : '确认新增'}
          </button>
        </div>
      </form>
    </div>
  );
};
