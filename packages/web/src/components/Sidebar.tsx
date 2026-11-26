import React, { useState } from 'react';
import {
  Activity,
  Bot,
  FolderGit2,
  Hash,
  MessageSquareCode,
  PanelRight,
  Plug,
  Power,
  Radio,
  RefreshCw,
  Stethoscope,
  TerminalSquare,
  Bell,
  BellOff,
} from 'lucide-react';
import type {
  AgentConfig,
  DirectChannelSummary,
  DoctorReport,
  RunRecord,
  StandbyWorkerInfo,
  WorkspaceInfo,
} from '@agent-relay/shared';
import type { ActiveNavSection, WsConnectionStatus } from '../hooks/useRelayStore';
import { extractChannelLabel } from '../utils/agentStyle';

interface SidebarProps {
  workspace: WorkspaceInfo | null;
  onOpenWorkspaceModal: () => void;
  navSection: ActiveNavSection;
  onSelectNav: (section: ActiveNavSection) => void;
  activeRun: RunRecord | null;
  publicMessageCount: number;
  directChannels: DirectChannelSummary[];
  activeDirectChannelId: string | null;
  onSelectDirectChannel: (channelId: string) => void;
  agents: AgentConfig[];
  standbyWorkers: StandbyWorkerInfo[];
  doctorReport: DoctorReport | null;
  wsStatus: WsConnectionStatus;
  onReconnectWs: () => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  hasActiveRuns: boolean;
  shuttingDown?: boolean;
  onShutdownServer: () => Promise<void> | void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  workspace,
  onOpenWorkspaceModal,
  navSection,
  onSelectNav,
  activeRun,
  publicMessageCount,
  directChannels,
  activeDirectChannelId,
  onSelectDirectChannel,
  agents,
  standbyWorkers,
  doctorReport,
  wsStatus,
  onReconnectWs,
  inspectorOpen,
  onToggleInspector,
  hasActiveRuns,
  shuttingDown = false,
  onShutdownServer,
}) => {
  const [confirmingShutdown, setConfirmingShutdown] = useState(false);
  const [notifPermission, setNotifPermission] = useState<NotificationPermission>(
    typeof window !== 'undefined' && 'Notification' in window
      ? window.Notification.permission
      : 'default',
  );

  const requestDesktopNotification = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    const result = await window.Notification.requestPermission();
    setNotifPermission(result);
  };

  const readyAgents = doctorReport?.checks.filter((c) => c.status === 'ready').length ?? 0;
  const totalChecks = doctorReport?.checks.length ?? 0;
  const isRunLive =
    activeRun?.status === 'running' || activeRun?.status === 'waiting_human';

  const wsBadge =
    wsStatus === 'connected'
      ? { color: 'var(--status-success)', label: 'WS 实时已连接' }
      : wsStatus === 'connecting'
        ? { color: 'var(--status-warning)', label: 'WS 重连中...' }
        : { color: 'var(--status-danger)', label: 'WS 已断开' };

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none">
      {/* 品牌控制塔顶栏 */}
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] ring-1 ring-[var(--accent-primary)]/30">
            <Radio className="h-4 w-4" />
          </div>
          <div>
            <div className="flex items-center gap-1.5 text-sm font-semibold tracking-tight text-[var(--text-primary)]">
              AgentRelay
              <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--text-muted)]">
                v0.1
              </span>
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">多 AI 协作控制塔</div>
          </div>
        </div>
        <button
          type="button"
          onClick={onToggleInspector}
          title={inspectorOpen ? '收起右侧检查器' : '展开右侧检查器'}
          className={`rounded-md p-1.5 transition ${
            inspectorOpen
              ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
              : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
          }`}
        >
          <PanelRight className="h-4 w-4" />
        </button>
      </div>

      {/* 工作区路径卡片 */}
      <div className="px-3 pt-3">
        <button
          type="button"
          onClick={onOpenWorkspaceModal}
          className="group w-full rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 text-left transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]"
        >
          <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
            <span className="flex items-center gap-1.5 font-medium">
              <FolderGit2 className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
              当前目标工作区
            </span>
            <span className="rounded bg-[var(--bg-active)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] opacity-80 group-hover:opacity-100">
              切换
            </span>
          </div>
          <div
            className="mt-1.5 truncate font-mono text-xs text-[var(--text-primary)]"
            title={workspace?.currentPath || '未选择工作区'}
          >
            {workspace?.currentPath || '加载中...'}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px]">
            {workspace?.isGitRepo ? (
              <span className="rounded bg-[var(--status-info-soft)] px-1.5 py-0.5 font-mono text-[var(--status-info)]">
                git:{workspace.gitBranch || 'HEAD'}
              </span>
            ) : (
              <span className="rounded bg-[var(--status-neutral-soft)] px-1.5 py-0.5 text-[var(--text-muted)]">
                非 Git 仓库
              </span>
            )}
            <span
              className={`rounded px-1.5 py-0.5 ${
                workspace?.hubInitialized
                  ? 'bg-[var(--status-success-soft)] text-[var(--status-success)]'
                  : 'bg-[var(--status-warning-soft)] text-[var(--status-warning)]'
              }`}
            >
              {workspace?.hubInitialized ? '.agent-hub 就绪' : '待初始化 Hub'}
            </span>
          </div>
        </button>
      </div>

      {/* 主导航频道 */}
      <nav className="flex-1 space-y-5 overflow-y-auto px-2.5 py-4">
        <div>
          <div className="mb-1.5 px-2 text-[10px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
            协同频道
          </div>
          <div className="space-y-0.5">
            <NavItem
              active={navSection === 'mission'}
              onClick={() => onSelectNav('mission')}
              icon={<TerminalSquare className="h-4 w-4" />}
              label="指挥台与流水线"
              badge={
                isRunLive ? (
                  <span className="flex items-center gap-1 rounded-full bg-[var(--status-info-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-info)]">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--status-info)]" />
                    {activeRun?.status === 'waiting_human' ? '待介入' : '运行中'}
                  </span>
                ) : null
              }
            />

            <NavItem
              active={navSection === 'public'}
              onClick={() => onSelectNav('public')}
              icon={<Hash className="h-4 w-4" />}
              label="公共区广场"
              badge={
                publicMessageCount > 0 ? (
                  <span className="rounded-full bg-[var(--bg-active)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                    {publicMessageCount}
                  </span>
                ) : null
              }
            />
          </div>
        </div>

        {/* @ 私聊 / 对线区 动态频道列表 */}
        <div>
          <div className="mb-1.5 flex items-center justify-between px-2">
            <span className="text-[10px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
              @ 私聊 / 对线区
            </span>
            <span className="font-mono text-[10px] text-[var(--text-disabled)]">
              {directChannels.length}
            </span>
          </div>

          <div className="space-y-0.5">
            {directChannels.length === 0 ? (
              <button
                type="button"
                onClick={() => onSelectNav('direct')}
                className={`flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-xs transition ${
                  navSection === 'direct'
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]'
                }`}
              >
                <MessageSquareCode className="h-3.5 w-3.5 shrink-0 opacity-70" />
                <span className="truncate">暂无双人对线记录</span>
              </button>
            ) : (
              directChannels.map((ch) => {
                const isSelected =
                  navSection === 'direct' && activeDirectChannelId === ch.channelId;
                return (
                  <button
                    key={ch.channelId}
                    type="button"
                    onClick={() => {
                      onSelectDirectChannel(ch.channelId);
                      onSelectNav('direct');
                    }}
                    className={`flex w-full items-center justify-between rounded-[var(--radius-sm)] px-2.5 py-1.5 text-left text-xs transition ${
                      isSelected
                        ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="text-[var(--text-muted)]">@</span>
                      <span className="truncate">
                        {extractChannelLabel(ch.channelId, agents)}
                      </span>
                    </span>
                    <span className="ml-2 shrink-0 rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                      {ch.messageCount}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* 运维与拓展 */}
        <div>
          <div className="mb-1.5 px-2 text-[10px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
            引擎与成员
          </div>
          <div className="space-y-0.5">
            <NavItem
              active={navSection === 'mcp'}
              onClick={() => onSelectNav('mcp')}
              icon={<Plug className="h-4 w-4" />}
              label="MCP 桥接"
              badge={standbyWorkers.length > 0 && (
                <span className="rounded-full bg-[var(--status-success-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-success)]">
                  {standbyWorkers.length} 个在线
                </span>
              )}
            />
            {standbyWorkers.map((worker) => (
              <button key={worker.workerId} type="button" onClick={() => onSelectNav('mcp')} title={worker.workspacePath}
                className="block w-full truncate px-3 py-1 text-left text-[11px] text-[var(--text-secondary)]">
                <span className="mr-1 text-[var(--status-success)]">●</span>
                {agents.find((agent) => agent.id === worker.agentId)?.name ?? worker.agentId}
                {worker.modelTag && ` · ${worker.modelTag}`} · {worker.status === 'busy' ? '执行中' : '待命'}
              </button>
            ))}
            <NavItem
              active={navSection === 'doctor'}
              onClick={() => onSelectNav('doctor')}
              icon={<Stethoscope className="h-4 w-4" />}
              label="环境自检 (Doctor)"
              badge={
                totalChecks > 0 ? (
                  <span
                    className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] ${
                      readyAgents === totalChecks
                        ? 'bg-[var(--status-success-soft)] text-[var(--status-success)]'
                        : 'bg-[var(--status-warning-soft)] text-[var(--status-warning)]'
                    }`}
                  >
                    {readyAgents}/{totalChecks}
                  </span>
                ) : null
              }
            />
            <NavItem
              active={navSection === 'agents'}
              onClick={() => onSelectNav('agents')}
              icon={<Bot className="h-4 w-4" />}
              label="成员与拓展管理"
              badge={
                <span className="rounded-full bg-[var(--bg-active)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                  {agents.filter((a) => a.enabled).length}/{agents.length}
                </span>
              }
            />
          </div>
        </div>
      </nav>

      {/* 底部 WS 连接状态与桌面通知 */}
      <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 px-3 py-2.5">
        {confirmingShutdown && (
          <div className="mb-2 rounded-[var(--radius-sm)] border border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)] p-2 text-[11px] text-[var(--text-primary)]">
            <div className="leading-relaxed text-[var(--status-warning)]">
              当前有正在运行的 AI 任务，确认安全中止并关闭后台服务？
            </div>
            <div className="mt-2 flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setConfirmingShutdown(false)}
                className="rounded px-2 py-0.5 text-[11px] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={shuttingDown}
                onClick={() => {
                  setConfirmingShutdown(false);
                  void onShutdownServer();
                }}
                className="rounded bg-[var(--status-danger)] px-2 py-0.5 text-[11px] font-medium text-white transition hover:opacity-90 disabled:opacity-50"
              >
                {shuttingDown ? '关闭中...' : '确认关闭'}
              </button>
            </div>
          </div>
        )}
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2 text-xs">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                wsStatus === 'connecting' ? 'animate-pulse' : ''
              }`}
              style={{ backgroundColor: wsBadge.color }}
            />
            <span className="truncate text-[var(--text-secondary)]">{wsBadge.label}</span>
          </div>
          <div className="flex items-center gap-1">
            {wsStatus !== 'connected' && (
              <button
                type="button"
                onClick={onReconnectWs}
                title="立即重连 WebSocket"
                className="rounded p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => void requestDesktopNotification()}
              title={
                notifPermission === 'granted'
                  ? '浏览器桌面通知已开启'
                  : '点击开启浏览器桌面通知（介入/完工提醒）'
              }
              className={`rounded p-1 transition ${
                notifPermission === 'granted'
                  ? 'text-[var(--status-success)] hover:bg-[var(--bg-hover)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              {notifPermission === 'granted' ? (
                <Bell className="h-3.5 w-3.5" />
              ) : (
                <BellOff className="h-3.5 w-3.5" />
              )}
            </button>
            <Activity className="h-3.5 w-3.5 text-[var(--text-disabled)]" />
            <button
              type="button"
              disabled={shuttingDown}
              onClick={() => {
                if (hasActiveRuns) {
                  setConfirmingShutdown((prev) => !prev);
                } else {
                  void onShutdownServer();
                }
              }}
              title="安全关闭后台服务"
              aria-label="关闭服务"
              className="rounded p-1 text-[var(--text-muted)] transition hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] disabled:opacity-50"
            >
              <Power className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
};

interface NavItemProps {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  badge?: React.ReactNode;
}

const NavItem: React.FC<NavItemProps> = ({ active, onClick, icon, label, badge }) => (
  <button
    type="button"
    onClick={onClick}
    className={`flex w-full items-center justify-between rounded-[var(--radius-sm)] px-2.5 py-2 text-left text-[13px] transition ${
      active
        ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)] shadow-xs'
        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
    }`}
  >
    <span className="flex min-w-0 items-center gap-2.5">
      <span className={active ? 'text-[var(--accent-primary)]' : 'text-[var(--text-muted)]'}>
        {icon}
      </span>
      <span className="truncate">{label}</span>
    </span>
    {badge}
  </button>
);
