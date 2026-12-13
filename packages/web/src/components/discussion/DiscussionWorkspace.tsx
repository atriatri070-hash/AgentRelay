import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  AtSign,
  CheckCircle2,
  CheckSquare,
  CornerUpLeft,
  ExternalLink,
  EyeOff,
  FileText,
  HelpCircle,
  Link2,
  ListTodo,
  Loader2,
  MessageSquarePlus,
  MessagesSquare,
  PanelLeft,
  Pin,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import type {
  AgentConfig,
  AgentId,
  CreateDiscussionRequest,
  DiscussionMessage,
  DiscussionPermissionLevel,
  DiscussionRoom,
  DiscussionRoomSummary,
  DiscussionStatus,
  DiscussionTaskDraft,
  DistillDiscussionRequest,
  DistillDiscussionResponse,
  DoctorReport,
  HubOverview,
  PublicMessage,
  RolePreset,
  RunDiscussionLink,
  RunRecord,
  SaveWorkspaceDocRequest,
  SaveWorkspaceDocResponse,
  SendDiscussionMessageRequest,
  UpdateDiscussionConfigRequest,
} from '@agent-relay/shared';
import type { DiscussionStreamEvent } from '../../hooks/useRelayStore';
import { formatTime, getAgentVisual } from '../../utils/agentStyle';
import { AgentAvatar } from '../ui/AgentAvatar';
import { RoleIcon } from '../ui/RoleIcon';
import {
  DiscussionComposer,
  isAgentDiscussionSupported,
  type DiscussionParticipantDraft,
} from './DiscussionComposer';
import {
  AskExecutorModal,
  DiscussionToTaskModal,
  ReturnToRunModal,
  type DiscussionTaskMode,
} from './DiscussionModals';
import { WorkspaceDocsDrawer, type WorkspaceDrawerTab } from './WorkspaceDocsDrawer';

interface DiscussionWorkspaceProps {
  agents: AgentConfig[];
  roles: RolePreset[];
  runs: RunRecord[];
  doctorReport?: DoctorReport | null;
  hub: HubOverview | null;
  planContent: string;
  discussions: DiscussionRoomSummary[];
  activeDiscussionId: string | null;
  activeDiscussion: DiscussionRoom | null;
  discussionLoading: boolean;
  discussionStream: DiscussionStreamEvent | null;
  onUpdateAgent?: (id: string, patch: Partial<AgentConfig>) => Promise<AgentConfig>;
  onSelectDiscussion: (id: string | null) => void;
  onCreateDiscussion: (payload?: CreateDiscussionRequest) => Promise<DiscussionRoom>;
  onUpdateDiscussion: (
    roomId: string,
    payload: UpdateDiscussionConfigRequest,
  ) => Promise<DiscussionRoom>;
  onDeleteDiscussion: (roomId: string) => Promise<void>;
  onSendMessage: (
    roomId: string,
    payload: SendDiscussionMessageRequest,
  ) => Promise<{ room: DiscussionRoom; userMessage: DiscussionMessage }>;
  onStopDiscussion: (roomId: string) => Promise<DiscussionRoom>;
  onPinMessage: (
    roomId: string,
    messageId: string,
    pinned: boolean,
  ) => Promise<DiscussionRoom>;
  onCreateTaskDraft: (
    roomId: string,
    payload: {
      mode: DiscussionTaskMode;
      messageIds?: string[];
      synthesizerAgentId?: string;
    },
  ) => Promise<DiscussionTaskDraft>;
  onApplyTaskDraft: (draft: DiscussionTaskDraft) => void;
  onReturnToRun: (
    roomId: string,
    payload: { linkId: string; feedback: string; nextAgentId?: AgentId },
  ) => Promise<RunRecord>;
  onAskExecutor: (
    roomId: string,
    payload: { linkId: string; stepId: string; question: string },
  ) => Promise<DiscussionRoom>;
  onJumpToRun: (runId: string) => void;
  onDistillDiscussion: (
    roomId: string,
    payload: DistillDiscussionRequest,
  ) => Promise<DistillDiscussionResponse>;
  onRefreshHub: () => Promise<void>;
  onRefreshPlan: () => Promise<string>;
  onSaveWorkspaceDoc: (payload: SaveWorkspaceDocRequest) => Promise<SaveWorkspaceDocResponse>;
  onBroadcastPublic: (content: string, pin?: boolean) => Promise<PublicMessage>;
  onClearPublicMessages: (options?: {
    keepPinned?: boolean;
    onlyCompletedRuns?: boolean;
  }) => Promise<{ removedCount: number; remainingCount: number }>;
  onDeletePublicMessage: (id: string) => Promise<void>;
  onStartMissionWithPlan: (planText: string, docPath: string) => void;
  onGoToMission: () => void;
}

const STARTER_PROMPTS = [
  {
    label: '梳理项目架构与下一步优化',
    prompt: '先快速了解当前工作区的结构，大家一起聊聊目前架构里最值得优先优化的 2~3 个点，给出具体落地建议。',
  },
  {
    label: '讨论一个新需求的技术方案',
    prompt: '我准备做一个新功能，先不要写代码，请先帮我分析需求边界、模块拆分方案和主要技术风险。',
  },
  {
    label: '统一团队开发规范 → rules.md',
    prompt: '请基于当前仓库的代码风格和目录结构，一起讨论并对齐一份简洁实用的开发规范与红线清单，方便沉淀到 rules.md。',
  },
];

function getStatusPill(
  status: DiscussionStatus,
  currentTurns: number,
  maxTurns: number,
  participantCount: number,
): { label: string; className: string } | null {
  switch (status) {
    case 'running':
      return {
        label:
          participantCount > 1
            ? `自动讨论中 · ${currentTurns + 1}/${maxTurns} 棒`
            : '回复生成中…',
        className: 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]',
      };
    case 'stopping':
      return {
        label: '正在停止…',
        className: 'bg-[var(--status-danger-soft)] text-[var(--status-danger)]',
      };
    case 'consensus':
      return {
        label: '已达成共识',
        className: 'bg-[var(--status-success-soft)] text-[var(--status-success)]',
      };
    case 'waiting_human':
      return {
        label: '等待你拍板',
        className: 'bg-[var(--status-warning-soft)] text-[var(--status-warning)]',
      };
    case 'stopped':
      return {
        label: '已手动停止',
        className: 'bg-[var(--status-neutral-soft)] text-[var(--text-secondary)]',
      };
    case 'failed':
      return {
        label: '发言异常',
        className: 'bg-[var(--status-danger-soft)] text-[var(--status-danger)]',
      };
    default:
      return null;
  }
}

export const DiscussionWorkspace: React.FC<DiscussionWorkspaceProps> = ({
  agents,
  roles,
  runs,
  doctorReport,
  hub,
  planContent,
  discussions,
  activeDiscussionId,
  activeDiscussion,
  discussionLoading,
  discussionStream,
  onUpdateAgent,
  onSelectDiscussion,
  onCreateDiscussion,
  onUpdateDiscussion,
  onDeleteDiscussion,
  onSendMessage,
  onStopDiscussion,
  onPinMessage,
  onCreateTaskDraft,
  onApplyTaskDraft,
  onReturnToRun,
  onAskExecutor,
  onJumpToRun,
  onDistillDiscussion,
  onRefreshHub,
  onRefreshPlan,
  onSaveWorkspaceDoc,
  onBroadcastPublic,
  onClearPublicMessages,
  onDeletePublicMessage,
  onStartMissionWithPlan,
  onGoToMission,
}) => {
  const [topicsOpen, setTopicsOpen] = useState(true);
  const [docsOpen, setDocsOpen] = useState(false);
  const [docsTab, setDocsTab] = useState<WorkspaceDrawerTab>('plan');
  const [submitting, setSubmitting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [externalDraft, setExternalDraft] = useState<string | undefined>(undefined);
  const [deletingRoomId, setDeletingRoomId] = useState<string | null>(null);
  const [pinningMessageId, setPinningMessageId] = useState<string | null>(null);
  const [selectedMessageIds, setSelectedMessageIds] = useState<string[]>([]);
  const [taskModalOpen, setTaskModalOpen] = useState(false);
  const [activeOpenLinkId, setActiveOpenLinkId] = useState<string | null>(null);
  const [returnModalLink, setReturnModalLink] = useState<RunDiscussionLink | null>(null);
  const [askModalLink, setAskModalLink] = useState<RunDiscussionLink | null>(null);

  // Local draft config when no active room is selected yet (zero-friction instant start)
  const [draftPermissionLevel, setDraftPermissionLevel] =
    useState<DiscussionPermissionLevel>('full');

  const defaultParticipant = useMemo<DiscussionParticipantDraft[]>(() => {
    const supported = agents.filter((a) => isAgentDiscussionSupported(a, draftPermissionLevel));
    if (supported.length > 0) return [{ agentId: supported[0].id }];
    return [];
  }, [agents, draftPermissionLevel]);

  const [draftParticipants, setDraftParticipants] =
    useState<DiscussionParticipantDraft[]>(defaultParticipant);
  const [draftRolesEnabled, setDraftRolesEnabled] = useState(false);
  const [draftMaxTurns, setDraftMaxTurns] = useState(6);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!activeDiscussion && draftParticipants.length === 0 && defaultParticipant.length > 0) {
      setDraftParticipants(defaultParticipant);
    }
  }, [activeDiscussion, defaultParticipant, draftParticipants.length]);

  useEffect(() => {
    setSelectedMessageIds([]);
    setActiveOpenLinkId(null);
    setReturnModalLink(null);
    setAskModalLink(null);
    setTaskModalOpen(false);
  }, [activeDiscussionId]);

  useEffect(() => {
    if (!activeDiscussion) return;
    const validIds = new Set(activeDiscussion.messages.map((m) => m.id));
    setSelectedMessageIds((prev) => {
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [activeDiscussion]);

  const roomLinks = activeDiscussion?.links ?? [];
  const openLinks = useMemo(
    () => roomLinks.filter((l) => l.status === 'open'),
    [roomLinks],
  );
  const closedLinks = useMemo(
    () => roomLinks.filter((l) => l.status !== 'open'),
    [roomLinks],
  );
  const activeOpenLink = useMemo(
    () => openLinks.find((l) => l.id === activeOpenLinkId) ?? openLinks[0] ?? null,
    [openLinks, activeOpenLinkId],
  );

  const selectedIdSet = useMemo(() => new Set(selectedMessageIds), [selectedMessageIds]);
  const pinnedMessageIds = useMemo(
    () => (activeDiscussion ? activeDiscussion.messages.filter((m) => m.pinned).map((m) => m.id) : []),
    [activeDiscussion],
  );

  const toggleSelectMessage = (messageId: string) => {
    setSelectedMessageIds((prev) =>
      prev.includes(messageId) ? prev.filter((id) => id !== messageId) : [...prev, messageId],
    );
  };

  const handleTogglePin = async (msg: DiscussionMessage) => {
    if (!activeDiscussion || pinningMessageId === msg.id) return;
    setPinningMessageId(msg.id);
    setSendError(null);
    try {
      await onPinMessage(activeDiscussion.id, msg.id, !msg.pinned);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : '更新置顶状态失败');
    } finally {
      setPinningMessageId(null);
    }
  };

  const currentParticipants: DiscussionParticipantDraft[] = activeDiscussion
    ? activeDiscussion.participants.map((p) => ({
        agentId: p.agentId,
        roleId: p.roleId,
        model: p.model,
        reasoningEffort: p.reasoningEffort,
      }))
    : draftParticipants;

  const currentRolesEnabled = activeDiscussion ? activeDiscussion.rolesEnabled : draftRolesEnabled;
  const currentPermissionLevel: DiscussionPermissionLevel =
    activeDiscussion?.permissionLevel ?? draftPermissionLevel;
  const currentMaxTurns = activeDiscussion ? activeDiscussion.maxTurns : draftMaxTurns;
  const currentStatus: DiscussionStatus = activeDiscussion?.status ?? 'idle';
  const isRunning = currentStatus === 'running' || currentStatus === 'stopping';

  // Auto-scroll when messages arrive or active speaker updates
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activeDiscussion?.messages.length, activeDiscussion?.activeAgentId, discussionStream?.content]);

  const syncConfigUpdate = async (patch: UpdateDiscussionConfigRequest) => {
    setSendError(null);
    if (!activeDiscussion) {
      if (patch.participants) setDraftParticipants(patch.participants);
      if (patch.rolesEnabled !== undefined) setDraftRolesEnabled(patch.rolesEnabled);
      if (patch.permissionLevel !== undefined) setDraftPermissionLevel(patch.permissionLevel);
      if (patch.maxTurns !== undefined) setDraftMaxTurns(patch.maxTurns);
      return;
    }
    try {
      await onUpdateDiscussion(activeDiscussion.id, patch);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : '更新讨论配置失败');
    }
  };

  const handleChangePermissionLevel = (nextLevel: DiscussionPermissionLevel) => {
    if (nextLevel === 'readonly') {
      const compatible = currentParticipants.filter((p) => {
        const agent = agents.find((a) => a.id === p.agentId);
        return agent ? isAgentDiscussionSupported(agent, 'readonly') : false;
      });
      if (compatible.length === 0) {
        setSendError('当前已选成员暂不支持只读沙箱，请先加入支持只读的成员（如 Antigravity / Codex / Claude）再切换');
        return;
      }
      if (compatible.length < currentParticipants.length) {
        void syncConfigUpdate({ permissionLevel: nextLevel, participants: compatible });
        return;
      }
    }
    void syncConfigUpdate({ permissionLevel: nextLevel });
  };

  const handleNewTopic = () => {
    setSendError(null);
    onSelectDiscussion(null);
    if (activeDiscussion) {
      setDraftParticipants(
        activeDiscussion.participants.map((p) => ({
          agentId: p.agentId,
          roleId: p.roleId,
          model: p.model,
          reasoningEffort: p.reasoningEffort,
        })),
      );
      setDraftRolesEnabled(activeDiscussion.rolesEnabled);
      setDraftPermissionLevel(activeDiscussion.permissionLevel ?? 'full');
      setDraftMaxTurns(activeDiscussion.maxTurns);
    }
  };

  const handleSend = async (
    content: string,
    options?: { independent?: boolean; mentionAgentIds?: AgentId[] },
  ) => {
    setSubmitting(true);
    setSendError(null);
    try {
      let roomId = activeDiscussion?.id;
      if (!roomId) {
        const created = await onCreateDiscussion({
          participants: currentParticipants,
          rolesEnabled: currentRolesEnabled,
          permissionLevel: currentPermissionLevel,
          maxTurns: currentMaxTurns,
        });
        roomId = created.id;
      }
      await onSendMessage(roomId, {
        content,
        ...(options?.independent ? { independent: true } : {}),
        ...(options?.mentionAgentIds && options.mentionAgentIds.length > 0
          ? { mentionAgentIds: options.mentionAgentIds }
          : {}),
        participants: currentParticipants,
        rolesEnabled: currentRolesEnabled,
        permissionLevel: currentPermissionLevel,
        maxTurns: currentMaxTurns,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '发送消息失败';
      setSendError(msg);
      throw err;
    } finally {
      setSubmitting(false);
    }
  };

  const handleStop = async () => {
    if (!activeDiscussion || stopping) return;
    setStopping(true);
    setSendError(null);
    try {
      await onStopDiscussion(activeDiscussion.id);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : '停止讨论失败');
    } finally {
      setStopping(false);
    }
  };

  const handleDeleteTopic = async (e: React.MouseEvent, roomId: string) => {
    e.stopPropagation();
    setDeletingRoomId(roomId);
    try {
      await onDeleteDiscussion(roomId);
    } finally {
      setDeletingRoomId(null);
    }
  };

  const statusPill = activeDiscussion
    ? getStatusPill(
        activeDiscussion.status,
        activeDiscussion.currentTurns,
        activeDiscussion.maxTurns,
        activeDiscussion.participants.length,
      )
    : null;

  const activeSpeakerVisual = activeDiscussion?.activeAgentId
    ? getAgentVisual(activeDiscussion.activeAgentId, agents)
    : null;

  const publicFeedCount = hub?.publicMessages.length ?? 0;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* 极简顶栏 */}
      <header className="flex h-13 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/60 px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={() => setTopicsOpen((v) => !v)}
            title={topicsOpen ? '收起话题列表' : '展开话题列表'}
            className={`rounded-[var(--radius-sm)] p-1.5 transition ${
              topicsOpen
                ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <PanelLeft className="h-4 w-4" />
          </button>

          <div className="flex min-w-0 items-center gap-2">
            <h1 className="truncate text-sm font-semibold text-[var(--text-primary)]">
              {activeDiscussion?.title || '新圆桌话题'}
            </h1>
            {statusPill && (
              <span
                className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${statusPill.className}`}
              >
                {isRunning && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
                {statusPill.label}
              </span>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={handleNewTopic}
            className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
            <span className="hidden @xl:inline">新话题</span>
          </button>

          <button
            type="button"
            disabled={!activeDiscussion || activeDiscussion.messages.length === 0}
            onClick={() => setTaskModalOpen(true)}
            title={
              selectedMessageIds.length > 0
                ? `将已选 ${selectedMessageIds.length} 条讨论转为执行任务`
                : '将本场讨论转为执行任务'
            }
            className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--accent-primary)]/45 bg-[var(--accent-primary)] px-2.5 py-1.5 text-xs font-medium text-white shadow-xs transition hover:bg-[var(--accent-primary-hover)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <ListTodo className="h-3.5 w-3.5" />
            <span>
              转为执行任务
              {selectedMessageIds.length > 0 ? ` (${selectedMessageIds.length})` : ''}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setDocsTab('plan');
              setDocsOpen(true);
            }}
            className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--accent-primary)]/40 bg-[var(--accent-primary-soft)] px-2.5 py-1.5 text-xs font-medium text-[var(--accent-primary)] transition hover:brightness-105"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span className="hidden @xl:inline">沉淀方案</span>
          </button>

          <button
            type="button"
            onClick={() => setDocsOpen((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-medium transition ${
              docsOpen
                ? 'border-[var(--border-strong)] bg-[var(--bg-active)] text-[var(--text-primary)]'
                : 'border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            <span className="hidden @2xl:inline">文档与战报</span>
            {publicFeedCount > 0 && (
              <span className="rounded-full bg-[var(--bg-hover)] px-1.5 py-0.2 font-mono text-[10px] text-[var(--text-muted)]">
                {publicFeedCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onGoToMission}
            title="前往指挥台选择流水线开工"
            className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)]"
          >
            <span>去开工</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {/* 主三栏容器：话题栏 + 居中对话流 + 右侧文档抽屉 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* 左侧可折叠话题列表 */}
        {topicsOpen && (
          <div className="flex h-full w-56 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/50">
            <div className="flex items-center justify-between px-3 py-2.5 text-[11px] font-medium text-[var(--text-muted)]">
              <span>话题记录 ({discussions.length})</span>
              <button
                type="button"
                onClick={handleNewTopic}
                className="text-[var(--accent-primary)] hover:underline"
              >
                + 新建
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3">
              {discussions.length === 0 ? (
                <div className="px-2 py-6 text-center text-[11px] text-[var(--text-muted)]">
                  直接发第一条消息即可创建话题
                </div>
              ) : (
                discussions.map((room) => {
                  const selected = room.id === activeDiscussionId;
                  const roomLive = room.status === 'running' || room.status === 'stopping';
                  const hasOpenLink = Boolean(room.links?.some((l) => l.status === 'open'));
                  return (
                    <div
                      key={room.id}
                      onClick={() => onSelectDiscussion(room.id)}
                      className={`group flex cursor-pointer flex-col gap-1.5 rounded-[var(--radius-sm)] px-2.5 py-2 transition ${
                        selected
                          ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="truncate text-xs font-medium">{room.title}</span>
                        <div className="flex shrink-0 items-center gap-1">
                          {hasOpenLink && (
                            <span
                              title="有关联暂停任务待带回"
                              className="rounded bg-[var(--status-warning-soft)] px-1 py-0.2 text-[9px] font-medium text-[var(--status-warning)]"
                            >
                              关联
                            </span>
                          )}
                          {roomLive && (
                            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent-primary)]" />
                          )}
                          <button
                            type="button"
                            disabled={deletingRoomId === room.id}
                            onClick={(e) => void handleDeleteTopic(e, room.id)}
                            title="删除话题"
                            className="rounded p-0.5 text-[var(--text-disabled)] opacity-0 transition hover:text-[var(--status-danger)] group-hover:opacity-100"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex items-center -space-x-1">
                          {room.participants.slice(0, 4).map((p) => (
                            <AgentAvatar
                              key={p.agentId}
                              agentId={p.agentId}
                              agents={agents}
                              size="xs"
                              className="ring-1 ring-[var(--bg-sidebar)]"
                            />
                          ))}
                        </div>
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                          {room.messageCount} 条
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* 中间居中聊天主区 */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* 仅当房间存在关联任务时显示的轻量上下文条（非常驻面板） */}
          {activeDiscussion && roomLinks.length > 0 && (
            <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/55 px-4 py-2">
              <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-2 text-xs">
                {activeOpenLink ? (
                  <>
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--status-warning-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--status-warning)]">
                        <Link2 className="h-3 w-3" />
                        待带回任务
                      </span>
                      {openLinks.length > 1 ? (
                        <div className="flex flex-wrap items-center gap-1">
                          {openLinks.map((lnk) => {
                            const run = runs.find((r) => r.id === lnk.runId);
                            const isCurrent = lnk.id === activeOpenLink.id;
                            return (
                              <button
                                key={lnk.id}
                                type="button"
                                onClick={() => setActiveOpenLinkId(lnk.id)}
                                className={`rounded px-2 py-0.5 text-[11px] transition ${
                                  isCurrent
                                    ? 'bg-[var(--accent-primary-soft)] font-medium text-[var(--accent-primary)]'
                                    : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                                }`}
                              >
                                {run?.pipelineName || `#${lnk.runId.slice(-6)}`} · R{lnk.round}
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <span className="truncate font-medium text-[var(--text-primary)]">
                          {runs.find((r) => r.id === activeOpenLink.runId)?.pipelineName ||
                            `RUN #${activeOpenLink.runId.slice(-6)}`}
                          {activeOpenLink.executors.find((e) => e.stepId === activeOpenLink.stepId)
                            ? ` · ${activeOpenLink.executors.find((e) => e.stepId === activeOpenLink.stepId)?.name}`
                            : ''}
                          <span className="ml-1 font-mono text-[10px] text-[var(--text-muted)]">
                            R{activeOpenLink.round}
                          </span>
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onJumpToRun(activeOpenLink.runId)}
                        className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                      >
                        <ExternalLink className="h-3 w-3" />
                        查看原任务
                      </button>
                      {activeOpenLink.executors.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setAskModalLink(activeOpenLink)}
                          title="独立向原流水线执行者追问，不进入圆桌普通自动讨论队列"
                          className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] transition hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)]"
                        >
                          <AtSign className="h-3 w-3" />
                          临时@执行者
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setReturnModalLink(activeOpenLink)}
                        className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-[var(--accent-primary-hover)]"
                      >
                        <CornerUpLeft className="h-3 w-3" />
                        带回原任务重跑
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                    <Link2 className="h-3.5 w-3.5" />
                    <span>历史关联任务:</span>
                    {closedLinks.map((lnk) => {
                      const run = runs.find((r) => r.id === lnk.runId);
                      return (
                        <button
                          key={lnk.id}
                          type="button"
                          onClick={() => onJumpToRun(lnk.runId)}
                          className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)]"
                        >
                          <span>{run?.pipelineName || `RUN #${lnk.runId.slice(-6)}`}</span>
                          <span className="text-[10px] text-[var(--text-muted)]">
                            ({lnk.status === 'resolved' ? '已带回' : '已忽略'})
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
            <div className="mx-auto w-full max-w-3xl space-y-5">
              {discussionLoading && !activeDiscussion ? (
                <div className="flex items-center justify-center py-20 text-xs text-[var(--text-muted)]">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  正在加载话题…
                </div>
              ) : !activeDiscussion || activeDiscussion.messages.length === 0 ? (
                /* 零状态欢迎页（类 Codex / Antigravity 清爽首屏） */
                <div className="flex flex-col items-center justify-center py-14 text-center">
                  <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]">
                    <MessagesSquare className="h-6 w-6" />
                  </div>
                  <h2 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
                    先聊透方案，再切流水线开工
                  </h2>
                  <p className="mt-2 max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
                    选 1 位 AI 进行 1v1 咨询，或同时勾选多位开启自动圆桌讨论。默认工具全畅通且高优约束不改源码（可一键切只读沙箱），聊完一键沉淀为
                    <span className="mx-1 font-mono text-[var(--text-primary)]">plan.md</span>
                    与
                    <span className="mx-1 font-mono text-[var(--text-primary)]">rules.md</span>
                    。
                  </p>

                  <div className="mt-6 grid w-full max-w-2xl grid-cols-1 gap-2 @xl:grid-cols-3">
                    {STARTER_PROMPTS.map((item) => (
                      <button
                        key={item.label}
                        type="button"
                        onClick={() => setExternalDraft(item.prompt)}
                        className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-left text-xs transition hover:border-[var(--accent-primary)]/50 hover:bg-[var(--bg-elevated)]"
                      >
                        <div className="font-medium text-[var(--text-primary)]">{item.label}</div>
                        <div className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                          {item.prompt}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                /* 消息流 */
                <>
                  {activeDiscussion.messages.map((msg) => {
                    const isSelected = selectedIdSet.has(msg.id);
                    const hasSelection = selectedMessageIds.length > 0;
                    const isPinning = pinningMessageId === msg.id;

                    const selectCheckbox = (
                      <label
                        title={isSelected ? '取消选中此消息' : '选中此消息（用于转任务或带回反馈）'}
                        className={`mt-1 inline-flex shrink-0 cursor-pointer items-center transition ${
                          isSelected || hasSelection
                            ? 'opacity-100'
                            : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectMessage(msg.id)}
                          className="h-3.5 w-3.5 cursor-pointer accent-[var(--accent-primary)]"
                        />
                      </label>
                    );

                    const pinButton = (
                      <button
                        type="button"
                        disabled={isPinning}
                        onClick={() => void handleTogglePin(msg)}
                        title={msg.pinned ? '取消置顶' : '置顶此消息'}
                        className={`inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] transition disabled:opacity-40 ${
                          msg.pinned
                            ? 'bg-[var(--status-warning-soft)] font-medium text-[var(--status-warning)] opacity-100'
                            : 'text-[var(--text-muted)] opacity-0 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] group-hover:opacity-100 focus:opacity-100'
                        }`}
                      >
                        <Pin className="h-2.5 w-2.5" />
                        <span>{msg.pinned ? '已置顶' : '置顶'}</span>
                      </button>
                    );

                    if (msg.authorType === 'human') {
                      return (
                        <div key={msg.id} className="group flex items-start justify-end gap-2">
                          <div
                            className={`max-w-[85%] rounded-2xl rounded-br-md border px-4 py-3 text-[13.5px] leading-relaxed text-[var(--text-primary)] shadow-xs transition ${
                              isSelected
                                ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]/45'
                                : msg.pinned
                                  ? 'border-[var(--status-warning)]/50 bg-[var(--status-warning-soft)]/25'
                                  : 'border-[var(--border-default)] bg-[var(--bg-elevated)]'
                            }`}
                          >
                            <div className="whitespace-pre-wrap">{msg.content}</div>
                            <div className="mt-1.5 flex flex-wrap items-center justify-end gap-2 text-[10px] text-[var(--text-muted)]">
                              {msg.independent && (
                                <span className="inline-flex items-center gap-0.5 rounded bg-[var(--status-info-soft)] px-1.5 py-0.2 font-medium text-[var(--status-info)]">
                                  <EyeOff className="h-2.5 w-2.5" />
                                  独立征询
                                </span>
                              )}
                              {pinButton}
                              <span>你</span>
                              <span className="font-mono">{formatTime(msg.timestamp)}</span>
                            </div>
                          </div>
                          {selectCheckbox}
                        </div>
                      );
                    }

                    if (msg.authorType === 'system') {
                      return (
                        <div
                          key={msg.id}
                          className={`group flex items-start gap-2 rounded-[var(--radius-md)] border px-3.5 py-2.5 text-xs transition ${
                            isSelected
                              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]/35 text-[var(--text-primary)]'
                              : msg.pinned
                                ? 'border-[var(--status-warning)]/55 bg-[var(--status-warning-soft)]/35 text-[var(--status-danger)]'
                                : 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
                          }`}
                        >
                          {selectCheckbox}
                          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                          <div className="min-w-0 flex-1 whitespace-pre-wrap leading-relaxed">
                            {msg.content}
                          </div>
                          <div className="shrink-0">{pinButton}</div>
                        </div>
                      );
                    }

                    const agentId = msg.agentId || 'antigravity';
                    return (
                      <div key={msg.id} className="group flex items-start gap-2.5">
                        {selectCheckbox}
                        <AgentAvatar
                          agentId={agentId}
                          agents={agents}
                          size="md"
                          className="mt-0.5"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="mb-1 flex flex-wrap items-center gap-2">
                            <span className="text-xs font-semibold text-[var(--text-primary)]">
                              {msg.authorName}
                            </span>
                            {msg.roleName && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-primary-soft)] px-2 py-0.2 text-[10px] font-medium text-[var(--accent-primary)]">
                                <RoleIcon
                                  icon={msg.roleIcon}
                                  roleId={msg.roleId}
                                  className="h-2.5 w-2.5"
                                />
                                <span>{msg.roleName}</span>
                              </span>
                            )}
                            {msg.independent && (
                              <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--status-info-soft)] px-2 py-0.2 text-[10px] font-medium text-[var(--status-info)]">
                                <EyeOff className="h-2.5 w-2.5" />
                                独立作答
                              </span>
                            )}
                            {msg.model && (
                              <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.2 font-mono text-[10px] text-[var(--text-muted)]">
                                {msg.model}
                                {msg.reasoningEffort ? ` · ${msg.reasoningEffort}` : ''}
                              </span>
                            )}
                            {!msg.model && msg.reasoningEffort && (
                              <span className="rounded bg-[var(--accent-primary-soft)] px-1.5 py-0.2 font-mono text-[10px] text-[var(--accent-primary)]">
                                思考: {msg.reasoningEffort}
                              </span>
                            )}
                            <span className="font-mono text-[10px] text-[var(--text-muted)]">
                              {formatTime(msg.timestamp)}
                            </span>
                            {msg.durationMs !== undefined && (
                              <span className="font-mono text-[10px] text-[var(--text-disabled)]">
                                {(msg.durationMs / 1000).toFixed(1)}s
                              </span>
                            )}
                            {pinButton}
                          </div>

                          <div
                            className={`rounded-2xl rounded-tl-md border px-4 py-3 text-[13.5px] leading-relaxed text-[var(--text-primary)] shadow-[var(--shadow-card)] transition ${
                              isSelected
                                ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]/35'
                                : msg.pinned
                                  ? 'border-[var(--status-warning)]/50 bg-[var(--status-warning-soft)]/20'
                                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                            }`}
                          >
                            <div className="whitespace-pre-wrap">{msg.content}</div>

                            {msg.signal === 'consensus' && (
                              <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-[var(--status-success-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--status-success)]">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                <span>提议达成共识</span>
                              </div>
                            )}
                            {msg.signal === 'need_human' && (
                              <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-[var(--status-warning-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--status-warning)]">
                                <HelpCircle className="h-3.5 w-3.5" />
                                <span>需要你拍板确认</span>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}

                  {/* 当前正在发言的 AI 实时指示器 */}
                  {isRunning && activeDiscussion.activeAgentId && (
                    <div className="flex items-start gap-3">
                      <AgentAvatar
                        agentId={activeDiscussion.activeAgentId}
                        agents={agents}
                        size="md"
                        className="mt-0.5 animate-pulse"
                      />
                      <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md border border-[var(--accent-primary)]/35 bg-[var(--bg-surface)] px-4 py-3 shadow-[var(--shadow-card)]">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-xs">
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-primary)]" />
                            <span className="font-semibold text-[var(--text-primary)]">
                              {activeSpeakerVisual?.label ?? activeDiscussion.activeAgentId}
                            </span>
                            <span className="text-[var(--text-muted)]">正在阅读与整理观点…</span>
                          </div>
                          <button
                            type="button"
                            disabled={stopping || activeDiscussion.status === 'stopping'}
                            onClick={() => void handleStop()}
                            className="inline-flex items-center gap-1 rounded-full bg-[var(--status-danger-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--status-danger)] hover:brightness-105 disabled:opacity-50"
                          >
                            <Square className="h-2.5 w-2.5 fill-current" />
                            <span>停止</span>
                          </button>
                        </div>
                        {discussionStream?.content && (
                          <div className="mt-2 line-clamp-3 font-mono text-[11px] text-[var(--text-muted)]">
                            {discussionStream.content}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {isRunning && !activeDiscussion.activeAgentId && (
                    <div className="flex items-center justify-between gap-2 rounded-2xl border border-[var(--status-info)]/35 bg-[var(--status-info-soft)]/45 px-4 py-3 text-xs">
                      <div className="flex items-center gap-2 text-[var(--status-info)]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span className="font-medium">
                          正在等待成员完成发言（独立征询收齐后将统一公开）…
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={stopping || activeDiscussion.status === 'stopping'}
                        onClick={() => void handleStop()}
                        className="inline-flex items-center gap-1 rounded-full bg-[var(--status-danger-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--status-danger)] hover:brightness-105 disabled:opacity-50"
                      >
                        <Square className="h-2.5 w-2.5 fill-current" />
                        <span>停止</span>
                      </button>
                    </div>
                  )}

                  {/* 停机原因 / 引导沉淀提示条 */}
                  {!isRunning && activeDiscussion.stopReason && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 px-3.5 py-2 text-xs text-[var(--text-secondary)]">
                      <span>{activeDiscussion.stopReason}</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setDocsTab('plan');
                            setDocsOpen(true);
                          }}
                          className="font-medium text-[var(--accent-primary)] hover:underline"
                        >
                          沉淀为 plan.md
                        </button>
                        <span className="text-[var(--border-strong)]">·</span>
                        <button
                          type="button"
                          onClick={() => {
                            setDocsTab('rules');
                            setDocsOpen(true);
                          }}
                          className="font-medium text-[var(--accent-primary)] hover:underline"
                        >
                          提炼规范 rules.md
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}

              <div ref={messagesEndRef} />
            </div>
          </div>

          {/* 错误条 */}
          {sendError && (
            <div className="mx-auto mb-1 w-full max-w-3xl px-4">
              <div className="rounded-[var(--radius-sm)] border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3 py-1.5 text-xs text-[var(--status-danger)]">
                {sendError}
              </div>
            </div>
          )}

          {/* 多选消息浮动操作条（仅勾选消息时出现，避免常驻面板） */}
          {activeDiscussion && selectedMessageIds.length > 0 && (
            <div className="mx-auto mb-1 w-full max-w-3xl px-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--accent-primary)]/40 bg-[var(--accent-primary-soft)] px-3 py-1.5 text-xs">
                <div className="flex flex-wrap items-center gap-2 text-[var(--text-primary)]">
                  <CheckSquare className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                  <span className="font-medium">已选 {selectedMessageIds.length} 条消息</span>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedMessageIds(activeDiscussion.messages.map((m) => m.id))
                    }
                    className="text-[11px] text-[var(--accent-primary)] hover:underline"
                  >
                    全选 ({activeDiscussion.messages.length})
                  </button>
                  {pinnedMessageIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedMessageIds(pinnedMessageIds)}
                      className="text-[11px] text-[var(--status-warning)] hover:underline"
                    >
                      仅选置顶 ({pinnedMessageIds.length})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedMessageIds([])}
                    className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    清空
                  </button>
                </div>
                <div className="flex items-center gap-1.5">
                  {activeOpenLink && (
                    <button
                      type="button"
                      onClick={() => setReturnModalLink(activeOpenLink)}
                      className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--accent-primary)]/40 bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent-primary)] hover:brightness-105"
                    >
                      <CornerUpLeft className="h-3 w-3" />
                      带回原任务
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setTaskModalOpen(true)}
                    className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[var(--accent-primary-hover)]"
                  >
                    <ListTodo className="h-3 w-3" />
                    转为执行任务
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 底部悬浮输入框 */}
          <DiscussionComposer
            agents={agents}
            roles={roles}
            doctorReport={doctorReport}
            participants={currentParticipants}
            rolesEnabled={currentRolesEnabled}
            permissionLevel={currentPermissionLevel}
            maxTurns={currentMaxTurns}
            status={currentStatus}
            submitting={submitting}
            stopping={stopping}
            externalDraft={externalDraft}
            onConsumeExternalDraft={() => setExternalDraft(undefined)}
            onUpdateAgent={onUpdateAgent}
            onChangeParticipants={(participants) => void syncConfigUpdate({ participants })}
            onToggleRolesEnabled={(rolesEnabled) => void syncConfigUpdate({ rolesEnabled })}
            onChangePermissionLevel={handleChangePermissionLevel}
            onChangeMaxTurns={(maxTurns) => void syncConfigUpdate({ maxTurns })}
            onSend={handleSend}
            onStop={handleStop}
          />
        </div>

        {/* 右侧工作区文档 & 战报抽屉 */}
        <WorkspaceDocsDrawer
          open={docsOpen}
          activeTab={docsTab}
          onChangeTab={setDocsTab}
          onClose={() => setDocsOpen(false)}
          activeRoom={activeDiscussion}
          agents={agents}
          hub={hub}
          planContent={planContent}
          onRefreshHub={onRefreshHub}
          onRefreshPlan={onRefreshPlan}
          onDistill={onDistillDiscussion}
          onSaveWorkspaceDoc={onSaveWorkspaceDoc}
          onBroadcast={onBroadcastPublic}
          onClearPublicMessages={onClearPublicMessages}
          onDeletePublicMessage={onDeletePublicMessage}
          onStartMissionWithPlan={onStartMissionWithPlan}
        />
      </div>

      {/* 转为执行任务弹层 */}
      <DiscussionToTaskModal
        open={taskModalOpen}
        room={activeDiscussion}
        agents={agents}
        selectedMessageIds={selectedMessageIds}
        onClearSelection={() => setSelectedMessageIds([])}
        onClose={() => setTaskModalOpen(false)}
        onSubmit={async (payload) => {
          if (!activeDiscussion) return;
          const draft = await onCreateTaskDraft(activeDiscussion.id, payload);
          setSelectedMessageIds([]);
          onApplyTaskDraft(draft);
        }}
      />

      {/* 带回原任务确认重跑弹层 */}
      <ReturnToRunModal
        open={Boolean(returnModalLink)}
        room={activeDiscussion}
        link={returnModalLink}
        runs={runs}
        agents={agents}
        selectedMessageIds={selectedMessageIds}
        onClose={() => setReturnModalLink(null)}
        onSubmit={async (payload) => {
          if (!activeDiscussion) return;
          await onReturnToRun(activeDiscussion.id, payload);
          setSelectedMessageIds([]);
        }}
      />

      {/* 临时 @ 执行者独立入口弹层 */}
      <AskExecutorModal
        open={Boolean(askModalLink)}
        link={askModalLink}
        runs={runs}
        agents={agents}
        onClose={() => setAskModalLink(null)}
        onSubmit={async (payload) => {
          if (!activeDiscussion) return;
          await onAskExecutor(activeDiscussion.id, payload);
        }}
      />
    </div>
  );
};
