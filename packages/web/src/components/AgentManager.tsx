import React, { useEffect, useId, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Edit3,
  Lock,
  Plus,
  RefreshCw,
  Save,
  Shield,
  Tag,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AgentConfig,
  AgentExecutionMode,
  AgentModelDiscoveryResponse,
  RolePreset,
  StandbyWorkerInfo,
} from '@agent-relay/shared';
import { apiClient, type CreateAgentPayload, type CreateRolePayload } from '../api/client';
import { getAgentVisual } from '../utils/agentStyle';
import { AntigravityStandbyControls } from './AntigravityStandbyControls';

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
    <div className="flex h-full flex-col overflow-hidden">
      <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Bot className="h-4 w-4 text-[var(--accent-primary)]" />
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                成员与拓展管理
              </h2>
              <p className="text-[11px] text-[var(--text-muted)]">
                调整 AI 成员适配器参数，或按需编辑/新增可随时戴卸的「角色帽子（Role Presets）」
              </p>
            </div>
          </div>

          {activeTab === 'agents' ? (
            <button
              type="button"
              onClick={() => setAgentModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[var(--accent-primary-hover)]"
            >
              <Plus className="h-3.5 w-3.5" />
              新增自定义 Agent
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setRoleModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[var(--accent-primary-hover)]"
            >
              <Plus className="h-3.5 w-3.5" />
              新增自定义帽子
            </button>
          )}
        </div>

        {/* 双 Tab 切换 */}
        <div className="mt-3 inline-flex rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] p-0.5">
          <button
            type="button"
            onClick={() => setActiveTab('agents')}
            className={`rounded px-3 py-1.5 text-xs font-medium transition ${
              activeTab === 'agents'
                ? 'bg-[var(--accent-primary)] text-white'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            🤖 AI 成员与适配器（{agents.length}）
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('roles')}
            className={`rounded px-3 py-1.5 text-xs font-medium transition ${
              activeTab === 'roles'
                ? 'bg-[var(--accent-primary)] text-white'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            🎭 角色帽子库（按需换装 · {roles.length}）
          </button>
        </div>
      </div>

      {activeTab === 'agents' ? (
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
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
      ) : (
        <div className="flex-1 overflow-y-auto px-5 py-4">
          <div className="mb-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-4 py-2.5 text-xs text-[var(--text-secondary)]">
            💡 任何 AI 成员（Antigravity / Claude / Codex / DeepSeek）都可以临时戴上任意角色帽子：在任务发起台 3 秒一键切换阵型，也可点击下方卡片自定义每顶帽子的职责与 Prompt。
          </div>
          {roles.length === 0 ? (
            <div className="rounded-[var(--radius-md)] border border-dashed border-[var(--border-default)] py-12 text-center text-xs text-[var(--text-muted)]">
              暂无角色帽子，请确认后端 `/api/roles` 已就绪或点击右上角「+ 新增自定义帽子」。
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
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
  const [mode, setMode] = useState<AgentExecutionMode>(agent.mode);
  const [defaultRoleId, setDefaultRoleId] = useState(agent.defaultRoleId ?? '');
  const [cooldownMs, setCooldownMs] = useState(agent.cooldownMs);
  const [timeoutMs, setTimeoutMs] = useState(agent.timeoutMs);
  const [enabled, setEnabled] = useState(agent.enabled);
  const [systemPrompt, setSystemPrompt] = useState(agent.systemPrompt);
  const [apiBaseUrl, setApiBaseUrl] = useState(agent.apiBaseUrl ?? '');
  const [apiKeyEnv, setApiKeyEnv] = useState(agent.apiKeyEnv ?? '');
  const [model, setModel] = useState(agent.model ?? '');
  const [availableModels, setAvailableModels] = useState(agent.availableModels?.join(', ') ?? '');
  const [standby, setStandby] = useState(agent.driver === 'standby-bridge');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [discovery, setDiscovery] = useState<AgentModelDiscoveryResponse | null>(null);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const [guidelinesOpen, setGuidelinesOpen] = useState(false);
  const modelListId = useId();

  useEffect(() => {
    setCommand(agent.command);
    setArgsText(agent.argsTemplate.join(' '));
    setMode(agent.mode);
    setDefaultRoleId(agent.defaultRoleId ?? '');
    setCooldownMs(agent.cooldownMs);
    setTimeoutMs(agent.timeoutMs);
    setEnabled(agent.enabled);
    setSystemPrompt(agent.systemPrompt);
    setApiBaseUrl(agent.apiBaseUrl ?? '');
    setApiKeyEnv(agent.apiKeyEnv ?? '');
    setModel(agent.model ?? '');
    setAvailableModels(agent.availableModels?.join(', ') ?? '');
    setStandby(agent.driver === 'standby-bridge');
  }, [agent]);

  const visual = getAgentVisual(agent.id, [agent]);

  const saveConfiguration = async (activateDesktop = false) => {
    await onSave(agent.id, {
      driver: activateDesktop || standby ? 'standby-bridge' : agent.id === 'antigravity' && agent.driver === 'standby-bridge' ? 'antigravity-cli' : agent.driver,
      command: command.trim(),
      argsTemplate: argsText.trim().split(/\s+/).filter(Boolean),
      mode: activateDesktop ? 'real' : mode,
      defaultRoleId: defaultRoleId || undefined,
      cooldownMs: Number(cooldownMs) || 0,
      timeoutMs: Number(timeoutMs) || 60000,
      enabled: activateDesktop || enabled,
      systemPrompt,
      model: model.trim(),
      availableModels: availableModels.split(/[,，\r\n]+/).map((item) => item.trim()).filter(Boolean),
      ...(agent.driver === 'openai-compat'
        ? {
            apiBaseUrl: apiBaseUrl.trim() || undefined,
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
    setDiscoveryError(null);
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

  const parsedModelChoices = Array.from(
    new Set([
      ...(discovery?.models.map((m) => m.id) ?? []),
      ...availableModels
        .split(/[,，\r\n]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    ]),
  );

  return (
    <form
      onSubmit={handleSave}
      className="rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-4"
      style={{ borderLeftWidth: '3px', borderLeftColor: visual.color }}
    >
      {/* 头部信息 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span
            className="flex h-8 w-8 items-center justify-center rounded-md text-xs font-bold text-white"
            style={{ backgroundColor: visual.color }}
          >
            {visual.short}
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-[var(--text-primary)]">
                {agent.name}
              </span>
              <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                {agent.id}
              </span>
              <span className="rounded bg-[var(--accent-primary-soft)] px-1.5 py-0.5 text-[10px] text-[var(--accent-primary)]">
                {agent.role}
              </span>
              {agent.builtin ? (
                <span className="inline-flex items-center gap-1 rounded bg-[var(--bg-active)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                  <Shield className="h-2.5 w-2.5" />
                  内置成员
                </span>
              ) : (
                <span className="rounded bg-[var(--agent-custom-soft)] px-1.5 py-0.5 text-[10px] text-[var(--agent-custom)]">
                  自定义 ({agent.driver})
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
              {agent.description}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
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
              className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--status-danger)]/40 bg-[var(--status-danger-soft)] px-2.5 py-1.5 text-xs text-[var(--status-danger)] hover:brightness-110 disabled:opacity-50"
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
            {saving ? '保存中...' : '保存配置'}
          </button>
        </div>
      </div>

      {/* 表单字段 */}
      <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
        <div>
          <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
            {agent.driver === 'openai-compat' ? '标识命令名' : 'CLI 命令 / 绝对路径'}
          </label>
          <input
            type="text"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
          />
        </div>

        <div>
          <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
            参数模板（空格分隔）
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
            执行模式
          </label>
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as AgentExecutionMode)}
            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
          >
            <option value="real">Real（真实调用 CLI / API）</option>
            <option value="simulate">Simulate（演练模拟器）</option>
          </select>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
              防风控冷却 (ms)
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
      </div>

      {agent.driver === 'openai-compat' && (
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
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
              API Key 环境变量名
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

      <div className="mt-3 space-y-3">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <label className="block text-[11px] text-[var(--text-secondary)]">
            默认模型
            <input
              list={modelListId}
              value={model}
              onChange={(event) => setModel(event.target.value)}
              placeholder="点击右侧按钮自动拉取，或手动输入"
              className="mt-1 block w-full rounded border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
            />
            <datalist id={modelListId}>
              {parsedModelChoices.map((id) => (
                <option key={id} value={id} />
              ))}
            </datalist>
          </label>

          <div className="md:col-span-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[11px] text-[var(--text-secondary)]">
                可选模型 ID（逗号分隔，供发车时每步独立选模型）
              </label>
              <button
                type="button"
                disabled={discovering}
                onClick={() => void handleDiscoverModels()}
                className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--accent-primary)]/45 bg-[var(--accent-primary-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent-primary)] transition hover:brightness-110 disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${discovering ? 'animate-spin' : ''}`} />
                {discovering ? '探测中...' : '检测连通并拉取模型'}
              </button>
            </div>
            <input
              value={availableModels}
              onChange={(event) => setAvailableModels(event.target.value)}
              placeholder="点击上方「检测连通并拉取模型」自动填充，或用逗号手动分隔"
              className="mt-1 block w-full rounded border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
            />
          </div>
        </div>

        {/* 连通与模型探测结果面板 */}
        {discoveryError && (
          <div className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)]/40 bg-[var(--status-danger-soft)] px-3 py-2 text-xs text-[var(--status-danger)]">
            <XCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{discoveryError}</span>
          </div>
        )}

        {discovery && (
          <div
            className={`rounded-[var(--radius-sm)] border p-3 text-xs ${
              discovery.connected
                ? 'border-[var(--status-success)]/40 bg-[var(--status-success-soft)]'
                : 'border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {discovery.connected ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--status-success)]" />
                ) : (
                  <XCircle className="h-4 w-4 shrink-0 text-[var(--status-warning)]" />
                )}
                <span className="font-medium text-[var(--text-primary)]">{discovery.message}</span>
              </div>
              {discovery.models.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setAvailableModels(discovery.models.map((m) => m.id).join(', '));
                    if (discovery.defaultModel) setModel(discovery.defaultModel);
                  }}
                  className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  全部填入可选列表（记得点右上角保存）
                </button>
              )}
            </div>

            {discovery.models.length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {discovery.models.map((item) => {
                  const isSelected = model.trim() === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      title={item.description || item.id}
                      onClick={() => setModel(item.id)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] transition ${
                        isSelected
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white'
                          : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent-primary)]/60'
                      }`}
                    >
                      <span>{item.name && item.name !== item.id ? `${item.name} (${item.id})` : item.id}</span>
                      {isSelected && <span className="text-[10px]">默认</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {agent.id === 'antigravity' && (
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-xs text-[var(--text-primary)]">
              <input type="checkbox" checked={standby} onChange={(event) => setStandby(event.target.checked)} />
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

        {saveError && <p role="alert" className="text-xs text-[var(--status-danger)]">{saveError}</p>}

        <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-3">
          <div>
            <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
              默认角色帽子（决定常规职责，发车时可随时临时换帽）
            </label>
            <select
              value={defaultRoleId}
              onChange={(e) => setDefaultRoleId(e.target.value)}
              className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
            >
              <option value="">不指定默认帽子</option>
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.icon} {r.name}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <button
              type="button"
              onClick={() => setGuidelinesOpen((v) => !v)}
              className="flex w-full items-center justify-between rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 px-2.5 py-1.5 text-left text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--border-default)] hover:text-[var(--text-primary)]"
            >
              <span className="flex items-center gap-1.5">
                {guidelinesOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
                <span>通用底线 / 长期习惯（可选，具体任务角色已由左侧「角色帽子」负责）</span>
              </span>
              <span className="text-[10px] text-[var(--text-muted)]">
                {systemPrompt.trim() ? `${systemPrompt.trim().length} 字` : '已留空'}
              </span>
            </button>
            {guidelinesOpen && (
              <textarea
                rows={3}
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                placeholder="只写跨所有任务都适用的习惯或底线（如“用中文简明回复、禁止泛泛安全套话”），不要在这里写死单一角色身份"
                className="mt-1.5 w-full resize-y rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-2 text-xs leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
              />
            )}
          </div>
        </div>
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
  const [systemPrompt, setSystemPrompt] = useState(
    '你是协同开发团队成员。请严格遵守工作区规则，输出末尾附带 [DONE] 或 [NEED_HUMAN: 问题]。',
  );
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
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
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as AgentExecutionMode)}
                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[var(--text-primary)] outline-none"
              >
                <option value="real">Real</option>
                <option value="simulate">Simulate</option>
              </select>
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

const QUICK_ROLE_ICONS = ['🎭', '🗣️', '🏗️', '⚙️', '🎨', '💻', '✂️', '🛡️', '🧪', '🚀', '🔍', '📝'];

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
  const [icon, setIcon] = useState(role.icon);
  const [summary, setSummary] = useState(role.summary);
  const [tagsText, setTagsText] = useState(role.tags.join(', '));
  const [prompt, setPrompt] = useState(role.prompt);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setName(role.name);
    setIcon(role.icon);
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
        icon: icon.trim() || '🎭',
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
    <div className="flex flex-col justify-between rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
      {!editing ? (
        <>
          <div>
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-primary-soft)] text-lg">
                  {role.icon || '🎭'}
                </span>
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                      {role.name}
                    </h3>
                    <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                      {role.id}
                    </span>
                    {role.builtin ? (
                      <span
                        title="内置角色帽子不可删除，支持按需微调 Prompt 与描述"
                        className="inline-flex items-center gap-1 rounded bg-[var(--bg-active)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                      >
                        <Lock className="h-2.5 w-2.5" />
                        内置锁定
                      </span>
                    ) : (
                      <span className="rounded bg-[var(--agent-custom-soft)] px-1.5 py-0.5 text-[10px] text-[var(--agent-custom)]">
                        自定义帽子
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                    {role.summary}
                  </p>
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
                    className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--status-danger)]/40 bg-[var(--status-danger-soft)] px-2 py-1 text-[11px] text-[var(--status-danger)] transition hover:brightness-110 disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    删除
                  </button>
                )}
              </div>
            </div>

            {role.tags.length > 0 && (
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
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

            <div className="mt-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
              <div className="mb-1 font-mono text-[10px] text-[var(--text-muted)]">
                ROLE PROMPT
              </div>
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

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[80px_1fr]">
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">图标</label>
              <input
                type="text"
                value={icon}
                onChange={(e) => setIcon(e.target.value)}
                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1.5 text-center text-sm text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
              />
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
          </div>

          <div className="flex flex-wrap gap-1">
            {QUICK_ROLE_ICONS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => setIcon(emoji)}
                className={`rounded px-1.5 py-0.5 text-sm transition ${
                  icon === emoji
                    ? 'bg-[var(--accent-primary-soft)] ring-1 ring-[var(--accent-primary)]'
                    : 'bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {emoji}
              </button>
            ))}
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
              角色 Prompt（将动态注入到佩戴此帽子的 Agent 上下文中）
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
  const [icon, setIcon] = useState('🎭');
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
        icon: icon.trim() || '🎭',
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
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
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[80px_1fr_140px]">
            <div>
              <label className="mb-1 block text-[var(--text-secondary)]">图标 *</label>
              <input
                type="text"
                value={icon}
                onChange={(e) => setIcon(e.target.value)}
                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1.5 text-center text-sm text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
              />
            </div>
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

          <div className="flex flex-wrap gap-1.5">
            {QUICK_ROLE_ICONS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => setIcon(emoji)}
                className={`rounded px-2 py-1 text-sm transition ${
                  icon === emoji
                    ? 'bg-[var(--accent-primary-soft)] ring-1 ring-[var(--accent-primary)]'
                    : 'bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {emoji}
              </button>
            ))}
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
