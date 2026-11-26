import React, { useState } from 'react';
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
