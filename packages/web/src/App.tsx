import React, { useState } from 'react';
import { Power, RefreshCw } from 'lucide-react';
import { apiClient } from './api/client';
import { useRelayStore } from './hooks/useRelayStore';
import { Sidebar } from './components/Sidebar';
import { PipelineHeader } from './components/PipelineHeader';
import { MissionControl } from './components/MissionControl';
import { PublicSquare } from './components/PublicSquare';
import { DirectChannel } from './components/DirectChannel';
import { RightInspector } from './components/RightInspector';
import { McpBridgePanel } from './components/McpBridgePanel';
import { DoctorPanel } from './components/DoctorPanel';
import { AgentManager } from './components/AgentManager';
import { ToastContainer } from './components/ToastContainer';
import { WorkspaceModal } from './components/WorkspaceModal';

export const App: React.FC = () => {
  const store = useRelayStore();
  const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [launcherExpanded, setLauncherExpanded] = useState(true);
  const [shuttingDown, setShuttingDown] = useState(false);
  const [serverShutDown, setServerShutDown] = useState(false);

  const hasActiveRuns = store.runs.some(
    (run) =>
      run.status === 'running' ||
      run.status === 'waiting_worker' ||
      run.status === 'pausing' ||
      run.status === 'cancelling',
  );

  const handleShutdownServer = async () => {
    if (shuttingDown || serverShutDown) return;
    setShuttingDown(true);
    try {
      await apiClient.shutdownServer();
      store.disconnectWs();
      setServerShutDown(true);
    } catch (err) {
      store.pushToast({
        level: 'error',
        title: '关闭服务失败',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setShuttingDown(false);
    }
  };

  if (serverShutDown) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[var(--bg-canvas)] px-4 text-[var(--text-primary)]">
        <div className="w-full max-w-md rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-7 text-center shadow-xl">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--status-success-soft)] text-[var(--status-success)]">
            <Power className="h-6 w-6" />
          </div>
          <h1 className="text-lg font-semibold text-[var(--text-primary)]">控制塔已安全关闭</h1>
          <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
            后台服务已优雅停止并释放本地端口。您可以直接关闭此窗口；若后续重新启动了服务，刷新页面即可重新连接。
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
        </div>
      </div>
    );
  }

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
        publicMessageCount={store.hub?.publicMessages.length ?? 0}
        directChannels={store.hub?.directChannels ?? []}
        activeDirectChannelId={store.activeDirectChannelId}
        onSelectDirectChannel={(id) => store.setActiveDirectChannelId(id)}
        agents={store.agents}
        standbyWorkers={store.standbyWorkers}
        doctorReport={store.doctorReport}
        wsStatus={store.wsStatus}
        onReconnectWs={store.reconnectWs}
        inspectorOpen={inspectorOpen}
        onToggleInspector={() => setInspectorOpen((v) => !v)}
        hasActiveRuns={hasActiveRuns}
        shuttingDown={shuttingDown}
        onShutdownServer={handleShutdownServer}
      />

      {/* 中间主工作区 */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {store.navSection === 'mission' && (
          <PipelineHeader
            runs={store.runs}
            activeRun={store.activeRun}
            agents={store.agents}
            roles={store.roles}
            onSelectRun={(id) => store.setActiveRunId(id)}
            onNewTaskClick={() => setLauncherExpanded(true)}
            onPauseRun={store.pauseRun}
            onResumeRun={(id) => store.resumeRun(id, { action: 'approve' })}
            onCancelRun={store.cancelRun}
          />
        )}

        <div className="min-h-0 flex-1 overflow-hidden">
          {store.navSection === 'mission' && (
            <MissionControl
              agents={store.agents}
              roles={store.roles}
              pipelines={store.pipelines}
              activeRun={store.activeRun}
              workspacePath={store.workspace?.currentPath}
              launcherExpanded={launcherExpanded}
              onToggleLauncher={setLauncherExpanded}
              onLaunchRun={store.launchRun}
              onResumeRun={store.resumeRun}
              onSavePipeline={store.savePipeline}
              onDeletePipeline={store.deletePipeline}
            />
          )}

          {store.navSection === 'public' && (
            <PublicSquare
              hub={store.hub}
              agents={store.agents}
              onRefreshHub={store.refreshHub}
              onSaveRules={store.saveHubRules}
              onBroadcast={store.sendPublicBroadcast}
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
