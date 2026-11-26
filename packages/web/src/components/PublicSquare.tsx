import React, { useEffect, useMemo, useState } from 'react';
import {
  BellRing,
  BookmarkCheck,
  ChevronDown,
  ChevronRight,
  Coins,
  FileText,
  Hash,
  Megaphone,
  Pin,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
} from 'lucide-react';
import type { AgentConfig, HubOverview, PublicMessage } from '@agent-relay/shared';
import { formatTime, getAgentVisual } from '../utils/agentStyle';

interface PublicSquareProps {
  hub: HubOverview | null;
  agents: AgentConfig[];
  onRefreshHub: () => Promise<void>;
  onSaveRules: (content: string) => Promise<void>;
  onBroadcast: (content: string, pin?: boolean) => Promise<PublicMessage>;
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
}) => {
  const [rulesDraft, setRulesDraft] = useState(hub?.rulesContent ?? '');
  const [savingRules, setSavingRules] = useState(false);
  const [topPanelOpen, setTopPanelOpen] = useState(true);
  const [broadcastInput, setBroadcastInput] = useState('');
  const [pinBroadcast, setPinBroadcast] = useState(false);
  const [sending, setSending] = useState(false);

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

  // 估算省 Token 比例：未读增量 vs 全量历史
  const tokenSavingStats = useMemo(() => {
    const msgs = hub?.publicMessages ?? [];
    if (msgs.length === 0) {
      return { savedPct: 100, avgUnread: 0, total: 0 };
    }
    const watermarkEntries = Object.values(hub?.watermarks ?? {});
    const avgWatermark =
      watermarkEntries.length > 0
        ? watermarkEntries.reduce((acc, v) => acc + v, 0) / watermarkEntries.length
        : 0;
    const avgUnread = Math.max(0, Math.round(totalSeq - avgWatermark));
    const savedPct = totalSeq > 0 ? Math.max(0, Math.min(99, Math.round((1 - avgUnread / totalSeq) * 100))) : 100;
    return { savedPct, avgUnread, total: msgs.length };
  }, [hub?.publicMessages, hub?.watermarks, totalSeq]);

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

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* 顶栏 */}
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
        <div className="flex items-center gap-2.5">
          <Hash className="h-4 w-4 text-[var(--accent-primary)]" />
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              公共区广场（省 Token 共享黑板）
            </h2>
            <p className="text-[11px] text-[var(--text-muted)]">
              所有 Agent 仅注入 <code className="text-[var(--text-secondary)]">INDEX.md</code> 轻索引 + 水位线增量消息，零全量重传浪费
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTopPanelOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {topPanelOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            共识与游标面板
          </button>
          <button
            type="button"
            onClick={() => void onRefreshHub()}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            刷新
          </button>
        </div>
      </div>

      {/* 顶部可编辑置顶共识 rules.md + 轻索引 INDEX.md + Token 节省与游标面板 */}
      {topPanelOpen && (
        <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 px-5 py-3.5">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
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

                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--status-success-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--status-success)]">
                    <Coins className="h-3 w-3" />
                    增量游标节省约 {tokenSavingStats.savedPct}% 上下文 Token
                  </span>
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
      <div className="flex-1 space-y-2.5 overflow-y-auto px-5 py-4">
        {sortedMessages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center py-10 text-center text-xs text-[var(--text-muted)]">
            <Megaphone className="mb-2 h-8 w-8 opacity-40" />
            <p>公共区暂无战报或广播消息</p>
            <p className="mt-1">可以在下方发送一条全局置顶广播，或发起协同任务由 Agent 自动汇报。</p>
          </div>
        ) : (
          sortedMessages.map((msg) => (
            <PublicMessageCard key={msg.id} message={msg} agents={agents} />
          ))
        )}
      </div>

      {/* 底部全局广播输入框 */}
      <form
        onSubmit={handleSendBroadcast}
        className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3"
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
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
}> = ({ message, agents }) => {
  const visual = getAgentVisual(message.authorId, agents);
  const kindMeta = KIND_META[message.kind] ?? KIND_META.report;

  return (
    <div
      className={`rounded-[var(--radius-md)] border p-3.5 transition ${
        message.pinned
          ? 'border-[var(--status-warning)]/50 bg-[var(--status-warning-soft)]/35'
          : 'border-[var(--border-default)] bg-[var(--bg-surface)]'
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
          {message.pinned && (
            <span className="inline-flex items-center gap-1 rounded bg-[var(--status-warning-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--status-warning)]">
              <Pin className="h-2.5 w-2.5" />
              置顶
            </span>
          )}
        </div>

        <span className="font-mono text-[10px] text-[var(--text-muted)]">
          {formatTime(message.timestamp)}
        </span>
      </div>

      <div className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-[var(--text-primary)]">
        {message.content}
      </div>
    </div>
  );
};
