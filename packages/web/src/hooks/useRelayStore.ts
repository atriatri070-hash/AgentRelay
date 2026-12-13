import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentConfig,
  AgentEvent,
  AgentId,
  CreateDiscussionRequest,
  CreateRunRequest,
  DirectMessage,
  DiscussionMessage,
  DiscussionRoom,
  DiscussionRoomSummary,
  DistillDiscussionRequest,
  DoctorReport,
  GitDiffResponse,
  HubOverview,
  PipelineTemplate,
  PublicMessage,
  RelayNotification,
  ResumeRunRequest,
  RolePreset,
  RunRecord,
  SaveWorkspaceDocRequest,
  SendDiscussionMessageRequest,
  StandbyWorkerInfo,
  UpdateDiscussionConfigRequest,
  WorkspaceInfo,
  WsEnvelope,
} from '@agent-relay/shared';
import {
  apiClient,
  ensureConsoleSession,
  type CreateAgentPayload,
  type CreateRolePayload,
  type McpBridgeConfig,
} from '../api/client';
import {
  getDiscussionRevision,
  mergeDiscussionMessageIntoRoom,
  mergeDiscussionRoom,
  mergeDiscussionSummaryIntoRoom,
  mergeDiscussionSummaryList,
  toDiscussionSummary,
  upsertDiscussionSummary,
} from '../utils/discussionMerge';

export type WsConnectionStatus = 'connecting' | 'connected' | 'disconnected';
export type ActiveNavSection = 'discussion' | 'mission' | 'direct' | 'mcp' | 'doctor' | 'agents';

export interface DiscussionStreamEvent {
  workspacePath?: string;
  roomId: string;
  agentId: string;
  type: string;
  content: string;
  timestamp: string;
}

function sameWorkspacePath(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return true;
  const norm = (v: string) => v.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

function upsertRun(list: RunRecord[], incoming: RunRecord): RunRecord[] {
  const idx = list.findIndex((r) => r.id === incoming.id);
  if (idx === -1) {
    return [incoming, ...list];
  }
  const next = [...list];
  const existing = next[idx];
  const byId = new Map(existing.events.map((event) => [event.id, event]));
  for (const event of incoming.events) byId.set(event.id, event);
  const mergedEvents = [...byId.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp)).slice(-80);
  next[idx] = { ...incoming, events: mergedEvents };
  return next;
}

function appendAgentEvent(list: RunRecord[], ev: AgentEvent): RunRecord[] {
  const idx = list.findIndex((r) => r.id === ev.runId);
  if (idx === -1) return list;
  const target = list[idx];
  if (target.events.some((item) => item.id === ev.id)) {
    return list;
  }
  const next = [...list];
  next[idx] = {
    ...target,
    events: [...target.events, ev].slice(-80),
    hasEarlierEvents: target.hasEarlierEvents || target.events.length >= 80,
    updatedAt: ev.timestamp || target.updatedAt,
  };
  return next;
}

function sendBrowserNotification(notif: RelayNotification) {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (window.Notification.permission !== 'granted') return;
  const shouldNotify =
    notif.level === 'warning' ||
    notif.level === 'success' ||
    notif.level === 'error' ||
    notif.title.includes('介入') ||
    notif.title.includes('完成');
  if (!shouldNotify) return;
  try {
    new window.Notification(`AgentRelay · ${notif.title}`, {
      body: notif.message,
      tag: notif.id,
    });
  } catch {
    // 忽略桌面通知权限受限环境报错
  }
}

export function useRelayStore() {
  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>('connecting');
  const [loading, setLoading] = useState(true);
  const [workspace, setWorkspace] = useState<WorkspaceInfo | null>(null);
  const [agents, setAgents] = useState<AgentConfig[]>([]);
  const [roles, setRoles] = useState<RolePreset[]>([]);
  const [pipelines, setPipelines] = useState<PipelineTemplate[]>([]);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [standbyWorkers, setStandbyWorkers] = useState<StandbyWorkerInfo[]>([]);
  const [activeRunId, setActiveRunIdState] = useState<string | null>(null);
  const runSelectionInitializedRef = useRef(false);
  const userClearedRunRef = useRef(false);

  const setActiveRunId = useCallback((next: string | null | ((prev: string | null) => string | null)) => {
    setActiveRunIdState((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      userClearedRunRef.current = resolved === null;
      return resolved;
    });
  }, []);
  const [hub, setHub] = useState<HubOverview | null>(null);
  const [directMessages, setDirectMessages] = useState<Record<string, DirectMessage[]>>({});
  const [activeDirectChannelId, setActiveDirectChannelId] = useState<string | null>(null);
  const [gitDiff, setGitDiff] = useState<GitDiffResponse | null>(null);
  const [doctorReport, setDoctorReport] = useState<DoctorReport | null>(null);
  const [mcpConfig, setMcpConfig] = useState<McpBridgeConfig | null>(null);
  const [toasts, setToasts] = useState<RelayNotification[]>([]);
  const [navSection, setNavSection] = useState<ActiveNavSection>('discussion');

  const [discussions, setDiscussions] = useState<DiscussionRoomSummary[]>([]);
  const [activeDiscussionId, setActiveDiscussionIdState] = useState<string | null>(null);
  const [activeDiscussion, setActiveDiscussion] = useState<DiscussionRoom | null>(null);
  const [discussionLoading, setDiscussionLoading] = useState(false);
  const [discussionStream, setDiscussionStream] = useState<DiscussionStreamEvent | null>(null);
  const [planContent, setPlanContent] = useState<string>('');

  const workspacePathRef = useRef<string | null>(null);
  const activeDiscussionIdRef = useRef<string | null>(null);
  const activeDiscussionRef = useRef<DiscussionRoom | null>(null);
  const discussionsRef = useRef<DiscussionRoomSummary[]>([]);

  useEffect(() => {
    workspacePathRef.current = workspace?.currentPath ?? null;
  }, [workspace]);

  useEffect(() => {
    activeDiscussionIdRef.current = activeDiscussionId;
  }, [activeDiscussionId]);

  useEffect(() => {
    activeDiscussionRef.current = activeDiscussion;
  }, [activeDiscussion]);

  useEffect(() => {
    discussionsRef.current = discussions;
  }, [discussions]);

  const setActiveDiscussionId = useCallback((nextId: string | null) => {
    activeDiscussionIdRef.current = nextId;
    setActiveDiscussionIdState(nextId);
    setDiscussionStream(null);
    setActiveDiscussion((prev) => (prev && prev.id === nextId ? prev : null));
  }, []);

  const applyDiscussionRoom = useCallback(
    (room: DiscussionRoom, options?: { focus?: boolean }) => {
      if (!sameWorkspacePath(room.workspacePath, workspacePathRef.current)) return;
      setDiscussions((prev) => upsertDiscussionSummary(prev, toDiscussionSummary(room)));
      if (options?.focus) {
        activeDiscussionIdRef.current = room.id;
        setActiveDiscussionIdState(room.id);
        setDiscussionStream(null);
        setActiveDiscussion((prev) => mergeDiscussionRoom(prev, room));
        return;
      }
      setActiveDiscussion((prev) => {
        if (activeDiscussionIdRef.current !== room.id) return prev;
        return mergeDiscussionRoom(prev, room);
      });
    },
    [],
  );

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptRef = useRef(0);
  const connectionGenerationRef = useRef(0);

  const pushToast = useCallback((notif: Omit<RelayNotification, 'id' | 'timestamp'> & { id?: string; timestamp?: string }) => {
    const item: RelayNotification = {
      id: notif.id || `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: notif.timestamp || new Date().toISOString(),
      level: notif.level,
      title: notif.title,
      message: notif.message,
      runId: notif.runId,
    };
    setToasts((prev) => {
      if (prev.some((t) => t.id === item.id)) return prev;
      return [item, ...prev].slice(0, 6);
    });
    sendBrowserNotification(item);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refreshHub = useCallback(async () => {
    try {
      const overview = await apiClient.getHubOverview();
      setHub(overview);
      setActiveDirectChannelId((prev) => {
        if (prev && overview.directChannels.some((c) => c.channelId === prev)) return prev;
        return overview.directChannels[0]?.channelId ?? null;
      });
    } catch {
      // ignore transient error
    }
  }, []);

  const refreshGitDiff = useCallback(async () => {
    try {
      const diff = await apiClient.getGitDiff();
      setGitDiff(diff);
    } catch {
      // ignore
    }
  }, []);

  const refreshDoctor = useCallback(async () => {
    const report = await apiClient.getDoctor();
    setDoctorReport(report);
    return report;
  }, []);

  const refreshMcpConfig = useCallback(async () => {
    const cfg = await apiClient.getMcpConfig();
    setMcpConfig(cfg);
    return cfg;
  }, []);

  const loadDirectChannel = useCallback(async (channelId: string) => {
    if (!channelId) return;
    try {
      const msgs = await apiClient.getDirectChannel(channelId);
      setDirectMessages((prev) => ({ ...prev, [channelId]: msgs }));
    } catch (err) {
      pushToast({
        level: 'error',
        title: '加载私聊记录失败',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, [pushToast]);

  const refreshRoles = useCallback(async () => {
    const roleList = await apiClient.getRoles();
    setRoles(roleList);
    return roleList;
  }, []);

  const refreshPipelines = useCallback(async () => {
    const pipelineList = await apiClient.getPipelines();
    setPipelines(pipelineList);
    return pipelineList;
  }, []);

  const savePipeline = useCallback(
    async (template: Omit<PipelineTemplate, 'builtin'>) => {
      const saved = await apiClient.createPipeline(template);
      await refreshPipelines();
      pushToast({
        level: 'success',
        title: '已保存流水线模板',
        message: `${saved.name}（${saved.steps.length} 步）已加入模板列表`,
      });
      return saved;
    },
    [pushToast, refreshPipelines],
  );

  const deletePipeline = useCallback(
    async (id: string) => {
      await apiClient.deletePipeline(id);
      setPipelines((prev) => prev.filter((p) => p.id !== id));
      pushToast({
        level: 'info',
        title: '已删除自定义模板',
        message: `流水线模板 ${id} 已移除`,
      });
    },
    [pushToast],
  );

  const refreshHubPlan = useCallback(async () => {
    try {
      const res = await apiClient.getHubPlan();
      setPlanContent(res.content ?? '');
      return res.content ?? '';
    } catch {
      return '';
    }
  }, []);

  const loadDiscussion = useCallback(async (roomId: string) => {
    if (!roomId) return null;
    if (activeDiscussionIdRef.current === roomId) {
      setDiscussionLoading(true);
    }
    try {
      const room = await apiClient.getDiscussion(roomId);
      applyDiscussionRoom(room);
      return room;
    } catch (err) {
      if (activeDiscussionIdRef.current === roomId) {
        pushToast({
          level: 'error',
          title: '加载讨论话题失败',
          message: err instanceof Error ? err.message : String(err),
        });
      }
      return null;
    } finally {
      if (activeDiscussionIdRef.current === roomId) {
        setDiscussionLoading(false);
      }
    }
  }, [applyDiscussionRoom, pushToast]);

  const refreshDiscussions = useCallback(async () => {
    try {
      const list = await apiClient.getDiscussions();
      setDiscussions((prev) => mergeDiscussionSummaryList(prev, list));
      return list;
    } catch {
      return [];
    }
  }, []);

  const refreshAll = useCallback(async () => {
    try {
      const [wsInfo, agentList, roleList, pipelineList, runList, hubOverview, diff, discussionList, planRes] =
        await Promise.all([
          apiClient.getWorkspace().catch(() => null),
          apiClient.getAgents().catch(() => []),
          apiClient.getRoles().catch(() => []),
          apiClient.getPipelines().catch(() => []),
          apiClient.getRuns().catch(() => null),
          apiClient.getHubOverview().catch(() => null),
          apiClient.getGitDiff().catch(() => null),
          apiClient.getDiscussions().catch(() => [] as DiscussionRoomSummary[]),
          apiClient.getHubPlan().catch(() => ({ targetPath: '.agent-hub/public/plan.md', content: '' })),
        ]);
      if (wsInfo) {
        setWorkspace(wsInfo);
        workspacePathRef.current = wsInfo.currentPath;
      }
      setAgents(agentList);
      setRoles(roleList);
      setPipelines(pipelineList);
      setDiscussions((prev) => mergeDiscussionSummaryList(prev, discussionList));
      setPlanContent(planRes.content ?? '');
      const currentRoomId = activeDiscussionIdRef.current;
      const nextRoomId =
        currentRoomId && discussionList.some((d) => d.id === currentRoomId)
          ? currentRoomId
          : discussionList[0]?.id ?? null;
      if (nextRoomId !== currentRoomId) {
        activeDiscussionIdRef.current = nextRoomId;
        setActiveDiscussionIdState(nextRoomId);
        if (!nextRoomId) setActiveDiscussion(null);
      } else if (currentRoomId) {
        void loadDiscussion(currentRoomId);
      }
      if (runList) {
        setRuns((previous) => {
          const liveRuns = new Map(previous.map((run) => [run.id, run]));
          return runList.map((snapshot) => {
            const live = liveRuns.get(snapshot.id);
            return live && live.updatedAt > snapshot.updatedAt ? live : snapshot;
          });
        });
        setActiveRunIdState((prev) => {
          if (prev && runList.some((r) => r.id === prev)) return prev;
          if (!runSelectionInitializedRef.current) {
            runSelectionInitializedRef.current = true;
            const live = runList.find(
              (r) =>
                r.status === 'running' ||
                r.status === 'waiting_human' ||
                r.status === 'waiting_worker' ||
                r.status === 'paused' ||
                r.status === 'pausing',
            );
            return live?.id ?? null;
          }
          return null;
        });
      }
      if (hubOverview) {
        setHub(hubOverview);
        setActiveDirectChannelId((prev) => {
          if (prev && hubOverview.directChannels.some((c) => c.channelId === prev)) return prev;
          return hubOverview.directChannels[0]?.channelId ?? null;
        });
      }
      if (diff) setGitDiff(diff);
    } finally {
      setLoading(false);
    }
  }, [loadDiscussion]);

  // 初始化数据 + WebSocket 自动重连
  useEffect(() => {
    void refreshAll();
    void refreshDoctor().catch(() => undefined);
    void refreshMcpConfig().catch(() => undefined);
  }, [refreshAll, refreshDoctor, refreshMcpConfig]);

  const connectWs = useCallback(async () => {
    const generation = ++connectionGenerationRef.current;
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (wsRef.current && wsRef.current.readyState <= WebSocket.OPEN) {
      wsRef.current.close();
    }

    setWsStatus('connecting');
    const reconnect = () => {
      if (generation !== connectionGenerationRef.current) return;
      setWsStatus('disconnected');
      const attempt = reconnectAttemptRef.current++;
      const delay = Math.min(1000 * Math.pow(1.6, attempt), 12000);
      reconnectTimerRef.current = window.setTimeout(() => void connectWs(), delay);
    };
    try {
      await ensureConsoleSession(true);
    } catch {
      reconnect();
      return;
    }
    if (generation !== connectionGenerationRef.current) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      if (generation !== connectionGenerationRef.current) return;
      if (reconnectAttemptRef.current > 0) void refreshAll();
      void apiClient.getStandbyWorkers().then((workers) => {
        if (generation === connectionGenerationRef.current) setStandbyWorkers(workers);
      }).catch(() => undefined);
      reconnectAttemptRef.current = 0;
      setWsStatus('connected');
    };

    ws.onmessage = (event) => {
      if (generation !== connectionGenerationRef.current) return;
      try {
        const envelope = JSON.parse(event.data as string) as WsEnvelope<unknown>;
        switch (envelope.type) {
          case 'run:updated': {
            const run = envelope.payload as RunRecord;
            setRuns((prev) => upsertRun(prev, run));
            if (
              !userClearedRunRef.current &&
              (run.status === 'running' || run.status === 'waiting_worker' || run.status === 'waiting_human')
            ) {
              setActiveRunIdState((prev) => prev || run.id);
            }
            if (run.status === 'completed' || run.status === 'waiting_human' || run.status === 'failed') {
              void refreshGitDiff();
              void refreshHub();
            }
            break;
          }
          case 'standby:updated': {
            setStandbyWorkers(envelope.payload as StandbyWorkerInfo[]);
            break;
          }
          case 'agent:event': {
            const ev = envelope.payload as AgentEvent;
            setRuns((prev) => appendAgentEvent(prev, ev));
            if (ev.type === 'file_changed') {
              void refreshGitDiff();
            }
            break;
          }
          case 'hub:public_message': {
            const msg = envelope.payload as PublicMessage;
            setHub((prev) => {
              if (!prev) return prev;
              if (prev.publicMessages.some((m) => m.id === msg.id)) return prev;
              return {
                ...prev,
                publicMessages: [...prev.publicMessages, msg],
              };
            });
            break;
          }
          case 'hub:direct_message': {
            const msg = envelope.payload as DirectMessage;
            setDirectMessages((prev) => {
              const existing = prev[msg.channelId] ?? [];
              if (existing.some((m) => m.id === msg.id)) return prev;
              return {
                ...prev,
                [msg.channelId]: [...existing, msg],
              };
            });
            setHub((prev) => {
              if (!prev) return prev;
              const existingIdx = prev.directChannels.findIndex((c) => c.channelId === msg.channelId);
              const nextChannels = [...prev.directChannels];
              if (existingIdx >= 0) {
                const target = nextChannels[existingIdx];
                nextChannels[existingIdx] = {
                  ...target,
                  messageCount: target.messageCount + 1,
                  lastMessagePreview: msg.content.slice(0, 80),
                  updatedAt: msg.timestamp,
                };
              } else {
                nextChannels.unshift({
                  channelId: msg.channelId,
                  participants: [msg.fromAgentId, msg.toAgentId],
                  messageCount: 1,
                  lastMessagePreview: msg.content.slice(0, 80),
                  updatedAt: msg.timestamp,
                });
              }
              return { ...prev, directChannels: nextChannels };
            });
            break;
          }
          case 'hub:index_updated': {
            void refreshHub();
            void refreshHubPlan();
            break;
          }
          case 'discussion:updated': {
            const summary = envelope.payload as DiscussionRoomSummary;
            if (!sameWorkspacePath(summary.workspacePath, workspacePathRef.current)) break;
            setDiscussions((prev) => upsertDiscussionSummary(prev, summary));
            setActiveDiscussion((prev) => {
              if (activeDiscussionIdRef.current !== summary.id) return prev;
              return mergeDiscussionSummaryIntoRoom(prev, summary);
            });
            const currentRoom = activeDiscussionRef.current;
            const isNotStale =
              !currentRoom ||
              currentRoom.id !== summary.id ||
              getDiscussionRevision(summary) >= getDiscussionRevision(currentRoom);
            if (isNotStale && summary.status !== 'running') {
              setDiscussionStream((prev) => (prev?.roomId === summary.id ? null : prev));
            }
            break;
          }
          case 'discussion:message': {
            const msg = envelope.payload as DiscussionMessage & { workspacePath?: string };
            if (!sameWorkspacePath(msg.workspacePath, workspacePathRef.current)) break;
            setActiveDiscussion((prev) => {
              if (activeDiscussionIdRef.current !== msg.roomId) return prev;
              return mergeDiscussionMessageIntoRoom(prev, msg);
            });
            setDiscussionStream((prev) =>
              prev && prev.roomId === msg.roomId && (!msg.agentId || prev.agentId === msg.agentId)
                ? null
                : prev,
            );
            break;
          }
          case 'discussion:stream': {
            const ev = envelope.payload as Omit<DiscussionStreamEvent, 'timestamp'>;
            if (!sameWorkspacePath(ev.workspacePath, workspacePathRef.current)) break;
            if (activeDiscussionIdRef.current === ev.roomId) {
              setDiscussionStream({
                ...ev,
                timestamp: envelope.timestamp || new Date().toISOString(),
              });
            }
            break;
          }
          case 'notification': {
            const notif = envelope.payload as RelayNotification;
            pushToast(notif);
            break;
          }
        }
      } catch {
        // 忽略非法 JSON 帧
      }
    };

    ws.onerror = () => {
      if (generation === connectionGenerationRef.current) setWsStatus('disconnected');
    };

    ws.onclose = reconnect;
  }, [pushToast, refreshAll, refreshGitDiff, refreshHub, refreshHubPlan]);

  const disconnectWs = useCallback(() => {
    connectionGenerationRef.current += 1;
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    wsRef.current?.close();
    wsRef.current = null;
    setWsStatus('disconnected');
  }, []);

  useEffect(() => {
    const restoreFromCache = (event: PageTransitionEvent) => {
      if (event.persisted) void connectWs();
    };
    window.addEventListener('pagehide', disconnectWs);
    window.addEventListener('pageshow', restoreFromCache);
    void connectWs();
    return () => {
      window.removeEventListener('pagehide', disconnectWs);
      window.removeEventListener('pageshow', restoreFromCache);
      disconnectWs();
    };
  }, [connectWs, disconnectWs]);

  useEffect(() => {
    if (activeDirectChannelId) {
      void loadDirectChannel(activeDirectChannelId);
    }
  }, [activeDirectChannelId, loadDirectChannel]);

  useEffect(() => {
    if (!activeDiscussionId) {
      setActiveDiscussion(null);
      setDiscussionStream(null);
      return;
    }
    setDiscussionStream(null);
    void loadDiscussion(activeDiscussionId);
  }, [activeDiscussionId, loadDiscussion]);

  const activeRun = useMemo(
    () => (activeRunId ? runs.find((r) => r.id === activeRunId) ?? null : null),
    [runs, activeRunId],
  );

  // Actions
  const switchWorkspace = useCallback(
    async (path: string) => {
      const info = await apiClient.switchWorkspace(path);
      setWorkspace(info);
      workspacePathRef.current = info.currentPath;
      setDirectMessages({});
      setDiscussions([]);
      setActiveDiscussionId(null);
      const [, , discussionList] = await Promise.all([
        refreshHub(),
        refreshGitDiff(),
        refreshDiscussions(),
        refreshHubPlan(),
      ]);
      if (discussionList[0]) {
        setActiveDiscussionId(discussionList[0].id);
      }
      pushToast({
        level: 'success',
        title: '工作区已切换',
        message: `已初始化 .agent-hub/：${info.currentPath}`,
      });
      return info;
    },
    [pushToast, refreshDiscussions, refreshGitDiff, refreshHub, refreshHubPlan],
  );

  const launchRun = useCallback(
    async (payload: CreateRunRequest) => {
      const run = await apiClient.createRun(payload);
      setRuns((prev) => upsertRun(prev, run));
      setActiveRunId(run.id);
      setNavSection('mission');
      pushToast({
        level: 'info',
        title: '任务已启动',
        message: `${run.pipelineName} 已开始执行`,
        runId: run.id,
      });
      return run;
    },
    [pushToast],
  );

  const resumeRun = useCallback(
    async (runId: string, payload: ResumeRunRequest) => {
      const updated = await apiClient.resumeRun(runId, payload);
      setRuns((prev) => upsertRun(prev, updated));
      return updated;
    },
    [],
  );

  const pauseRun = useCallback(async (runId: string) => {
    const updated = await apiClient.pauseRun(runId);
    setRuns((prev) => upsertRun(prev, updated));
    return updated;
  }, []);

  const cancelRun = useCallback(async (runId: string) => {
    const updated = await apiClient.cancelRun(runId);
    setRuns((prev) => upsertRun(prev, updated));
    return updated;
  }, []);

  const saveHubRules = useCallback(
    async (content: string) => {
      await apiClient.updateHubRules(content);
      setHub((prev) => (prev ? { ...prev, rulesContent: content } : prev));
      pushToast({
        level: 'success',
        title: '项目共识已保存',
        message: '.agent-hub/public/rules.md 已更新',
      });
    },
    [pushToast],
  );

  const sendPublicBroadcast = useCallback(
    async (content: string, pin?: boolean) => {
      const msg = await apiClient.broadcastPublicMessage(content, pin);
      setHub((prev) => {
        if (!prev) return prev;
        if (prev.publicMessages.some((m) => m.id === msg.id)) return prev;
        return { ...prev, publicMessages: [...prev.publicMessages, msg] };
      });
      return msg;
    },
    [],
  );

  const clearPublicMessages = useCallback(
    async (options?: { keepPinned?: boolean; onlyCompletedRuns?: boolean }) => {
      const res = await apiClient.clearPublicMessages(options);
      setHub(res.overview);
      pushToast({
        level: 'info',
        title: '公共区广场已清理',
        message:
          res.removedCount > 0
            ? `已清除 ${res.removedCount} 条消息，剩余 ${res.remainingCount} 条（rules.md 与历史任务原文未受影响）`
            : '当前没有符合清理条件的消息',
      });
      return res;
    },
    [pushToast],
  );

  const deletePublicMessage = useCallback(
    async (id: string) => {
      const res = await apiClient.deletePublicMessage(id);
      setHub(res.overview);
      pushToast({
        level: 'info',
        title: '已删除公共区消息',
        message: '该条公共区消息已移除',
      });
    },
    [pushToast],
  );

  const updateAgent = useCallback(
    async (id: string, patch: Partial<AgentConfig>) => {
      const updated = await apiClient.updateAgent(id, patch);
      setAgents((prev) => prev.map((a) => (a.id === id ? updated : a)));
      pushToast({
        level: 'success',
        title: '成员配置已更新',
        message: `${updated.name} 设置已生效`,
      });
      return updated;
    },
    [pushToast],
  );

  const createAgent = useCallback(
    async (payload: CreateAgentPayload) => {
      const created = await apiClient.createAgent(payload);
      setAgents((prev) => [...prev, created]);
      pushToast({
        level: 'success',
        title: '已添加自定义 Agent',
        message: `${created.name} (${created.driver}) 已就绪`,
      });
      return created;
    },
    [pushToast],
  );

  const deleteAgent = useCallback(
    async (id: string) => {
      await apiClient.deleteAgent(id);
      setAgents((prev) => prev.filter((a) => a.id !== id));
      pushToast({
        level: 'info',
        title: '已移除自定义 Agent',
        message: `Agent ${id} 已删除`,
      });
    },
    [pushToast],
  );

  const createRole = useCallback(
    async (payload: CreateRolePayload) => {
      const created = await apiClient.createRole(payload);
      setRoles((prev) => [...prev, created]);
      pushToast({
        level: 'success',
        title: '已新增角色帽子',
        message: `「${created.name}」已加入帽子库`,
      });
      return created;
    },
    [pushToast],
  );

  const updateRole = useCallback(
    async (id: string, patch: Partial<RolePreset>) => {
      const updated = await apiClient.updateRole(id, patch);
      setRoles((prev) => prev.map((r) => (r.id === id ? updated : r)));
      pushToast({
        level: 'success',
        title: '角色帽子已更新',
        message: `「${updated.name}」已保存`,
      });
      return updated;
    },
    [pushToast],
  );

  const deleteRole = useCallback(
    async (id: string) => {
      await apiClient.deleteRole(id);
      setRoles((prev) => prev.filter((r) => r.id !== id));
      pushToast({
        level: 'info',
        title: '已删除自定义帽子',
        message: `角色帽子 ${id} 已移除`,
      });
    },
    [pushToast],
  );

  const createDiscussion = useCallback(
    async (payload?: CreateDiscussionRequest) => {
      const room = await apiClient.createDiscussion(payload);
      applyDiscussionRoom(room, { focus: true });
      return room;
    },
    [applyDiscussionRoom],
  );

  const updateDiscussion = useCallback(
    async (roomId: string, payload: UpdateDiscussionConfigRequest) => {
      const updated = await apiClient.updateDiscussion(roomId, payload);
      applyDiscussionRoom(updated);
      return updated;
    },
    [applyDiscussionRoom],
  );

  const deleteDiscussion = useCallback(
    async (roomId: string) => {
      await apiClient.deleteDiscussion(roomId);
      const remaining = discussionsRef.current.filter((d) => d.id !== roomId);
      setDiscussions((prev) => prev.filter((d) => d.id !== roomId));
      if (activeDiscussionIdRef.current === roomId) {
        setActiveDiscussionId(remaining[0]?.id ?? null);
      }
      pushToast({
        level: 'info',
        title: '已删除讨论话题',
        message: '该话题记录已移除',
      });
    },
    [pushToast, setActiveDiscussionId],
  );

  const sendDiscussionMessage = useCallback(
    async (roomId: string, payload: SendDiscussionMessageRequest) => {
      const res = await apiClient.sendDiscussionMessage(roomId, payload);
      applyDiscussionRoom(res.room);
      return res;
    },
    [applyDiscussionRoom],
  );

  const stopDiscussion = useCallback(
    async (roomId: string) => {
      const updated = await apiClient.stopDiscussion(roomId);
      applyDiscussionRoom(updated);
      return updated;
    },
    [applyDiscussionRoom],
  );

  const pinDiscussionMessage = useCallback(
    async (roomId: string, messageId: string, pinned: boolean) => {
      const updated = await apiClient.pinDiscussionMessage(roomId, { messageId, pinned });
      applyDiscussionRoom(updated);
      return updated;
    },
    [applyDiscussionRoom],
  );

  const createDiscussionTaskDraft = useCallback(
    async (
      roomId: string,
      payload: {
        mode: 'direct' | 'summarize' | 'plan';
        messageIds?: string[];
        synthesizerAgentId?: string;
      },
    ) => {
      return apiClient.createTaskFromDiscussion(roomId, payload);
    },
    [],
  );

  const discussRun = useCallback(
    async (runId: string, payload?: { roomId?: string; question?: string }) => {
      const room = await apiClient.discussRun(runId, payload);
      applyDiscussionRoom(room, { focus: true });
      setNavSection('discussion');
      void loadDiscussion(room.id);
      void refreshDiscussions();
      pushToast({
        level: 'info',
        title: '已转交圆桌讨论',
        message: `已切换至「${room.title}」`,
      });
      return room;
    },
    [applyDiscussionRoom, loadDiscussion, pushToast, refreshDiscussions],
  );

  const returnDiscussionToRun = useCallback(
    async (
      roomId: string,
      payload: { linkId: string; feedback: string; nextAgentId?: AgentId },
    ) => {
      const updatedRun = await apiClient.returnDiscussionToRun(roomId, payload);
      setRuns((prev) => upsertRun(prev, updatedRun));
      setActiveRunId(updatedRun.id);
      setNavSection('mission');
      void loadDiscussion(roomId);
      void refreshDiscussions();
      pushToast({
        level: 'success',
        title: '已带回原任务重跑',
        message: `${updatedRun.pipelineName} 已收到反馈并继续执行`,
        runId: updatedRun.id,
      });
      return updatedRun;
    },
    [loadDiscussion, pushToast, refreshDiscussions, setActiveRunId],
  );

  const askDiscussionExecutor = useCallback(
    async (roomId: string, payload: { linkId: string; stepId: string; question: string }) => {
      const updated = await apiClient.askDiscussionExecutor(roomId, payload);
      applyDiscussionRoom(updated);
      return updated;
    },
    [applyDiscussionRoom],
  );

  const distillDiscussion = useCallback(
    async (roomId: string, payload: DistillDiscussionRequest) => {
      return apiClient.distillDiscussion(roomId, payload);
    },
    [],
  );

  const saveWorkspaceDoc = useCallback(
    async (payload: SaveWorkspaceDocRequest) => {
      const res = await apiClient.saveWorkspaceDoc(payload);
      if (payload.target === 'plan') {
        setPlanContent(payload.content);
      } else if (payload.target === 'rules') {
        setHub((prev) => (prev ? { ...prev, rulesContent: payload.content } : prev));
      }
      await refreshHub();
      pushToast({
        level: 'success',
        title: '文档已写入工作区',
        message: `已保存至 ${res.targetPath}`,
      });
      return res;
    },
    [pushToast, refreshHub],
  );

  const triggerGitSnapshot = useCallback(async () => {
    const res = await apiClient.createGitSnapshot();
    await refreshGitDiff();
    pushToast({
      level: 'success',
      title: 'Git 快照完成',
      message: res.message || res.snapshot || '已记录当前工作区状态',
    });
  }, [pushToast, refreshGitDiff]);

  return {
    loading,
    wsStatus,
    reconnectWs: connectWs,
    disconnectWs,
    workspace,
    switchWorkspace,
    agents,
    updateAgent,
    createAgent,
    deleteAgent,
    roles,
    refreshRoles,
    createRole,
    updateRole,
    deleteRole,
    pipelines,
    refreshPipelines,
    savePipeline,
    deletePipeline,
    runs,
    standbyWorkers,
    activeRun,
    activeRunId,
    setActiveRunId,
    launchRun,
    resumeRun,
    pauseRun,
    cancelRun,
    hub,
    planContent,
    refreshHub,
    refreshHubPlan,
    saveHubRules,
    saveWorkspaceDoc,
    sendPublicBroadcast,
    clearPublicMessages,
    deletePublicMessage,
    discussions,
    activeDiscussionId,
    activeDiscussion,
    discussionLoading,
    discussionStream,
    setActiveDiscussionId,
    refreshDiscussions,
    createDiscussion,
    updateDiscussion,
    deleteDiscussion,
    sendDiscussionMessage,
    stopDiscussion,
    distillDiscussion,
    pinDiscussionMessage,
    createDiscussionTaskDraft,
    discussRun,
    returnDiscussionToRun,
    askDiscussionExecutor,
    directMessages,
    activeDirectChannelId,
    setActiveDirectChannelId,
    loadDirectChannel,
    gitDiff,
    refreshGitDiff,
    triggerGitSnapshot,
    doctorReport,
    refreshDoctor,
    mcpConfig,
    refreshMcpConfig,
    toasts,
    pushToast,
    dismissToast,
    navSection,
    setNavSection,
  };
}
