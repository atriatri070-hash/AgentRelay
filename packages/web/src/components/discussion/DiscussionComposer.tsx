import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  ChevronDown,
  EyeOff,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Unlock,
  X,
} from 'lucide-react';
import type {
  AgentConfig,
  AgentId,
  CodexReasoningEffort,
  DiscussionParticipant,
  DiscussionPermissionLevel,
  DiscussionStatus,
  DoctorReport,
  RolePreset,
} from '@agent-relay/shared';
import { supportsModelSelection } from '@agent-relay/shared';
import { apiClient } from '../../api/client';
import { AgentAvatar } from '../ui/AgentAvatar';
import { RoleIcon } from '../ui/RoleIcon';
import { CustomSelect } from '../ui/Select';
import { ModelCombobox } from '../ui/Combobox';

export interface DiscussionParticipantDraft {
  agentId: AgentId;
  roleId?: string;
  model?: string;
  reasoningEffort?: CodexReasoningEffort;
}

interface DiscussionComposerProps {
  agents: AgentConfig[];
  roles: RolePreset[];
  doctorReport?: DoctorReport | null;
  participants: DiscussionParticipantDraft[];
  rolesEnabled: boolean;
  permissionLevel: DiscussionPermissionLevel;
  maxTurns: number;
  status: DiscussionStatus;
  submitting: boolean;
  stopping: boolean;
  externalDraft?: string;
  onConsumeExternalDraft?: () => void;
  onUpdateAgent?: (id: string, patch: Partial<AgentConfig>) => Promise<AgentConfig>;
  onChangeParticipants: (next: DiscussionParticipantDraft[]) => void;
  onToggleRolesEnabled: (enabled: boolean) => void;
  onChangePermissionLevel: (permissionLevel: DiscussionPermissionLevel) => void;
  onChangeMaxTurns: (maxTurns: number) => void;
  onSend: (
    content: string,
    options?: { independent?: boolean; mentionAgentIds?: AgentId[] },
  ) => Promise<void>;
  onStop: () => Promise<void>;
}

const READONLY_REAL_DRIVERS = new Set([
  'antigravity-cli',
  'claude-cli',
  'codex-cli',
  'openai-compat',
]);

export function isAgentDiscussionSupported(
  agent: AgentConfig,
  permissionLevel: DiscussionPermissionLevel = 'full',
): boolean {
  if (!agent.enabled) return false;
  if (agent.mode === 'simulate') return true;
  if (agent.driver === 'standby-bridge') return false;
  if (permissionLevel === 'readonly') {
    return READONLY_REAL_DRIVERS.has(agent.driver);
  }
  return true;
}

const TURN_LIMIT_OPTIONS = [
  { value: '2', label: '最多 2 棒' },
  { value: '4', label: '最多 4 棒' },
  { value: '6', label: '最多 6 棒' },
  { value: '10', label: '最多 10 棒' },
  { value: '15', label: '最多 15 棒' },
];

export const DiscussionComposer: React.FC<DiscussionComposerProps> = ({
  agents,
  roles,
  doctorReport,
  participants,
  rolesEnabled,
  permissionLevel,
  maxTurns,
  status,
  submitting,
  stopping,
  externalDraft,
  onConsumeExternalDraft,
  onUpdateAgent,
  onChangeParticipants,
  onToggleRolesEnabled,
  onChangePermissionLevel,
  onChangeMaxTurns,
  onSend,
  onStop,
}) => {
  const [content, setContent] = useState('');
  const [independent, setIndependent] = useState(false);
  const [independentMentions, setIndependentMentions] = useState<AgentId[]>([]);
  const [editingAgentId, setEditingAgentId] = useState<string | null>(null);
  const [discoveringModelFor, setDiscoveringModelFor] = useState<string | null>(null);
  const [discoveredModelsByAgent, setDiscoveredModelsByAgent] = useState<Record<string, string[]>>({});
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const isRunning = status === 'running' || status === 'stopping';
  const enabledAgents = agents.filter((a) => a.enabled);
  const selectedIds = new Set(participants.map((p) => p.agentId));

  useEffect(() => {
    if (externalDraft) {
      setContent(externalDraft);
      onConsumeExternalDraft?.();
      window.setTimeout(() => {
        textareaRef.current?.focus();
      }, 20);
    }
  }, [externalDraft, onConsumeExternalDraft]);

  // Auto-grow textarea up to 180px
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [content]);

  useEffect(() => {
    setIndependentMentions((prev) => {
      const valid = prev.filter((id) => participants.some((p) => p.agentId === id));
      return valid.length === prev.length ? prev : valid;
    });
  }, [participants]);

  // Close member popover on outside click
  useEffect(() => {
    if (!editingAgentId) return;
    const handlePointerDown = (ev: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(ev.target as Node)) {
        setEditingAgentId(null);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [editingAgentId]);

  const toggleParticipant = (agent: AgentConfig) => {
    if (isRunning) return;
    if (!isAgentDiscussionSupported(agent, permissionLevel)) return;
    if (selectedIds.has(agent.id)) {
      if (participants.length <= 1) return; // keep at least 1 participant
      onChangeParticipants(participants.filter((p) => p.agentId !== agent.id));
      if (editingAgentId === agent.id) setEditingAgentId(null);
    } else {
      onChangeParticipants([...participants, { agentId: agent.id }]);
    }
  };

  const updateParticipant = (
    agentId: string,
    patch: Partial<Pick<DiscussionParticipant, 'roleId' | 'model' | 'reasoningEffort'>>,
  ) => {
    onChangeParticipants(
      participants.map((p) => (p.agentId === agentId ? { ...p, ...patch } : p)),
    );
  };

  const extractMentionedAgentIds = (text: string): AgentId[] => {
    const matched: AgentId[] = [];
    for (const p of participants) {
      const ag = agents.find((a) => a.id === p.agentId);
      const candidates = [p.agentId, ag?.name, ag?.badge].filter(
        (v): v is string => Boolean(v && v.trim()),
      );
      const hit = candidates.some((token) => {
        const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`@${escaped}(?=$|[\\s,，。.:：;；!?！？)\\]】])`, 'i').test(text);
      });
      if (hit) matched.push(p.agentId);
    }
    return matched;
  };

  const toggleIndependentMention = (agentId: AgentId) => {
    setIndependentMentions((prev) =>
      prev.includes(agentId) ? prev.filter((id) => id !== agentId) : [...prev, agentId],
    );
  };

  const handleSubmit = async () => {
    const trimmed = content.trim();
    if (!trimmed || submitting || isRunning || participants.length === 0) return;
    const wasIndependent = independent;
    const savedMentions = independentMentions;
    const mentionedFromText = extractMentionedAgentIds(trimmed);
    const mergedMentions = Array.from(
      new Set([...(wasIndependent ? savedMentions : []), ...mentionedFromText]),
    );
    setEditingAgentId(null);
    setContent('');
    setIndependent(false);
    setIndependentMentions([]);
    try {
      await onSend(trimmed, {
        ...(wasIndependent ? { independent: true } : {}),
        ...(mergedMentions.length > 0 ? { mentionAgentIds: mergedMentions } : {}),
      });
    } catch {
      // Restore draft if send fails
      setContent(trimmed);
      setIndependent(wasIndependent);
      setIndependentMentions(savedMentions);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const editingAgent = editingAgentId ? agents.find((a) => a.id === editingAgentId) : undefined;
  const editingParticipant = editingAgentId
    ? participants.find((p) => p.agentId === editingAgentId)
    : undefined;

  const editingModelOptions = editingAgent
    ? Array.from(
        new Set([
          ...(discoveredModelsByAgent[editingAgent.id] ?? []),
          ...(editingAgent.availableModels ?? []),
          ...(doctorReport?.checks.find((c) => c.agentId === editingAgent.id)?.readiness
            ?.modelDiscovery.models ?? []),
          ...(editingAgent.model ? [editingAgent.model] : []),
        ]),
      )
    : [];

  const handleDiscoverModels = async (agent: AgentConfig) => {
    if (discoveringModelFor) return;
    setDiscoveringModelFor(agent.id);
    setDiscoverError(null);
    try {
      const res = await apiClient.discoverAgentModels(agent.id, {
        driver: agent.driver,
        command: agent.command,
        apiBaseUrl: agent.apiBaseUrl,
        apiKeyEnv: agent.apiKeyEnv,
        model: agent.model,
      });
      const ids = res.models.map((m) => m.id).filter(Boolean);
      if (res.error || res.readiness?.modelDiscovery.status === 'failed' || ids.length === 0) {
        setDiscoverError(res.message || '未探测到可用模型');
        return;
      }
      const merged = Array.from(new Set([...ids, ...(agent.availableModels ?? [])]));
      setDiscoveredModelsByAgent((prev) => ({ ...prev, [agent.id]: merged }));
      if (onUpdateAgent) {
        await onUpdateAgent(agent.id, { availableModels: merged });
      }
    } catch (err) {
      setDiscoverError(err instanceof Error ? err.message : '探测模型失败');
    } finally {
      setDiscoveringModelFor(null);
    }
  };

  const placeholder = independent
    ? '一次性独立征询：各成员独立作答，收齐后公开（支持 @成员名 仅问指定成员，发完恢复普通）…'
    : participants.length > 1
      ? `抛出问题或想法，${participants.length} 位 AI 将自动轮流讨论（可随时点停止，Enter 发送）…`
      : participants.length === 1
        ? `和 ${agents.find((a) => a.id === participants[0].agentId)?.name ?? participants[0].agentId} 聊聊方案、查代码或头脑风暴（Enter 发送，Shift+Enter 换行）…`
        : '请先在上方勾选至少一位 AI 成员…';

  const turnOptions = TURN_LIMIT_OPTIONS.some((o) => Number(o.value) === maxTurns)
    ? TURN_LIMIT_OPTIONS
    : [...TURN_LIMIT_OPTIONS, { value: String(maxTurns), label: `最多 ${maxTurns} 棒` }].sort(
        (a, b) => Number(a.value) - Number(b.value),
      );

  return (
    <div className="relative mx-auto w-full max-w-3xl px-4 pb-4 pt-2">
      {/* 成员模型/帽子微配置气泡 */}
      {editingAgent && editingParticipant && (
        <div
          ref={popoverRef}
          className="mb-2 rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-elevated)] p-3 shadow-lg"
        >
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AgentAvatar agentId={editingAgent.id} agents={agents} size="sm" />
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                {editingAgent.name} · 本场讨论设置
              </span>
            </div>
            <button
              type="button"
              onClick={() => setEditingAgentId(null)}
              className="rounded p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                本场角色帽子 {!rolesEnabled && <span className="text-[var(--text-muted)]">（打开「帽子分工」后生效）</span>}
              </label>
              <CustomSelect
                ariaLabel={`${editingAgent.name} 的讨论角色帽子`}
                value={editingParticipant.roleId ?? ''}
                onChange={(roleId) => {
                  updateParticipant(editingAgent.id, { roleId: roleId || undefined });
                  if (roleId && !rolesEnabled) {
                    onToggleRolesEnabled(true);
                  }
                }}
                options={[
                  { value: '', label: '不指定（通用身份）' },
                  ...roles.map((r) => ({
                    value: r.id,
                    label: r.name,
                    icon: <RoleIcon icon={r.icon} roleId={r.id} className="h-3.5 w-3.5" />,
                  })),
                ]}
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <label className="text-[11px] text-[var(--text-secondary)]">
                  本场模型（留空跟随默认）
                </label>
                {supportsModelSelection(editingAgent) && (
                  <button
                    type="button"
                    disabled={discoveringModelFor === editingAgent.id}
                    onClick={() => void handleDiscoverModels(editingAgent)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent-primary)] transition hover:opacity-80 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${discoveringModelFor === editingAgent.id ? 'animate-spin' : ''}`}
                    />
                    <span>{discoveringModelFor === editingAgent.id ? '探测中…' : '探测模型'}</span>
                  </button>
                )}
              </div>
              {supportsModelSelection(editingAgent) ? (
                <>
                  <ModelCombobox
                    value={editingParticipant.model ?? ''}
                    onChange={(model) =>
                      updateParticipant(editingAgent.id, { model: model.trim() || undefined })
                    }
                    options={editingModelOptions}
                    placeholder={editingAgent.model ? `默认：${editingAgent.model}` : '跟随默认模型'}
                  />
                  {discoverError && (
                    <div className="mt-1 text-[10px] text-[var(--status-danger)]">
                      {discoverError}
                    </div>
                  )}
                </>
              ) : (
                <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[11px] text-[var(--text-muted)]">
                  当前驱动不支持指定模型
                </div>
              )}
            </div>
          </div>

          {editingAgent.driver === 'codex-cli' && (
            <div className="mt-2.5 border-t border-[var(--border-subtle)] pt-2.5">
              <div className="mb-1.5 text-[11px] text-[var(--text-secondary)]">
                本场思考强度
                {editingAgent.reasoningEffort && !editingParticipant.reasoningEffort && (
                  <span className="ml-1 text-[var(--text-muted)]">
                    （默认：{editingAgent.reasoningEffort}）
                  </span>
                )}
              </div>
              <div className="inline-flex flex-wrap items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
                {(
                  [
                    { value: '', label: '跟随默认' },
                    { value: 'low', label: 'Low' },
                    { value: 'medium', label: 'Medium' },
                    { value: 'high', label: 'High' },
                    { value: 'xhigh', label: 'XHigh' },
                  ] as Array<{ value: CodexReasoningEffort | ''; label: string }>
                ).map((opt) => {
                  const active = (editingParticipant.reasoningEffort ?? '') === opt.value;
                  return (
                    <button
                      key={opt.value || 'default'}
                      type="button"
                      onClick={() =>
                        updateParticipant(editingAgent.id, {
                          reasoningEffort: (opt.value || undefined) as CodexReasoningEffort | undefined,
                        })
                      }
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
        </div>
      )}

      {/* 主悬浮输入卡片 */}
      <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-card)] transition focus-within:border-[var(--accent-primary)]/60">
        {/* 顶部：成员多选芯片条 */}
        <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] px-3 py-2">
          <span className="mr-0.5 text-[11px] text-[var(--text-muted)]">参与:</span>
          {enabledAgents.map((agent) => {
            const supported = isAgentDiscussionSupported(agent, permissionLevel);
            const selected = selectedIds.has(agent.id);
            const participant = participants.find((p) => p.agentId === agent.id);
            const matchedRole =
              rolesEnabled && participant?.roleId
                ? roles.find((r) => r.id === participant.roleId)
                : undefined;

            return (
              <div
                key={agent.id}
                className={`inline-flex items-center rounded-full border text-[11px] transition ${
                  !supported
                    ? 'cursor-not-allowed border-transparent bg-[var(--bg-elevated)]/50 text-[var(--text-disabled)] opacity-60'
                    : selected
                      ? 'border-[var(--accent-primary)]/45 bg-[var(--accent-primary-soft)] text-[var(--text-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                }`}
                title={
                  supported
                    ? selected
                      ? '点击取消选中（保留至少 1 位）；点右侧图标可调帽子与模型'
                      : `点击邀请 ${agent.name} 加入讨论`
                    : agent.driver === 'standby-bridge'
                      ? `${agent.name} 处于桌面待命桥接模式，暂不支持直接加入圆桌讨论`
                      : `${agent.name}（${agent.driver}）暂不支持只读沙箱，切换到「完全权限」或演练模式可用`
                }
              >
                <button
                  type="button"
                  disabled={!supported || isRunning}
                  onClick={() => toggleParticipant(agent)}
                  className="inline-flex items-center gap-1.5 py-1 pl-1.5 pr-2 disabled:cursor-not-allowed"
                >
                  <AgentAvatar agentId={agent.id} agents={agents} size="xs" />
                  <span className="font-medium">{agent.name}</span>
                  {matchedRole && (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--bg-surface)]/80 px-1.5 py-0.2 text-[10px] text-[var(--accent-primary)]">
                      <RoleIcon
                        icon={matchedRole.icon}
                        roleId={matchedRole.id}
                        className="h-2.5 w-2.5"
                      />
                      <span className="max-w-[72px] truncate">{matchedRole.name}</span>
                    </span>
                  )}
                  {participant?.model && (
                    <span className="max-w-[84px] truncate font-mono text-[10px] text-[var(--text-muted)]">
                      · {participant.model}
                    </span>
                  )}
                  {selected && agent.driver === 'codex-cli' && (participant?.reasoningEffort || agent.reasoningEffort) && (
                    <span className="rounded bg-[var(--bg-surface)]/85 px-1 py-0.2 font-mono text-[10px] text-[var(--accent-primary)]">
                      {participant?.reasoningEffort ?? agent.reasoningEffort}
                    </span>
                  )}
                </button>

                {selected && !isRunning && (
                  <button
                    type="button"
                    onClick={() => {
                      setDiscoverError(null);
                      setEditingAgentId((prev) => (prev === agent.id ? null : agent.id));
                    }}
                    title={`设置 ${agent.name} 的帽子与模型`}
                    className={`mr-1 rounded-full p-0.5 transition ${
                      editingAgentId === agent.id
                        ? 'bg-[var(--accent-primary)] text-white'
                        : 'text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {rolesEnabled ? (
                      <ChevronDown className="h-3 w-3" />
                    ) : (
                      <SlidersHorizontal className="h-2.5 w-2.5" />
                    )}
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {/* 一次性独立征询提示条（仅开启时展示） */}
        {independent && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--status-info)]/25 bg-[var(--status-info-soft)]/50 px-3 py-1.5 text-[11px] text-[var(--status-info)]">
            <div className="flex flex-wrap items-center gap-1.5">
              <EyeOff className="h-3 w-3 shrink-0" />
              <span className="font-medium">一次性独立征询</span>
              <span className="text-[var(--text-secondary)]">
                收齐后公开，发完自动恢复普通
              </span>
              {participants.length > 1 && (
                <div className="flex flex-wrap items-center gap-1 pl-1">
                  <span className="text-[var(--text-muted)]">对象:</span>
                  {participants.map((p) => {
                    const ag = agents.find((a) => a.id === p.agentId);
                    const picked = independentMentions.includes(p.agentId);
                    return (
                      <button
                        key={p.agentId}
                        type="button"
                        onClick={() => toggleIndependentMention(p.agentId)}
                        className={`rounded-full border px-1.5 py-0.2 text-[10px] transition ${
                          picked
                            ? 'border-[var(--status-info)] bg-[var(--status-info)] text-white'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--status-info)]/50'
                        }`}
                      >
                        @{ag?.name ?? p.agentId}
                      </button>
                    );
                  })}
                  {independentMentions.length === 0 && (
                    <span className="text-[10px] text-[var(--text-muted)]">（默认全员）</span>
                  )}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setIndependent(false);
                setIndependentMentions([]);
              }}
              className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              title="取消本次独立征询"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {/* 中部：干净自适应输入框 */}
        <div className="px-3.5 pt-2.5 pb-1">
          <textarea
            ref={textareaRef}
            rows={2}
            value={content}
            disabled={isRunning}
            onChange={(e) => setContent(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            className="w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none disabled:opacity-60"
          />
        </div>

        {/* 底部控制条：帽子开关 + 熔断上限 + 只读提示 + 发送/停止按钮 */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-2.5 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            {/* 角色帽子开关 */}
            <button
              type="button"
              disabled={isRunning}
              onClick={() => onToggleRolesEnabled(!rolesEnabled)}
              title={
                rolesEnabled
                  ? '已开启角色帽子分工：点击头像右侧图标可给各成员戴帽；再次点击可一键关闭'
                  : '点击开启角色帽子分工（联动成员与角色帽子库）'
              }
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-50 ${
                rolesEnabled
                  ? 'border-[var(--accent-primary)]/45 bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Sparkles className="h-3 w-3" />
              <span>帽子分工</span>
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  rolesEnabled ? 'bg-[var(--accent-primary)]' : 'bg-[var(--text-disabled)]'
                }`}
              />
            </button>

            {/* 一次性独立征询开关 */}
            <button
              type="button"
              disabled={isRunning}
              onClick={() => {
                setIndependent((prev) => {
                  if (prev) setIndependentMentions([]);
                  return !prev;
                });
              }}
              title="一次性独立征询：各成员独立作答互不可见，收齐后统一公开；可用 @成员名 或点选仅问指定成员，发送后自动恢复普通"
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-50 ${
                independent
                  ? 'border-[var(--status-info)]/50 bg-[var(--status-info-soft)] text-[var(--status-info)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              <EyeOff className="h-3 w-3" />
              <span>独立征询</span>
              {independent && <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-info)]" />}
            </button>

            {/* 多人圆桌熔断上限 */}
            {participants.length > 1 && (
              <div className="w-28" title="多人自动讨论触发此发言棒数上限后将自动熔断暂停">
                <CustomSelect
                  ariaLabel="自动讨论熔断上限"
                  disabled={isRunning}
                  value={String(maxTurns)}
                  onChange={(v) => onChangeMaxTurns(Number(v) || 6)}
                  className="rounded-full py-1 text-[11px]"
                  options={turnOptions}
                />
              </div>
            )}

            <button
              type="button"
              disabled={isRunning}
              onClick={() =>
                onChangePermissionLevel(permissionLevel === 'full' ? 'readonly' : 'full')
              }
              title={
                permissionLevel === 'full'
                  ? '当前：完全权限（工具读代码、排查命令与联网全畅通，提示词高优禁止擅改源码）。点击切换为「只读沙箱」'
                  : '当前：只读沙箱（由 CLI/系统沙箱锁死写入，Windows 下可能限制联网或部分命令）。点击切换为「完全权限」'
              }
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-50 ${
                permissionLevel === 'readonly'
                  ? 'border-[var(--status-success)]/45 bg-[var(--status-success-soft)] text-[var(--status-success)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              {permissionLevel === 'readonly' ? (
                <>
                  <ShieldCheck className="h-3 w-3" />
                  <span>只读沙箱</span>
                </>
              ) : (
                <>
                  <Unlock className="h-3 w-3 text-[var(--accent-primary)]" />
                  <span>完全权限</span>
                </>
              )}
            </button>
          </div>

          <div className="flex items-center gap-2">
            {isRunning ? (
              <button
                type="button"
                disabled={stopping || status === 'stopping'}
                onClick={() => void onStop()}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--status-danger)] px-3.5 py-1.5 text-xs font-medium text-white shadow-xs transition hover:brightness-110 disabled:opacity-60"
              >
                <Square className="h-3 w-3 fill-current" />
                <span>{status === 'stopping' || stopping ? '正在停止…' : '停止'}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={!content.trim() || submitting || participants.length === 0}
                onClick={() => void handleSubmit()}
                title="发送 (Enter)"
                className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-primary)] px-3.5 py-1.5 text-xs font-medium text-white shadow-xs transition hover:bg-[var(--accent-primary-hover)] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <ArrowUp className="h-3.5 w-3.5" />
                <span>{submitting ? '发送中…' : '发送'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
