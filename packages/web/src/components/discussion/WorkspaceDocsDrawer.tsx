import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BellRing,
  BookmarkCheck,
  FileText,
  Loader2,
  Megaphone,
  Pin,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AgentConfig,
  DiscussionRoom,
  DistillDiscussionRequest,
  DistillDiscussionResponse,
  HubOverview,
  PublicMessage,
  SaveWorkspaceDocRequest,
  SaveWorkspaceDocResponse,
} from '@agent-relay/shared';
import { formatTime, getAgentVisual } from '../../utils/agentStyle';
import { AgentAvatar } from '../ui/AgentAvatar';
import { CustomSelect } from '../ui/Select';
import { isAgentDiscussionSupported } from './DiscussionComposer';

export type WorkspaceDrawerTab = 'plan' | 'rules' | 'feed';

interface WorkspaceDocsDrawerProps {
  open: boolean;
  activeTab: WorkspaceDrawerTab;
  onChangeTab: (tab: WorkspaceDrawerTab) => void;
  onClose: () => void;
  activeRoom: DiscussionRoom | null;
  agents: AgentConfig[];
  hub: HubOverview | null;
  planContent: string;
  onRefreshHub: () => Promise<void>;
  onRefreshPlan: () => Promise<string>;
  onDistill: (
    roomId: string,
    payload: DistillDiscussionRequest,
  ) => Promise<DistillDiscussionResponse>;
  onSaveWorkspaceDoc: (payload: SaveWorkspaceDocRequest) => Promise<SaveWorkspaceDocResponse>;
  onBroadcast: (content: string, pin?: boolean) => Promise<PublicMessage>;
  onClearPublicMessages: (options?: {
    keepPinned?: boolean;
    onlyCompletedRuns?: boolean;
  }) => Promise<{ removedCount: number; remainingCount: number }>;
  onDeletePublicMessage: (id: string) => Promise<void>;
  onStartMissionWithPlan: (planText: string, docPath: string) => void;
}

const KIND_META: Record<PublicMessage['kind'], { label: string; color: string; softBg: string }> = {
  broadcast: {
    label: '人类广播',
    color: 'var(--status-warning)',
    softBg: 'var(--status-warning-soft)',
  },
  decision: {
    label: '关键决策',
    color: 'var(--accent-primary)',
    softBg: 'var(--accent-primary-soft)',
  },
  report: {
    label: '交接战报',
    color: 'var(--status-info)',
    softBg: 'var(--status-info-soft)',
  },
  alert: {
    label: '熔断告警',
    color: 'var(--status-danger)',
    softBg: 'var(--status-danger-soft)',
  },
};

export const WorkspaceDocsDrawer: React.FC<WorkspaceDocsDrawerProps> = ({
  open,
  activeTab,
  onChangeTab,
  onClose,
  activeRoom,
  agents,
  hub,
  planContent,
  onRefreshHub,
  onRefreshPlan,
  onDistill,
  onSaveWorkspaceDoc,
  onBroadcast,
  onClearPublicMessages,
  onDeletePublicMessage,
  onStartMissionWithPlan,
}) => {
  const [planDraft, setPlanDraft] = useState(planContent);
  const [planDistillSource, setPlanDistillSource] = useState<string | null>(null);
  const [rulesDraft, setRulesDraft] = useState(hub?.rulesContent ?? '');
  const [rulesDistillSource, setRulesDistillSource] = useState<string | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [customPath, setCustomPath] = useState('docs/spec.md');
  const [customDraft, setCustomDraft] = useState('');
  const [synthesizerId, setSynthesizerId] = useState<string>('');
  const [distillingTarget, setDistillingTarget] = useState<'plan' | 'rules' | 'custom' | null>(null);
  const [savingTarget, setSavingTarget] = useState<'plan' | 'rules' | 'custom' | null>(null);
  const [docError, setDocError] = useState<string | null>(null);

  // Merged public feed controls
  const [broadcastOpen, setBroadcastOpen] = useState(false);
  const [broadcastText, setBroadcastText] = useState('');
  const [broadcastPinned, setBroadcastPinned] = useState(false);
  const [sendingBroadcast, setSendingBroadcast] = useState(false);
  const [clearingFeed, setClearingFeed] = useState(false);
  const [deletingMsgId, setDeletingMsgId] = useState<string | null>(null);

  const eligibleSynthesizers = useMemo(
    () => agents.filter((a) => isAgentDiscussionSupported(a)),
    [agents],
  );

  const workspaceKey = hub?.workspacePath ?? '';
  const workspaceKeyRef = useRef(workspaceKey);

  useEffect(() => {
    workspaceKeyRef.current = workspaceKey;
    setPlanDistillSource(null);
    setRulesDistillSource(null);
    setCustomDraft('');
    setDocError(null);
  }, [workspaceKey]);

  useEffect(() => {
    if (planDistillSource === null) {
      setPlanDraft(planContent);
    }
  }, [planContent, planDistillSource, workspaceKey]);

  useEffect(() => {
    if (rulesDistillSource === null && hub) {
      setRulesDraft(hub.rulesContent);
    }
  }, [hub, rulesDistillSource, workspaceKey]);

  useEffect(() => {
    if (synthesizerId && eligibleSynthesizers.some((a) => a.id === synthesizerId)) return;
    const preferred =
      activeRoom?.participants.find((p) =>
        eligibleSynthesizers.some((a) => a.id === p.agentId),
      )?.agentId ?? eligibleSynthesizers[0]?.id ?? '';
    setSynthesizerId(preferred);
  }, [activeRoom, eligibleSynthesizers, synthesizerId]);

  if (!open) return null;

  const canDistill = Boolean(activeRoom && activeRoom.messages.length > 0 && synthesizerId);
  const planDirty = planDraft !== planContent;
  const rulesDirty = rulesDraft !== (hub?.rulesContent ?? '');
  const publicMessages = [...(hub?.publicMessages ?? [])].reverse();

  const handleDistill = async (target: 'plan' | 'rules' | 'custom') => {
    if (!activeRoom || !canDistill) return;
    const requestedWorkspace = workspaceKeyRef.current;
    setDocError(null);
    setDistillingTarget(target);
    try {
      const res = await onDistill(activeRoom.id, {
        target,
        customPath: target === 'custom' ? customPath.trim() : undefined,
        synthesizerAgentId: synthesizerId || undefined,
      });
      if (workspaceKeyRef.current !== requestedWorkspace) return;
      if (target === 'plan') {
        setPlanDistillSource(planContent);
        setPlanDraft(res.draftContent);
      } else if (target === 'rules') {
        setRulesDistillSource(hub?.rulesContent ?? '');
        setRulesDraft(res.draftContent);
      } else {
        setCustomDraft(res.draftContent);
      }
    } catch (err) {
      if (workspaceKeyRef.current === requestedWorkspace) {
        setDocError(err instanceof Error ? err.message : '生成沉淀草稿失败');
      }
    } finally {
      if (workspaceKeyRef.current === requestedWorkspace) {
        setDistillingTarget(null);
      }
    }
  };

  const handleSaveDoc = async (target: 'plan' | 'rules' | 'custom'): Promise<boolean> => {
    setDocError(null);
    setSavingTarget(target);
    try {
      const content =
        target === 'plan' ? planDraft : target === 'rules' ? rulesDraft : customDraft;
      await onSaveWorkspaceDoc({
        target,
        customPath: target === 'custom' ? customPath.trim() : undefined,
        content,
      });
      if (target === 'plan') setPlanDistillSource(null);
      if (target === 'rules') setRulesDistillSource(null);
      return true;
    } catch (err) {
      setDocError(err instanceof Error ? err.message : '保存文档失败');
      return false;
    } finally {
      setSavingTarget(null);
    }
  };

  const handleStartWithPlan = async () => {
    if (planDirty) {
      const saved = await handleSaveDoc('plan');
      if (!saved) return;
    }
    onStartMissionWithPlan(planDraft, '.agent-hub/public/plan.md');
  };

  const handleSendBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!broadcastText.trim() || sendingBroadcast) return;
    setSendingBroadcast(true);
    try {
      await onBroadcast(broadcastText.trim(), broadcastPinned);
      setBroadcastText('');
      setBroadcastPinned(false);
      setBroadcastOpen(false);
    } finally {
      setSendingBroadcast(false);
    }
  };

  const handleClearFeed = async (onlyCompletedRuns: boolean) => {
    setClearingFeed(true);
    try {
      await onClearPublicMessages({ keepPinned: onlyCompletedRuns, onlyCompletedRuns });
    } finally {
      setClearingFeed(false);
    }
  };

  const handleDeleteMessage = async (id: string) => {
    setDeletingMsgId(id);
    try {
      await onDeletePublicMessage(id);
    } finally {
      setDeletingMsgId(null);
    }
  };

  return (
    <aside className="flex h-full w-[380px] max-w-[90vw] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-sidebar)]">
      {/* 抽屉顶栏 */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <div className="flex items-center gap-1 rounded-[var(--radius-sm)] bg-[var(--bg-elevated)] p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => onChangeTab('plan')}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition ${
              activeTab === 'plan'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <FileText className="h-3 w-3" />
            <span>plan.md</span>
            {planDirty && <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-primary)]" />}
          </button>
          <button
            type="button"
            onClick={() => onChangeTab('rules')}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition ${
              activeTab === 'rules'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <ShieldCheck className="h-3 w-3" />
            <span>rules.md</span>
            {rulesDirty && <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-primary)]" />}
          </button>
          <button
            type="button"
            onClick={() => onChangeTab('feed')}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition ${
              activeTab === 'feed'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Megaphone className="h-3 w-3" />
            <span>战报</span>
            {publicMessages.length > 0 && (
              <span className="font-mono text-[10px] text-[var(--text-muted)]">
                {publicMessages.length}
              </span>
            )}
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              void onRefreshHub();
              void onRefreshPlan();
            }}
            title="刷新工作区文档与战报"
            className="rounded p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="收起抽屉"
            className="rounded p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* 错误提示 */}
      {docError && (
        <div className="border-b border-[var(--status-danger)]/30 bg-[var(--status-danger-soft)] px-3.5 py-2 text-[11px] text-[var(--status-danger)]">
          {docError}
        </div>
      )}

      {/* Tab 1: plan.md */}
      {activeTab === 'plan' && (
        <div className="flex min-h-0 flex-1 flex-col p-3.5">
          <div className="mb-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                .agent-hub/public/plan.md
              </span>
              <div className="w-36">
                <CustomSelect
                  ariaLabel="选择负责汇总的 AI"
                  value={synthesizerId}
                  onChange={setSynthesizerId}
                  className="py-0.5 text-[11px]"
                  options={
                    eligibleSynthesizers.length > 0
                      ? eligibleSynthesizers.map((a) => ({
                          value: a.id,
                          label: `汇总：${a.name}`,
                        }))
                      : [{ value: '', label: '无可用汇总 AI' }]
                  }
                />
              </div>
            </div>

            <button
              type="button"
              disabled={!canDistill || distillingTarget !== null}
              onClick={() => void handleDistill('plan')}
              className="flex w-full items-center justify-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--accent-primary)]/40 bg-[var(--accent-primary-soft)] px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {distillingTarget === 'plan' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>
                {distillingTarget === 'plan'
                  ? '正在从本场讨论沉淀技术方案…'
                  : '从本场讨论一键生成方案草稿'}
              </span>
            </button>

            {planDistillSource !== null && (
              <div className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)] px-2.5 py-1.5 text-[11px] text-[var(--status-warning)]">
                <span>已生成新方案草稿，请审阅后写入工作区</span>
                <button
                  type="button"
                  onClick={() => {
                    setPlanDraft(planDistillSource);
                    setPlanDistillSource(null);
                  }}
                  className="inline-flex shrink-0 items-center gap-0.5 font-medium underline hover:opacity-80"
                >
                  <RotateCcw className="h-3 w-3" />
                  还原
                </button>
              </div>
            )}
          </div>

          <textarea
            value={planDraft}
            onChange={(e) => setPlanDraft(e.target.value)}
            placeholder="这里存放当前工作区的技术方案与需求清单（.agent-hub/public/plan.md）。你可以从本场讨论一键沉淀，或直接编辑。"
            className="min-h-0 flex-1 resize-none rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] p-3 font-mono text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
          />

          <div className="mt-3 flex items-center justify-between gap-2">
            <button
              type="button"
              disabled={savingTarget !== null || !planDirty}
              onClick={() => void handleSaveDoc('plan')}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition hover:border-[var(--border-strong)] disabled:opacity-45"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{savingTarget === 'plan' ? '保存中…' : '写入 plan.md'}</span>
            </button>

            <button
              type="button"
              disabled={savingTarget !== null}
              onClick={() => void handleStartWithPlan()}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-3.5 py-1.5 text-xs font-medium text-white shadow-xs transition hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
            >
              <span>带方案去开工</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Tab 2: rules.md + 自定义 .md */}
      {activeTab === 'rules' && (
        <div className="flex min-h-0 flex-1 flex-col p-3.5">
          <div className="mb-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                .agent-hub/public/rules.md
              </span>
              <button
                type="button"
                onClick={() => setCustomOpen((v) => !v)}
                className="text-[11px] text-[var(--accent-primary)] hover:underline"
              >
                {customOpen ? '收起自定义路径' : '另存为工作区 .md…'}
              </button>
            </div>

            <button
              type="button"
              disabled={!canDistill || distillingTarget !== null}
              onClick={() => void handleDistill('rules')}
              className="flex w-full items-center justify-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--accent-primary)]/40 bg-[var(--accent-primary-soft)] px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {distillingTarget === 'rules' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>
                {distillingTarget === 'rules'
                  ? '正在提炼项目统一规范…'
                  : '从本场讨论一键提炼统一规范'}
              </span>
            </button>

            {rulesDistillSource !== null && (
              <div className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)] px-2.5 py-1.5 text-[11px] text-[var(--status-warning)]">
                <span>已生成新规范草稿，确认后保存</span>
                <button
                  type="button"
                  onClick={() => {
                    setRulesDraft(rulesDistillSource);
                    setRulesDistillSource(null);
                  }}
                  className="inline-flex shrink-0 items-center gap-0.5 font-medium underline hover:opacity-80"
                >
                  <RotateCcw className="h-3 w-3" />
                  还原
                </button>
              </div>
            )}
          </div>

          <textarea
            value={rulesDraft}
            onChange={(e) => setRulesDraft(e.target.value)}
            placeholder="填写项目开发规范、架构红线与验收约定（所有正式流水线 Agent 都会遵守此文件）…"
            className="min-h-0 flex-1 resize-none rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] p-3 font-mono text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
          />

          <div className="mt-2.5 flex justify-end">
            <button
              type="button"
              disabled={savingTarget !== null || !rulesDirty}
              onClick={() => void handleSaveDoc('rules')}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-3.5 py-1.5 text-xs font-medium text-white shadow-xs transition hover:bg-[var(--accent-primary-hover)] disabled:opacity-45"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{savingTarget === 'rules' ? '保存中…' : '保存 rules.md'}</span>
            </button>
          </div>

          {/* 另存为自定义工作区 .md */}
          {customOpen && (
            <div className="mt-3 space-y-2 border-t border-[var(--border-subtle)] pt-3">
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={customPath}
                  onChange={(e) => setCustomPath(e.target.value)}
                  placeholder="例如 docs/spec.md"
                  className="min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
                <button
                  type="button"
                  disabled={!canDistill || !customPath.trim() || distillingTarget !== null}
                  onClick={() => void handleDistill('custom')}
                  className="shrink-0 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] hover:border-[var(--border-strong)] disabled:opacity-45"
                >
                  {distillingTarget === 'custom' ? '生成中…' : '沉淀草稿'}
                </button>
              </div>
              <textarea
                rows={4}
                value={customDraft}
                onChange={(e) => setCustomDraft(e.target.value)}
                placeholder="自定义 Markdown 文档正文…"
                className="w-full resize-none rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={!customPath.trim() || !customDraft.trim() || savingTarget !== null}
                  onClick={() => void handleSaveDoc('custom')}
                  className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--accent-primary)]/45 bg-[var(--accent-primary-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent-primary)] disabled:opacity-45"
                >
                  <Save className="h-3 w-3" />
                  <span>{savingTarget === 'custom' ? '写入中…' : `写入 ${customPath || '文档'}`}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab 3: 合并进来的流水线战报（原公共区广场） */}
      {activeTab === 'feed' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2 text-[11px]">
            <button
              type="button"
              onClick={() => setBroadcastOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2 py-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <Megaphone className="h-3 w-3" />
              <span>{broadcastOpen ? '收起广播' : '发全局广播'}</span>
            </button>

            {publicMessages.length > 0 && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={clearingFeed}
                  onClick={() => void handleClearFeed(true)}
                  className="rounded px-2 py-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-45"
                >
                  清已结束
                </button>
                <button
                  type="button"
                  disabled={clearingFeed}
                  onClick={() => void handleClearFeed(false)}
                  className="rounded px-2 py-1 text-[var(--status-danger)] transition hover:bg-[var(--status-danger-soft)] disabled:opacity-45"
                >
                  清空
                </button>
              </div>
            )}
          </div>

          {broadcastOpen && (
            <form
              onSubmit={(e) => void handleSendBroadcast(e)}
              className="space-y-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 p-3"
            >
              <textarea
                rows={2}
                value={broadcastText}
                onChange={(e) => setBroadcastText(e.target.value)}
                placeholder="向所有正式流水线 Agent 广播全局约束或通知…"
                className="w-full resize-none rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
              <div className="flex items-center justify-between text-[11px]">
                <label className="flex cursor-pointer items-center gap-1.5 text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    checked={broadcastPinned}
                    onChange={(e) => setBroadcastPinned(e.target.checked)}
                    className="accent-[var(--accent-primary)]"
                  />
                  置顶
                </label>
                <button
                  type="button"
                  disabled={!broadcastText.trim() || sendingBroadcast}
                  onClick={(e) => void handleSendBroadcast(e)}
                  className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-45"
                >
                  <Send className="h-3 w-3" />
                  <span>{sendingBroadcast ? '发送中…' : '发送广播'}</span>
                </button>
              </div>
            </form>
          )}

          <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3.5">
            {publicMessages.length === 0 ? (
              <div className="rounded-[var(--radius-md)] border border-dashed border-[var(--border-default)] px-4 py-8 text-center text-xs text-[var(--text-muted)]">
                暂无正式流水线战报。流水线执行过程中的汇报与人类全局广播会汇总在这里，与圆桌闲聊完全隔离。
              </div>
            ) : (
              publicMessages.map((msg) => {
                const visual = getAgentVisual(msg.authorId, agents);
                const kindMeta = KIND_META[msg.kind] ?? KIND_META.report;
                return (
                  <div
                    key={msg.id}
                    className={`group rounded-[var(--radius-md)] border p-3 text-xs ${
                      msg.pinned
                        ? 'border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)]/30'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <AgentAvatar agentId={msg.authorId} agents={agents} size="xs" />
                        <span className="truncate font-semibold text-[var(--text-primary)]">
                          {msg.authorName || visual.label}
                        </span>
                        <span
                          className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.2 text-[10px] font-medium"
                          style={{ backgroundColor: kindMeta.softBg, color: kindMeta.color }}
                        >
                          {msg.kind === 'alert' && <BellRing className="h-2.5 w-2.5" />}
                          {msg.kind === 'decision' && <BookmarkCheck className="h-2.5 w-2.5" />}
                          {kindMeta.label}
                        </span>
                        {msg.pinned && (
                          <Pin className="h-3 w-3 shrink-0 text-[var(--status-warning)]" />
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                          {formatTime(msg.timestamp)}
                        </span>
                        <button
                          type="button"
                          disabled={deletingMsgId === msg.id}
                          onClick={() => void handleDeleteMessage(msg.id)}
                          title="删除此条战报"
                          className="rounded p-0.5 text-[var(--text-disabled)] opacity-0 transition hover:text-[var(--status-danger)] group-hover:opacity-100"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                    <div className="mt-2 whitespace-pre-wrap text-[12px] leading-relaxed text-[var(--text-secondary)]">
                      {msg.content}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </aside>
  );
};
