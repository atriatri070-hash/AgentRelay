import React, { useEffect, useState } from 'react';
import { AlertTriangle, Loader2, Power, RefreshCw } from 'lucide-react';
import type { DiscussionTaskDraft } from '@agent-relay/shared';
import { apiClient } from './api/client';
import { useRelayStore } from './hooks/useRelayStore';
import { useTheme } from './hooks/useTheme';
import { Sidebar } from './components/Sidebar';
import { PipelineHeader } from './components/PipelineHeader';
import { MissionControl, type MissionSeed } from './components/MissionControl';
import { DiscussionWorkspace } from './components/discussion/DiscussionWorkspace';
import { DirectChannel } from './components/DirectChannel';
import { RightInspector } from './components/RightInspector';
import { McpBridgePanel } from './components/McpBridgePanel';
import { DoctorPanel } from './components/DoctorPanel';
import { AgentManager } from './components/AgentManager';
import { ToastContainer } from './components/ToastContainer';
import { WorkspaceModal } from './components/WorkspaceModal';

type ShutdownState = 'idle' | 'stopping' | 'stopped' | 'timeout';

export const App: React.FC = () => {
  const store = useRelayStore();
  const { theme, toggleTheme } = useTheme();
  const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [launcherExpanded, setLauncherExpanded] = useState(true);
  const [newTaskSignal, setNewTaskSignal] = useState(0);
  const [missionSeed, setMissionSeed] = useState<MissionSeed | null>(null);
  const [shutdownSubmitting, setShutdownSubmitting] = useState(false);
  const [shutdownState, setShutdownState] = useState<ShutdownState>('idle');

  const hasActiveRuns = store.runs.some(
    (run) =>
      run.status === 'running' ||
      run.status === 'waiting_worker' ||
      run.status === 'pausing' ||
      run.status === 'cancelling',
  );

  useEffect(() => {
    if (shutdownState !== 'stopping') return;
    let cancelled = false;
    const deadline = Date.now() + 10_000;
    let pollTimerId: number | undefined;
    let inFlightController: AbortController | null = null;

    const pollHealth = async () => {
      if (cancelled) return;
      const controller = new AbortController();
      inFlightController = controller;
      let perRequestTimedOut = false;
      const requestTimerId = window.setTimeout(() => {
        perRequestTimedOut = true;
        controller.abort();
      }, 1500);

      try {
        await fetch('/api/health', { cache: 'no-store', signal: controller.signal });
        window.clearTimeout(requestTimerId);
        if (cancelled) return;
        if (Date.now() >= deadline) {
          setShutdownState('timeout');
          return;
        }
        pollTimerId = window.setTimeout(() => {
          void pollHealth();
        }, 250);
      } catch {
        window.clearTimeout(requestTimerId);
        if (cancelled) return;
        if (perRequestTimedOut) {
          if (Date.now() >= deadline) {
            setShutdownState('timeout');
          } else {
            pollTimerId = window.setTimeout(() => {
              void pollHealth();
            }, 250);
          }
          return;
        }
        // Network error (connection refused): local port is confirmed released.
        setShutdownState('stopped');
      } finally {
        if (inFlightController === controller) {
          inFlightController = null;
        }
      }
    };

    pollTimerId = window.setTimeout(() => {
      void pollHealth();
    }, 250);

    return () => {
      cancelled = true;
      if (pollTimerId !== undefined) window.clearTimeout(pollTimerId);
      inFlightController?.abort();
    };
  }, [shutdownState]);

  const handleShutdownServer = async () => {
    if (shutdownSubmitting || shutdownState !== 'idle') return;
    setShutdownSubmitting(true);
    try {
      await apiClient.shutdownServer();
      store.disconnectWs();
      setShutdownState('stopping');
    } catch (err) {
      store.pushToast({
        level: 'error',
        title: '关闭服务失败',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setShutdownSubmitting(false);
    }
  };

  if (shutdownState !== 'idle') {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[var(--bg-canvas)] px-4 text-[var(--text-primary)]">
        <div className="w-full max-w-md rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-7 text-center shadow-xl">
          {shutdownState === 'stopping' && (
            <>
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--status-info-soft)] text-[var(--status-info)]">
                <Loader2 className="h-6 w-6 animate-spin" />
              </div>
              <h1 className="text-lg font-semibold text-[var(--text-primary)]">正在停止后台服务并释放端口…</h1>
              <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                已向后台发送关闭指令，正在确认服务优雅退出并释放本地端口，请稍候。
              </p>
            </>
          )}

          {shutdownState === 'stopped' && (
            <>
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--status-success-soft)] text-[var(--status-success)]">
                <Power className="h-6 w-6" />
              </div>
              <h1 className="text-lg font-semibold text-[var(--text-primary)]">控制塔已安全关闭</h1>
              <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                控制塔已安全关闭，本地端口已释放，可直接关闭此窗口；若后续重新启动了服务，刷新页面即可重新连接。
              </p>
              <div className="mt-6 flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  刷新重连
                </button>
                <button
                  type="button"
                  onClick={() => window.close()}
                  className="rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-3.5 py-2 text-xs font-medium text-white transition hover:opacity-90"
                >
                  关闭窗口
                </button>
              </div>
            </>
          )}

          {shutdownState === 'timeout' && (
            <>
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--status-warning-soft)] text-[var(--status-warning)]">
                <AlertTriangle className="h-6 w-6" />
              </div>
              <h1 className="text-lg font-semibold text-[var(--text-primary)]">后台服务仍在收尾中</h1>
              <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                已发送关闭指令，但后台仍在收尾释放端口，可稍后刷新检查或关闭终端窗口。
              </p>
              <div className="mt-6 flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  刷新检查
                </button>
                <button
                  type="button"
                  onClick={() => window.close()}
                  className="rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-3.5 py-2 text-xs font-medium text-white transition hover:opacity-90"
                >
                  关闭窗口
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  const activeDiscussionRunning = store.discussions.some(
    (d) => d.status === 'running' || d.status === 'stopping',
  );

  const handleStartMissionWithPlan = (planText: string, docPath: string) => {
    const firstHeading = planText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.startsWith('#'))
      ?.replace(/^#+\s*/, '');
    const promptText = firstHeading
      ? `请严格按照已落盘的技术方案 ${docPath}（主题：${firstHeading}）与 .agent-hub/public/rules.md 开始实施开发与验收。`
      : `请严格按照已落盘的技术方案 ${docPath} 与 .agent-hub/public/rules.md 开始实施开发与验收。`;
    store.setActiveRunId(null);
    setLauncherExpanded(true);
    setMissionSeed({ id: Date.now(), kind: 'plan', text: promptText });
    setNewTaskSignal((n) => n + 1);
    store.setNavSection('mission');
  };

  const handleApplyTaskDraft = (draft: DiscussionTaskDraft) => {
    store.setActiveRunId(null);
    setLauncherExpanded(true);
    setMissionSeed({ id: Date.now(), kind: 'discussion', draft });
    setNewTaskSignal((n) => n + 1);
    store.setNavSection('mission');
  };

  const handleJumpToRun = (runId: string) => {
    store.setActiveRunId(runId);
    store.setNavSection('mission');
  };

  const handleJumpToDiscussion = (roomId: string) => {
    store.setActiveDiscussionId(roomId);
    store.setNavSection('discussion');
  };

  const activeDirectMessages = store.activeDirectChannelId
    ? store.directMessages[store.activeDirectChannelId] ?? []
    : [];

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* 左侧控制塔导航栏 */}
      <Sidebar
        workspace={store.workspace}
        onOpenWorkspaceModal={() => setWorkspaceModalOpen(true)}
        navSection={store.navSection}
        onSelectNav={store.setNavSection}
        activeRun={store.activeRun}
        activeDiscussionRunning={activeDiscussionRunning}
        discussionCount={store.discussions.length}
        directChannels={store.hub?.directChannels ?? []}
        activeDirectChannelId={store.activeDirectChannelId}
        onSelectDirectChannel={(id) => store.setActiveDirectChannelId(id)}
        agents={store.agents}
        standbyWorkers={store.standbyWorkers}
        doctorReport={store.doctorReport}
        wsStatus={store.wsStatus}
        onReconnectWs={store.reconnectWs}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
        theme={theme}
        onToggleTheme={toggleTheme}
        hasActiveRuns={hasActiveRuns}
        shuttingDown={shutdownSubmitting}
        onShutdownServer={handleShutdownServer}
      />

      {/* 中间主工作区 */}
      <main className="@container flex min-w-0 flex-1 flex-col overflow-hidden">
        {store.navSection === 'mission' && (
          <PipelineHeader
            runs={store.runs}
            activeRun={store.activeRun}
            agents={store.agents}
            roles={store.roles}
            onSelectRun={(id) => store.setActiveRunId(id)}
            onNewTaskClick={() => {
              store.setActiveRunId(null);
              setLauncherExpanded(true);
              setMissionSeed({ id: Date.now(), kind: 'blank' });
              setNewTaskSignal((n) => n + 1);
            }}
            onPauseRun={store.pauseRun}
            onResumeRun={(id) => store.resumeRun(id, { action: 'approve' })}
            onCancelRun={store.cancelRun}
          />
        )}

        <div className="min-h-0 flex-1 overflow-hidden">
          {store.navSection === 'discussion' && (
            <DiscussionWorkspace
              agents={store.agents}
              roles={store.roles}
              runs={store.runs}
              doctorReport={store.doctorReport}
              hub={store.hub}
              planContent={store.planContent}
              discussions={store.discussions}
              activeDiscussionId={store.activeDiscussionId}
              activeDiscussion={store.activeDiscussion}
              discussionLoading={store.discussionLoading}
              discussionStream={store.discussionStream}
              onUpdateAgent={store.updateAgent}
              onSelectDiscussion={store.setActiveDiscussionId}
              onCreateDiscussion={store.createDiscussion}
              onUpdateDiscussion={store.updateDiscussion}
              onDeleteDiscussion={store.deleteDiscussion}
              onSendMessage={store.sendDiscussionMessage}
              onStopDiscussion={store.stopDiscussion}
              onPinMessage={store.pinDiscussionMessage}
              onCreateTaskDraft={store.createDiscussionTaskDraft}
              onApplyTaskDraft={handleApplyTaskDraft}
              onReturnToRun={store.returnDiscussionToRun}
              onAskExecutor={store.askDiscussionExecutor}
              onJumpToRun={handleJumpToRun}
              onDistillDiscussion={store.distillDiscussion}
              onRefreshHub={store.refreshHub}
              onRefreshPlan={store.refreshHubPlan}
              onSaveWorkspaceDoc={store.saveWorkspaceDoc}
              onBroadcastPublic={store.sendPublicBroadcast}
              onClearPublicMessages={store.clearPublicMessages}
              onDeletePublicMessage={store.deletePublicMessage}
              onStartMissionWithPlan={handleStartMissionWithPlan}
              onGoToMission={() => {
                setMissionSeed({ id: Date.now(), kind: 'blank' });
                store.setNavSection('mission');
              }}
            />
          )}

          {store.navSection === 'mission' && (
            <MissionControl
              agents={store.agents}
              roles={store.roles}
              pipelines={store.pipelines}
              discussions={store.discussions}
              activeRun={store.activeRun}
              workspacePath={store.workspace?.currentPath}
              launcherExpanded={launcherExpanded}
              focusPromptSignal={newTaskSignal}
              missionSeed={missionSeed}
              onConsumeMissionSeed={() => setMissionSeed(null)}
              onToggleLauncher={setLauncherExpanded}
              onCloseRun={() => store.setActiveRunId(null)}
              onLaunchRun={store.launchRun}
              onResumeRun={store.resumeRun}
              onDiscussRun={store.discussRun}
              onJumpToDiscussion={handleJumpToDiscussion}
              onSavePipeline={store.savePipeline}
              onDeletePipeline={store.deletePipeline}
            />
          )}

          {store.navSection === 'direct' && (
            <DirectChannel
              channels={store.hub?.directChannels ?? []}
              activeChannelId={store.activeDirectChannelId}
              messages={activeDirectMessages}
              agents={store.agents}
              onSelectChannel={(id) => store.setActiveDirectChannelId(id)}
              onRefreshChannel={store.loadDirectChannel}
            />
          )}

          {store.navSection === 'mcp' && (
            <McpBridgePanel
              config={store.mcpConfig}
              agents={store.agents}
              roles={store.roles}
              workspacePath={store.workspace?.currentPath}
              onRefresh={store.refreshMcpConfig}
            />
          )}

          {store.navSection === 'doctor' && (
            <DoctorPanel
              report={store.doctorReport}
              agents={store.agents}
              onRefreshDoctor={store.refreshDoctor}
            />
          )}

          {store.navSection === 'agents' && (
            <AgentManager
              agents={store.agents}
              roles={store.roles}
              workspacePath={store.workspace?.currentPath}
              standbyWorkers={store.standbyWorkers}
              onUpdateAgent={store.updateAgent}
              onCreateAgent={store.createAgent}
              onDeleteAgent={store.deleteAgent}
              onCreateRole={store.createRole}
              onUpdateRole={store.updateRole}
              onDeleteRole={store.deleteRole}
            />
          )}
        </div>
      </main>

      {/* 右侧可折叠检查器 (.agent-hub/ 文件树 + Git Diff) */}
      <RightInspector
        open={inspectorOpen}
        onOpen={() => setInspectorOpen(true)}
        onClose={() => setInspectorOpen(false)}
        files={store.hub?.files ?? []}
        gitDiff={store.gitDiff}
        onRefreshHub={store.refreshHub}
        onRefreshGitDiff={store.refreshGitDiff}
        onCreateSnapshot={store.triggerGitSnapshot}
      />

      {/* 切换工作区弹窗 */}
      <WorkspaceModal
        open={workspaceModalOpen}
        workspace={store.workspace}
        onClose={() => setWorkspaceModalOpen(false)}
        onSwitch={store.switchWorkspace}
      />

      {/* 右上角实时通知 Toast */}
      <ToastContainer
        toasts={store.toasts}
        onDismiss={store.dismissToast}
        onJumpToRun={(runId) => {
          store.setActiveRunId(runId);
          store.setNavSection('mission');
        }}
      />
    </div>
  );
};

export default App;
