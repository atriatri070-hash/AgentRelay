import React, { useEffect, useMemo, useState } from 'react';
import {
  BellRing,
  BookmarkCheck,
  ChevronDown,
  ChevronRight,
  FileText,
  Hash,
  Megaphone,
  Pin,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { AgentConfig, HubOverview, PublicMessage } from '@agent-relay/shared';
import { formatTime, getAgentVisual } from '../utils/agentStyle';

interface PublicSquareProps {
  hub: HubOverview | null;
  agents: AgentConfig[];
  onRefreshHub: () => Promise<void>;
  onSaveRules: (content: string) => Promise<void>;
  onBroadcast: (content: string, pin?: boolean) => Promise<PublicMessage>;
  onClearPublicMessages: (options?: {
    keepPinned?: boolean;
    onlyCompletedRuns?: boolean;
  }) => Promise<{ removedCount: number; remainingCount: number }>;
  onDeletePublicMessage: (id: string) => Promise<void>;
}

const KIND_META: Record<
  PublicMessage['kind'],
  { label: string; color: string; softBg: string }
> = {
  broadcast: {
    label: '人类广播',
    color: 'var(--status-warning)',
    softBg: 'var(--status-warning-soft)',
  },
  report: {
    label: 'Agent 战报',
    color: 'var(--status-info)',
    softBg: 'var(--status-info-soft)',
  },
  decision: {
    label: '共识决策',
    color: 'var(--status-success)',
    softBg: 'var(--status-success-soft)',
  },
  alert: {
    label: '系统提醒',
    color: 'var(--status-danger)',
    softBg: 'var(--status-danger-soft)',
  },
};

export const PublicSquare: React.FC<PublicSquareProps> = ({
  hub,
  agents,
  onRefreshHub,
  onSaveRules,
  onBroadcast,
  onClearPublicMessages,
  onDeletePublicMessage,
}) => {
  const [rulesDraft, setRulesDraft] = useState(hub?.rulesContent ?? '');
  const [savingRules, setSavingRules] = useState(false);
  const [topPanelOpen, setTopPanelOpen] = useState(false);
  const [broadcastInput, setBroadcastInput] = useState('');
  const [pinBroadcast, setPinBroadcast] = useState(false);
  const [sending, setSending] = useState(false);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [keepPinnedOnClear, setKeepPinnedOnClear] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [deletingMessageId, setDeletingMessageId] = useState<string | null>(null);

  useEffect(() => {
    setRulesDraft(hub?.rulesContent ?? '');
  }, [hub?.rulesContent]);

  const rulesDirty = rulesDraft !== (hub?.rulesContent ?? '');

  const indexLineCount = useMemo(() => {
    if (!hub?.indexContent) return 0;
    return hub.indexContent.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
  }, [hub?.indexContent]);

  const totalSeq = useMemo(() => {
    if (!hub?.publicMessages.length) return 0;
    return Math.max(...hub.publicMessages.map((m) => m.seq));
  }, [hub?.publicMessages]);

  const handleSaveRules = async () => {
    setSavingRules(true);
    try {
      await onSaveRules(rulesDraft);
    } finally {
      setSavingRules(false);
    }
  };

  const handleSendBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!broadcastInput.trim()) return;
    setSending(true);
    try {
      await onBroadcast(broadcastInput.trim(), pinBroadcast);
      setBroadcastInput('');
      setPinBroadcast(false);
    } finally {
      setSending(false);
    }
  };

  const sortedMessages = useMemo(() => {
    const msgs = [...(hub?.publicMessages ?? [])];
    return msgs.sort((a, b) => a.seq - b.seq);
  }, [hub?.publicMessages]);

  const pinnedCount = useMemo(
    () => sortedMessages.filter((m) => m.pinned).length,
    [sortedMessages],
  );
  const runMessageCount = useMemo(
    () => sortedMessages.filter((m) => Boolean(m.runId)).length,
    [sortedMessages],
  );

  const handleClear = async (onlyCompletedRuns: boolean) => {
    setClearing(true);
    try {
      await onClearPublicMessages({
        keepPinned: keepPinnedOnClear,
        onlyCompletedRuns,
      });
      setClearConfirmOpen(false);
    } finally {
      setClearing(false);
    }
  };

  const handleDeleteOne = async (id: string) => {
    setDeletingMessageId(id);
    try {
      await onDeletePublicMessage(id);
    } finally {
      setDeletingMessageId((prev) => (prev === id ? null : prev));
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* 顶栏 */}
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-6 py-4">
        <div className="flex items-center gap-2.5">
          <Hash className="h-4 w-4 text-[var(--accent-primary)]" />
          <h2 className="text-base font-semibold tracking-tight text-[var(--text-primary)]">
            公共广场
          </h2>
          {sortedMessages.length > 0 && (
            <span className="rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-muted)]">
              {sortedMessages.length}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={sortedMessages.length === 0 || clearing}
            onClick={() => setClearConfirmOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--status-danger)]/50 hover:text-[var(--status-danger)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
            清空广场
          </button>
          <button
            type="button"
            onClick={() => setTopPanelOpen((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs transition ${
              topPanelOpen
                ? 'border-[var(--accent-primary)]/40 bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {topPanelOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            规则与游标
            {rulesDirty && <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-warning)]" />}
          </button>
          <button
            type="button"
            onClick={() => void onRefreshHub()}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            刷新
          </button>
        </div>
      </div>

      {/* 内联清空确认条 */}
      {clearConfirmOpen && sortedMessages.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)]/50 px-5 py-2.5 text-xs">
          <div className="space-y-0.5">
            <div className="font-medium text-[var(--text-primary)]">
              清理公共区消息流（当前共 {sortedMessages.length} 条
              {pinnedCount > 0 ? `，含 ${pinnedCount} 条置顶` : ''}）
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              仅清理广场消息（<code className="font-mono">feed.jsonl</code>），不会删除置顶共识 <code className="font-mono">rules.md</code>、历史运行记录与 <code className="font-mono">.agent-hub/runs/</code> 交接原文。
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {pinnedCount > 0 && (
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text-primary)]">
                <input
                  type="checkbox"
                  checked={keepPinnedOnClear}
                  onChange={(e) => setKeepPinnedOnClear(e.target.checked)}
                  className="accent-[var(--accent-primary)]"
                />
                保留置顶广播
              </label>
            )}
            {runMessageCount > 0 && (
              <button
                type="button"
                disabled={clearing}
                onClick={() => void handleClear(true)}
                className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition hover:border-[var(--accent-primary)] disabled:opacity-50"
              >
                {clearing ? '清理中…' : '仅清已结束任务'}
              </button>
            )}
            <button
              type="button"
              disabled={clearing}
              onClick={() => void handleClear(false)}
              className="rounded-[var(--radius-sm)] bg-[var(--status-danger)] px-2.5 py-1 text-[11px] font-medium text-white transition hover:opacity-90 disabled:opacity-50"
            >
              {clearing ? '清理中…' : '清空全部'}
            </button>
            <button
              type="button"
              disabled={clearing}
              onClick={() => setClearConfirmOpen(false)}
              className="rounded-[var(--radius-sm)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* 主内容统一滚动区：顶部规则面板 + 公共区消息流 */}
      <div className="min-h-0 flex-1 overflow-y-auto">
      {/* 顶部可编辑置顶共识 rules.md + 轻索引 INDEX.md + Token 节省与游标面板 */}
      {topPanelOpen && (
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 px-5 py-3.5">
          <div className="grid grid-cols-1 gap-4 @3xl:grid-cols-2">
            {/* 左：置顶项目共识 rules.md */}
            <div className="flex flex-col rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-elevated)] p-3">
              <div className="mb-2 flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                  <ShieldCheck className="h-3.5 w-3.5 text-[var(--status-warning)]" />
                  置顶项目共识 (<code className="font-mono text-[11px]">rules.md</code>)
                  {rulesDirty && (
                    <span className="rounded bg-[var(--status-warning-soft)] px-1.5 py-0.5 text-[10px] text-[var(--status-warning)]">
                      未保存
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={!rulesDirty || savingRules}
                  onClick={() => void handleSaveRules()}
                  className="inline-flex items-center gap-1 rounded bg-[var(--accent-primary)] px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
                >
                  <Save className="h-3 w-3" />
                  {savingRules ? '保存中' : '保存共识'}
                </button>
              </div>
              <textarea
                rows={5}
                value={rulesDraft}
                onChange={(e) => setRulesDraft(e.target.value)}
                placeholder="在此填写项目全局红线、架构约定或编码规范，所有 Agent 唤醒时都会遵守..."
                className="flex-1 resize-none rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
              />
            </div>

            {/* 右：轻索引 INDEX.md + Token 节省指示 + Watermark 游标 */}
            <div className="flex flex-col justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-elevated)] p-3">
              <div>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                    <FileText className="h-3.5 w-3.5 text-[var(--status-info)]" />
                    轻索引 (<code className="font-mono text-[11px]">INDEX.md</code>)
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                        indexLineCount <= 30
                          ? 'bg-[var(--status-success-soft)] text-[var(--status-success)]'
                          : 'bg-[var(--status-warning-soft)] text-[var(--status-warning)]'
                      }`}
                    >
                      {indexLineCount} / 30 行
                    </span>
                  </div>
                </div>

                <pre className="max-h-24 overflow-auto whitespace-pre-wrap rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-code)] p-2 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  {hub?.indexContent?.trim() || '（尚未生成 INDEX.md，切换/初始化工作区或运行任务后自动生成）'}
                </pre>
              </div>

              {/* 各 Agent 已读游标 (Watermarks) */}
              <div>
                <div className="mb-1.5 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                  <span>各 Agent 已读游标（Watermark）</span>
                  <span className="font-mono">当前最新 seq: #{totalSeq}</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {agents.map((ag) => {
                    const vis = getAgentVisual(ag.id, agents);
                    const wm = hub?.watermarks?.[ag.id] ?? 0;
                    const unread = Math.max(0, totalSeq - wm);
                    return (
                      <div
                        key={ag.id}
                        className="flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 text-[11px]"
                      >
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: vis.color }}
                        />
                        <span className="text-[var(--text-secondary)]">{ag.name}</span>
                        <span className="font-mono text-[var(--text-primary)]">#{wm}</span>
                        {unread > 0 ? (
                          <span className="rounded bg-[var(--status-warning-soft)] px-1 text-[10px] text-[var(--status-warning)]">
                            +{unread} 未读
                          </span>
                        ) : (
                          <span className="text-[10px] text-[var(--status-success)]">已同步</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 中间公共区战报与广播流 */}
      <div className="space-y-2.5 px-5 py-4">
        {sortedMessages.length === 0 ? (
          <div className="flex min-h-[240px] flex-col items-center justify-center py-10 text-center text-xs text-[var(--text-muted)]">
            <Megaphone className="mb-2 h-8 w-8 opacity-40" />
            <p>公共区暂无战报或广播消息</p>
            <p className="mt-1">可以在下方发送一条全局置顶广播，或发起协同任务由 Agent 自动汇报。</p>
          </div>
        ) : (
          sortedMessages.map((msg) => (
            <PublicMessageCard
              key={msg.id}
              message={msg}
              agents={agents}
              deleting={deletingMessageId === msg.id}
              onDelete={() => void handleDeleteOne(msg.id)}
            />
          ))
        )}
      </div>
      </div>

      {/* 底部全局广播输入框 */}
      <form
        onSubmit={handleSendBroadcast}
        className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3"
      >
        <div className="flex flex-col gap-2 @lg:flex-row @lg:items-center">
          <input
            type="text"
            value={broadcastInput}
            onChange={(e) => setBroadcastInput(e.target.value)}
            placeholder="向所有 Agent 发送全局广播指令（下次唤醒时作为增量上下文注入）..."
            className="flex-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-3.5 py-2 text-xs text-[var(--text-primary)] outline-none placeholder:text-[var(--text-disabled)] focus:border-[var(--border-focus)]"
          />

          <div className="flex items-center justify-between gap-3 sm:justify-end">
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={pinBroadcast}
                onChange={(e) => setPinBroadcast(e.target.checked)}
                className="accent-[var(--accent-primary)]"
              />
              <Pin className="h-3.5 w-3.5 text-[var(--status-warning)]" />
              置顶发送
            </label>

            <button
              type="submit"
              disabled={sending || !broadcastInput.trim()}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-4 py-2 text-xs font-medium text-white transition hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
              发送广播
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};

const PublicMessageCard: React.FC<{
  message: PublicMessage;
  agents: AgentConfig[];
  deleting?: boolean;
  onDelete: () => void;
}> = ({ message, agents, deleting, onDelete }) => {
  const visual = getAgentVisual(message.authorId, agents);
  const kindMeta = KIND_META[message.kind] ?? KIND_META.report;

  return (
    <div
      className={`group rounded-[var(--radius-md)] border p-4 shadow-[var(--shadow-card)] transition ${
        message.pinned
          ? 'border-[var(--status-warning)]/45 bg-[var(--status-warning-soft)]/30'
          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="font-mono text-[11px] text-[var(--text-muted)]">
            #{message.seq}
          </span>
          <span
            className="flex h-5 w-5 items-center justify-center rounded text-[10px] font-bold text-white"
            style={{ backgroundColor: visual.color }}
          >
            {visual.short}
          </span>
          <span className="text-xs font-semibold text-[var(--text-primary)]">
            {message.authorName || visual.label}
          </span>
          <span
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium"
            style={{ backgroundColor: kindMeta.softBg, color: kindMeta.color }}
          >
            {message.kind === 'alert' && <BellRing className="h-2.5 w-2.5" />}
            {message.kind === 'decision' && <BookmarkCheck className="h-2.5 w-2.5" />}
            {kindMeta.label}
          </span>
          {message.runId && (
            <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
              {message.runId}
            </span>
          )}
          {message.pinned && (
            <span className="inline-flex items-center gap-1 rounded bg-[var(--status-warning-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--status-warning)]">
              <Pin className="h-2.5 w-2.5" />
              置顶
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span className="font-mono text-[10px] text-[var(--text-muted)]">
            {formatTime(message.timestamp)}
          </span>
          <button
            type="button"
            disabled={deleting}
            onClick={onDelete}
            title="删除此条公共区消息"
            aria-label="删除此条公共区消息"
            className="rounded p-1 text-[var(--text-muted)] opacity-60 transition hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] hover:opacity-100 group-hover:opacity-100 disabled:opacity-30"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      <div className="mt-2.5 whitespace-pre-wrap text-[13px] leading-relaxed text-[var(--text-primary)]">
        {message.content}
      </div>
    </div>
  );
};
