import React, { useState } from 'react';
import {
  Bot,
  FolderGit2,
  MessageSquareCode,
  MessagesSquare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Power,
  Radio,
  RefreshCw,
  Stethoscope,
  Sun,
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
import type { ThemeMode } from '../hooks/useTheme';
import { extractChannelLabel } from '../utils/agentStyle';

interface SidebarProps {
  workspace: WorkspaceInfo | null;
  onOpenWorkspaceModal: () => void;
  navSection: ActiveNavSection;
  onSelectNav: (section: ActiveNavSection) => void;
  activeRun: RunRecord | null;
  activeDiscussionRunning?: boolean;
  discussionCount?: number;
  directChannels: DirectChannelSummary[];
  activeDirectChannelId: string | null;
  onSelectDirectChannel: (channelId: string) => void;
  agents: AgentConfig[];
  standbyWorkers: StandbyWorkerInfo[];
  doctorReport: DoctorReport | null;
  wsStatus: WsConnectionStatus;
  onReconnectWs: () => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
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
  activeDiscussionRunning = false,
  discussionCount = 0,
  directChannels,
  activeDirectChannelId,
  onSelectDirectChannel,
  agents,
  standbyWorkers,
  doctorReport,
  wsStatus,
  onReconnectWs,
  collapsed,
  onToggleCollapse,
  theme,
  onToggleTheme,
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
      ? { color: 'var(--status-success)', label: '已连接' }
      : wsStatus === 'connecting'
        ? { color: 'var(--status-warning)', label: '重连中…' }
        : { color: 'var(--status-danger)', label: '已断开' };

  if (collapsed) {
    const railItemClass = (active: boolean) =>
      `relative flex h-9 w-9 items-center justify-center rounded-lg transition ${
        active
          ? 'bg-[var(--bg-active)] text-[var(--accent-primary)]'
          : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
      }`;

    return (
      <aside className="flex h-full w-12 shrink-0 flex-col items-center justify-between border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] py-3 select-none">
        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={onToggleCollapse}
            title="展开左侧导航栏"
            aria-label="展开左侧导航栏"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <PanelLeftOpen className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={onOpenWorkspaceModal}
            title={`切换工作区：${workspace?.currentPath || ''}`}
            aria-label="切换工作区"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--accent-primary)] transition hover:bg-[var(--bg-hover)]"
          >
            <FolderGit2 className="h-4 w-4" />
          </button>

          <div className="my-1 h-px w-6 bg-[var(--border-subtle)]" />

          <button
            type="button"
            onClick={() => onSelectNav('discussion')}
            title="圆桌对话"
            aria-label="圆桌对话"
            className={railItemClass(navSection === 'discussion')}
          >
            <MessagesSquare className="h-4 w-4" />
            {activeDiscussionRunning && (
              <span className="absolute top-1.5 right-1.5 h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent-primary)]" />
            )}
          </button>

          <button
            type="button"
            onClick={() => onSelectNav('mission')}
            title="指挥台"
            aria-label="指挥台"
            className={railItemClass(navSection === 'mission')}
          >
            <TerminalSquare className="h-4 w-4" />
            {isRunLive && (
              <span className="absolute top-1.5 right-1.5 h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent-primary)]" />
            )}
          </button>

          <button
            type="button"
            onClick={() => onSelectNav('direct')}
            title="私聊与对线"
            aria-label="私聊与对线"
            className={railItemClass(navSection === 'direct')}
          >
            <MessageSquareCode className="h-4 w-4" />
          </button>

          <div className="my-1 h-px w-6 bg-[var(--border-subtle)]" />

          <button
            type="button"
            onClick={() => onSelectNav('agents')}
            title="成员与角色"
            aria-label="成员与角色"
            className={railItemClass(navSection === 'agents')}
          >
            <Bot className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => onSelectNav('mcp')}
            title="MCP 桥接"
            aria-label="MCP 桥接"
            className={railItemClass(navSection === 'mcp')}
          >
            <Plug className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => onSelectNav('doctor')}
            title="环境自检"
            aria-label="环境自检"
            className={railItemClass(navSection === 'doctor')}
          >
            <Stethoscope className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'dark' ? '切换暖米白浅色主题' : '切换暖炭暗色主题'}
            aria-label={theme === 'dark' ? '切换浅色主题' : '切换暗色主题'}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
          <span
            title={`WebSocket: ${wsBadge.label}`}
            className="h-2 w-2 rounded-full"
            style={{ backgroundColor: wsBadge.color }}
          />
        </div>
      </aside>
    );
  }

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none">
      {/* 品牌顶栏 */}
      <div className="flex items-center justify-between px-4 py-3.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]">
            <Radio className="h-4 w-4" />
          </div>
          <span className="text-[15px] font-semibold tracking-tight text-[var(--text-primary)]">
            AgentRelay
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'dark' ? '切换暖米白浅色主题' : '切换暖炭暗色主题'}
            aria-label={theme === 'dark' ? '切换浅色主题' : '切换暗色主题'}
            className="rounded-lg p-1.5 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={onToggleCollapse}
            title="收起左侧导航栏"
            aria-label="收起左侧导航栏"
            className="rounded-lg p-1.5 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <PanelLeftClose className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* 工作区路径卡片 */}
      <div className="px-3 pb-1">
        <button
          type="button"
          onClick={onOpenWorkspaceModal}
          className="group w-full rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-left shadow-[var(--shadow-card)] transition hover:border-[var(--border-default)]"
        >
          <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
            <span className="flex items-center gap-1.5 font-medium">
              <FolderGit2 className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
              工作区
            </span>
            <span className="text-[11px] text-[var(--text-muted)] transition group-hover:text-[var(--text-primary)]">
              切换
            </span>
          </div>
          <div
            className="mt-1.5 truncate font-mono text-xs text-[var(--text-primary)]"
            title={workspace?.currentPath || '未选择工作区'}
          >
            {workspace?.currentPath || '加载中...'}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)]">
            {workspace?.isGitRepo ? (
              <span className="truncate font-mono">
                {workspace.gitBranch || 'HEAD'}
              </span>
            ) : (
              <span>非 Git</span>
            )}
            <span className="text-[var(--border-strong)]">·</span>
            <span className="inline-flex items-center gap-1">
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{
                  backgroundColor: workspace?.hubInitialized
                    ? 'var(--status-success)'
                    : 'var(--status-warning)',
                }}
              />
              {workspace?.hubInitialized ? 'Hub 就绪' : '待初始化'}
            </span>
          </div>
        </button>
      </div>

      {/* 主导航频道 */}
      <nav className="flex-1 space-y-5 overflow-y-auto px-2.5 py-4">
        <div>
          <div className="mb-1.5 px-2.5 text-[11px] font-medium text-[var(--text-muted)]">
            工作台
          </div>
          <div className="space-y-0.5">
            <NavItem
              active={navSection === 'discussion'}
              onClick={() => onSelectNav('discussion')}
              icon={<MessagesSquare className="h-4 w-4" />}
              label="圆桌对话"
              badge={
                activeDiscussionRunning ? (
                  <span className="flex items-center gap-1 rounded-full bg-[var(--accent-primary-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent-primary)]">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent-primary)]" />
                    讨论中
                  </span>
                ) : discussionCount > 0 ? (
                  <span className="rounded-full bg-[var(--bg-hover)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                    {discussionCount}
                  </span>
                ) : null
              }
            />

            <NavItem
              active={navSection === 'mission'}
              onClick={() => onSelectNav('mission')}
              icon={<TerminalSquare className="h-4 w-4" />}
              label="指挥台"
              badge={
                isRunLive ? (
                  <span className="flex items-center gap-1 rounded-full bg-[var(--accent-primary-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent-primary)]">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent-primary)]" />
                    {activeRun?.status === 'waiting_human' ? '待介入' : '运行中'}
                  </span>
                ) : null
              }
            />
          </div>
        </div>

        {/* 私聊 / 对线区 */}
        <div>
          <div className="mb-1.5 flex items-center justify-between px-2.5">
            <span className="text-[11px] font-medium text-[var(--text-muted)]">
              私聊与对线
            </span>
            {directChannels.length > 0 && (
              <span className="font-mono text-[10px] text-[var(--text-disabled)]">
                {directChannels.length}
              </span>
            )}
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
                <span className="truncate">暂无对线记录</span>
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
                    <span className="ml-2 shrink-0 rounded-full bg-[var(--bg-hover)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                      {ch.messageCount}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* 配置与连接 */}
        <div>
          <div className="mb-1.5 px-2.5 text-[11px] font-medium text-[var(--text-muted)]">
            配置与连接
          </div>
          <div className="space-y-0.5">
            <NavItem
              active={navSection === 'agents'}
              onClick={() => onSelectNav('agents')}
              icon={<Bot className="h-4 w-4" />}
              label="成员与角色"
              badge={
                <span className="rounded-full bg-[var(--bg-hover)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                  {agents.filter((a) => a.enabled).length}/{agents.length}
                </span>
              }
            />
            <NavItem
              active={navSection === 'mcp'}
              onClick={() => onSelectNav('mcp')}
              icon={<Plug className="h-4 w-4" />}
              label="MCP 桥接"
              badge={standbyWorkers.length > 0 && (
                <span className="rounded-full bg-[var(--status-success-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-success)]">
                  {standbyWorkers.length} 在线
                </span>
              )}
            />
            {standbyWorkers.map((worker) => (
              <button key={worker.workerId} type="button" onClick={() => onSelectNav('mcp')} title={worker.workspacePath}
                className="block w-full truncate rounded-[var(--radius-sm)] px-3 py-1 text-left text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
                <span className="mr-1.5 text-[var(--status-success)]">●</span>
                {agents.find((agent) => agent.id === worker.agentId)?.name ?? worker.agentId}
                {worker.modelTag && ` · ${worker.modelTag}`} · {worker.status === 'busy' ? '执行中' : '待命'}
              </button>
            ))}
            <NavItem
              active={navSection === 'doctor'}
              onClick={() => onSelectNav('doctor')}
              icon={<Stethoscope className="h-4 w-4" />}
              label="环境自检"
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
          </div>
        </div>
      </nav>

      {/* 底部连接状态与控制 */}
      <div className="border-t border-[var(--border-subtle)] px-3.5 py-2.5">
        {confirmingShutdown && (
          <div className="mb-2.5 rounded-[var(--radius-sm)] border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] p-2.5 text-[11px] text-[var(--text-primary)]">
            <div className="leading-relaxed text-[var(--status-warning)]">
              当前有运行中的任务，确认安全中止并关闭后台服务？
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
            <span className="truncate text-[var(--text-muted)]">{wsBadge.label}</span>
          </div>
          <div className="flex items-center gap-1">
            {wsStatus !== 'connected' && (
              <button
                type="button"
                onClick={onReconnectWs}
                title="重连服务"
                className="rounded-md p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => void requestDesktopNotification()}
              title={
                notifPermission === 'granted'
                  ? '桌面通知已开启'
                  : '开启桌面通知（介入/完工提醒）'
              }
              className={`rounded-md p-1 transition ${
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
              className="rounded-md p-1 text-[var(--text-muted)] transition hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] disabled:opacity-50"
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
        ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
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
