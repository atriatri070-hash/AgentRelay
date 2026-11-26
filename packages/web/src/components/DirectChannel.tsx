import React from 'react';
import {
  ArrowRight,
  MessageSquareCode,
  RefreshCw,
  ShieldAlert,
  Users,
} from 'lucide-react';
import type {
  AgentConfig,
  DirectChannelSummary,
  DirectMessage,
} from '@agent-relay/shared';
import {
  extractChannelLabel,
  formatTime,
  getAgentVisual,
} from '../utils/agentStyle';

interface DirectChannelProps {
  channels: DirectChannelSummary[];
  activeChannelId: string | null;
  messages: DirectMessage[];
  agents: AgentConfig[];
  onSelectChannel: (channelId: string) => void;
  onRefreshChannel: (channelId: string) => Promise<void>;
}

const ROLE_TAG_META: Record<
  NonNullable<DirectMessage['roleTag']>,
  { label: string; color: string; softBg: string }
> = {
  diplomat: {
    label: '外交官',
    color: 'var(--agent-antigravity)',
    softBg: 'var(--agent-antigravity-soft)',
  },
  counterpart: {
    label: '对手方',
    color: 'var(--agent-codex)',
    softBg: 'var(--agent-codex-soft)',
  },
  reviewer: {
    label: '审查者',
    color: 'var(--status-info)',
    softBg: 'var(--status-info-soft)',
  },
  coder: {
    label: '编码者',
    color: 'var(--agent-claude)',
    softBg: 'var(--agent-claude-soft)',
  },
  human: {
    label: '人类',
    color: 'var(--status-warning)',
    softBg: 'var(--status-warning-soft)',
  },
};

export const DirectChannel: React.FC<DirectChannelProps> = ({
  channels,
  activeChannelId,
  messages,
  agents,
  onSelectChannel,
  onRefreshChannel,
}) => {
  const activeChannel =
    channels.find((c) => c.channelId === activeChannelId) ?? channels[0] ?? null;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* 顶栏与频道切换 */}
      <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <MessageSquareCode className="h-4 w-4 text-[var(--accent-primary)]" />
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                @ 私聊 / 外交官对线区
              </h2>
              <p className="text-[11px] text-[var(--text-muted)]">
                记录双 Agent 点对点审查与外交官纠偏轨迹（自动拦截泛泛安全空话，逼出可执行代码）
              </p>
            </div>
          </div>

          {activeChannel && (
            <button
              type="button"
              onClick={() => void onRefreshChannel(activeChannel.channelId)}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              刷新频道
            </button>
          )}
        </div>

        {/* 频道 Tab 切换栏 */}
        {channels.length > 0 && (
          <div className="mt-3 flex items-center gap-2 overflow-x-auto pb-1">
            {channels.map((ch) => {
              const selected = activeChannel?.channelId === ch.channelId;
              return (
                <button
                  key={ch.channelId}
                  type="button"
                  onClick={() => onSelectChannel(ch.channelId)}
                  className={`flex shrink-0 items-center gap-2 rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs transition ${
                    selected
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] font-medium text-[var(--text-primary)]'
                      : 'border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <Users className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span>{extractChannelLabel(ch.channelId, agents)}</span>
                  <span className="rounded bg-[var(--bg-canvas)]/60 px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                    {ch.messageCount}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* 对线聊天流 */}
      <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
        {!activeChannel ? (
          <div className="flex h-full flex-col items-center justify-center py-12 text-center text-xs text-[var(--text-muted)]">
            <MessageSquareCode className="mb-2 h-8 w-8 opacity-40" />
            <p className="font-medium text-[var(--text-secondary)]">暂无双人私聊 / 对线记录</p>
            <p className="mt-1 max-w-md">
              当流水线进入「外交官对线（negotiate）」或「代码审查（review）」节点时，双方的点对点交锋记录会实时出现在这里。
            </p>
          </div>
        ) : messages.length === 0 ? (
          <div className="py-12 text-center text-xs text-[var(--text-muted)]">
            该频道暂无消息，等待双 Agent 发言...
          </div>
        ) : (
          messages.map((msg) => (
            <DirectMessageBubble key={msg.id} message={msg} agents={agents} />
          ))
        )}
      </div>
    </div>
  );
};

const DirectMessageBubble: React.FC<{
  message: DirectMessage;
  agents: AgentConfig[];
}> = ({ message, agents }) => {
  const fromVis = getAgentVisual(message.fromAgentId, agents);
  const toVis = getAgentVisual(message.toAgentId, agents);
  const roleMeta = message.roleTag ? ROLE_TAG_META[message.roleTag] : null;

  return (
    <div
      className={`rounded-[var(--radius-md)] border p-4 transition ${
        message.redirected
          ? 'border-[var(--status-warning)]/60 bg-[var(--status-warning-soft)]/30'
          : 'border-[var(--border-default)] bg-[var(--bg-surface)]'
      }`}
      style={{ borderLeftWidth: '3px', borderLeftColor: fromVis.color }}
    >
      {/* 外交官拦截纠偏高亮提示 */}
      {message.redirected && (
        <div className="mb-2.5 flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--status-warning)]/50 bg-[var(--status-warning-soft)] px-2.5 py-1.5 text-xs font-semibold text-[var(--status-warning)]">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          外交官已拦截空话并纠偏
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="flex h-5 w-5 items-center justify-center rounded text-[10px] font-bold text-white"
            style={{ backgroundColor: fromVis.color }}
          >
            {fromVis.short}
          </span>
          <span className="text-xs font-semibold text-[var(--text-primary)]">
            {fromVis.label}
          </span>

          {roleMeta && (
            <span
              className="rounded px-1.5 py-0.5 text-[10px] font-medium"
              style={{ backgroundColor: roleMeta.softBg, color: roleMeta.color }}
            >
              {roleMeta.label}
            </span>
          )}

          <ArrowRight className="h-3 w-3 text-[var(--text-muted)]" />

          <span className="text-xs text-[var(--text-secondary)]">@{toVis.label}</span>

          {typeof message.round === 'number' && (
            <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
              第 {message.round} 轮
            </span>
          )}
        </div>

        <span className="font-mono text-[10px] text-[var(--text-muted)]">
          {formatTime(message.timestamp)}
        </span>
      </div>

      <div className="mt-2.5 whitespace-pre-wrap text-xs leading-relaxed text-[var(--text-primary)]">
        {message.content}
      </div>
    </div>
  );
};
