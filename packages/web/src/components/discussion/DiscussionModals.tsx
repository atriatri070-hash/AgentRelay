import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  AtSign,
  CornerUpLeft,
  FileText,
  Layers,
  Loader2,
  Pin,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AgentConfig,
  AgentId,
  DiscussionMessage,
  DiscussionRoom,
  RunDiscussionLink,
  RunRecord,
} from '@agent-relay/shared';
import { getAgentVisual } from '../../utils/agentStyle';
import { CustomSelect } from '../ui/Select';
import { isAgentDiscussionSupported } from './DiscussionComposer';

export type DiscussionTaskMode = 'direct' | 'summarize' | 'plan';

function formatMessagesAsFeedback(messages: DiscussionMessage[]): string {
  return messages
    .map((m) => {
      const author = m.authorType === 'human' ? '人类指挥官' : m.authorName;
      return `【${author}】\n${m.content.trim()}`;
    })
    .join('\n\n');
}

export const DiscussionToTaskModal: React.FC<{
  open: boolean;
  room: DiscussionRoom | null;
  agents: AgentConfig[];
  selectedMessageIds: string[];
  onClearSelection: () => void;
  onClose: () => void;
  onSubmit: (payload: {
    mode: DiscussionTaskMode;
    messageIds?: string[];
    synthesizerAgentId?: string;
  }) => Promise<void>;
}> = ({
  open,
  room,
  agents,
  selectedMessageIds,
  onClearSelection,
  onClose,
  onSubmit,
}) => {
  const [mode, setMode] = useState<DiscussionTaskMode>('direct');
  const [synthesizerAgentId, setSynthesizerAgentId] = useState<string>('');
  const [useSelectedOnly, setUseSelectedOnly] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const eligibleSynthesizers = useMemo(
    () => agents.filter((a) => isAgentDiscussionSupported(a, 'readonly')),
    [agents],
  );

  useEffect(() => {
    if (!open) return;
    setError(null);
    setUseSelectedOnly(selectedMessageIds.length > 0);
  }, [open, selectedMessageIds.length]);

  if (!open || !room) return null;

  const effectiveMessageIds =
    useSelectedOnly && selectedMessageIds.length > 0 ? selectedMessageIds : undefined;

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit({
        mode,
        ...(effectiveMessageIds ? { messageIds: effectiveMessageIds } : {}),
        ...(mode !== 'direct' && synthesizerAgentId ? { synthesizerAgentId } : {}),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成任务草稿失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-overlay)] p-4 backdrop-blur-xs"
      onClick={() => !submitting && onClose()}
    >
      <form
        onSubmit={(e) => void handleConfirm(e)}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-[var(--radius-lg)] border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-panel)]"
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[var(--accent-primary)]" />
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">转为执行任务</h3>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5 text-xs">
          {/* 范围提示 */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 px-3 py-2">
            <span className="text-[var(--text-secondary)]">
              {effectiveMessageIds
                ? `已选取 ${effectiveMessageIds.length} 条消息（共 ${room.messages.length} 条）`
                : `将使用本场全部 ${room.messages.length} 条消息`}
            </span>
            {selectedMessageIds.length > 0 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setUseSelectedOnly((v) => !v)}
                  className="font-medium text-[var(--accent-primary)] hover:underline"
                >
                  {useSelectedOnly ? '改用全部消息' : `仅用已选 ${selectedMessageIds.length} 条`}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClearSelection();
                    setUseSelectedOnly(false);
                  }}
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  清空勾选
                </button>
              </div>
            )}
          </div>

          {/* 模式选择 */}
          <div className="space-y-2">
            <label className="block font-medium text-[var(--text-secondary)]">转换方式</label>
            <div className="grid grid-cols-1 gap-2">
              {(
                [
                  {
                    value: 'direct',
                    title: '直接引用',
                    badge: '无需 AI · 即时',
                    desc: '直接把讨论原文整理进任务说明，不调用模型，带入后可自由选模板或单成员执行。',
                    icon: FileText,
                  },
                  {
                    value: 'summarize',
                    title: 'AI 整理需求',
                    badge: '整理一次',
                    desc: '由 AI 提炼共识结论、约束与验收目标，生成精炼任务说明，带入指挥台审阅。',
                    icon: Sparkles,
                  },
                  {
                    value: 'plan',
                    title: 'AI 规划步骤',
                    badge: '说明和步骤',
                    desc: '由 AI 结合各成员能力备注生成任务说明与推荐流水线步骤，带入编辑器确认后启动。',
                    icon: Layers,
                  },
                ] as const
              ).map((opt) => {
                const Icon = opt.icon;
                const active = mode === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={submitting}
                    onClick={() => setMode(opt.value)}
                    className={`flex items-start gap-2.5 rounded-[var(--radius-md)] border p-3 text-left transition ${
                      active
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <Icon
                      className={`mt-0.5 h-4 w-4 shrink-0 ${
                        active ? 'text-[var(--accent-primary)]' : 'text-[var(--text-muted)]'
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[var(--text-primary)]">{opt.title}</span>
                        <span className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                          {opt.badge}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        {opt.desc}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* summarize / plan 可选整理 AI */}
          {mode !== 'direct' && (
            <div>
              <label className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                整理 / 规划 AI（可选）
              </label>
              <CustomSelect
                ariaLabel="选择负责整理或规划的 AI"
                disabled={submitting}
                value={synthesizerAgentId}
                onChange={setSynthesizerAgentId}
                options={[
                  { value: '', label: '自动选择（默认）' },
                  ...eligibleSynthesizers.map((a) => ({
                    value: a.id,
                    label: a.name,
                    sublabel: a.capabilityNote || undefined,
                  })),
                ]}
              />
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-[var(--radius-sm)] border border-[var(--status-danger)]/40 bg-[var(--status-danger-soft)] px-3 py-2 text-[var(--status-danger)]"
            >
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-5 py-3 text-xs">
          <span className="text-[11px] text-[var(--text-muted)]">
            仅生成草稿并带入指挥台，不会自动启动
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-45"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-3.5 py-1.5 font-medium text-white transition hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>{mode === 'direct' ? '整理中…' : 'AI 生成中…'}</span>
                </>
              ) : (
                <>
                  <span>带入任务编辑</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </>
              )}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};

export const ReturnToRunModal: React.FC<{
  open: boolean;
  room: DiscussionRoom | null;
  link: RunDiscussionLink | null;
  runs: RunRecord[];
  agents: AgentConfig[];
  selectedMessageIds: string[];
  onClose: () => void;
  onSubmit: (payload: {
    linkId: string;
    feedback: string;
    nextAgentId?: AgentId;
  }) => Promise<void>;
}> = ({ open, room, link, runs, agents, selectedMessageIds, onClose, onSubmit }) => {
  const [feedback, setFeedback] = useState('');
  const [nextAgentId, setNextAgentId] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedMessages = useMemo(() => {
    if (!room || selectedMessageIds.length === 0) return [];
    const idSet = new Set(selectedMessageIds);
    return room.messages.filter((m) => idSet.has(m.id));
  }, [room, selectedMessageIds]);

  const pinnedMessages = useMemo(
    () => (room ? room.messages.filter((m) => m.pinned) : []),
    [room],
  );

  useEffect(() => {
    if (!open || !room) return;
    setError(null);
    setNextAgentId('');
    if (selectedMessages.length > 0) {
      setFeedback(formatMessagesAsFeedback(selectedMessages));
    } else if (pinnedMessages.length > 0) {
      setFeedback(formatMessagesAsFeedback(pinnedMessages));
    } else {
      const lastAgentMsg = [...room.messages].reverse().find((m) => m.authorType === 'agent');
      setFeedback(lastAgentMsg ? lastAgentMsg.content.trim() : '');
    }
  }, [open, room?.id, link?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open || !room || !link) return null;

  const matchedRun = runs.find((r) => r.id === link.runId);
  const matchedStep = link.executors.find((e) => e.stepId === link.stepId);
  const enabledAgents = agents.filter((a) => a.enabled);

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = feedback.trim();
    if (!trimmed || submitting) {
      if (!trimmed) setError('请填写要带回原任务的反馈或修改意见');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit({
        linkId: link.id,
        feedback: trimmed,
        nextAgentId: nextAgentId || undefined,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '带回原任务失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-overlay)] p-4 backdrop-blur-xs"
      onClick={() => !submitting && onClose()}
    >
      <form
        onSubmit={(e) => void handleConfirm(e)}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-[var(--radius-lg)] border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-panel)]"
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <CornerUpLeft className="h-4 w-4 text-[var(--accent-primary)]" />
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              带回原任务确认重跑
            </h3>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3.5 p-5 text-xs">
          <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 px-3 py-2 text-[var(--text-secondary)]">
            目标任务：
            <span className="font-semibold text-[var(--text-primary)]">
              {matchedRun?.pipelineName || `RUN #${link.runId.slice(-6)}`}
            </span>
            {matchedStep && <span> · {matchedStep.name}</span>}
            <span className="ml-1.5 font-mono text-[11px] text-[var(--text-muted)]">
              R{link.round}
            </span>
          </div>

          <div>
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <label className="font-medium text-[var(--text-secondary)]">
                带回给执行者的反馈结论（可自由编辑）
              </label>
              <div className="flex items-center gap-2 text-[11px]">
                {selectedMessages.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setFeedback(formatMessagesAsFeedback(selectedMessages))}
                    className="text-[var(--accent-primary)] hover:underline"
                  >
                    填入已选 ({selectedMessages.length})
                  </button>
                )}
                {pinnedMessages.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setFeedback(formatMessagesAsFeedback(pinnedMessages))}
                    className="inline-flex items-center gap-0.5 text-[var(--status-warning)] hover:underline"
                  >
                    <Pin className="h-2.5 w-2.5" />
                    填入置顶 ({pinnedMessages.length})
                  </button>
                )}
              </div>
            </div>
            <textarea
              rows={6}
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
              placeholder="整理本次圆桌讨论结论、修改要求或人工决策意见，确认后将注入原任务并触发重跑…"
              className="w-full resize-y rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] p-3 text-xs leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
            />
          </div>

          <div>
            <label className="mb-1.5 block font-medium text-[var(--text-secondary)]">
              重跑时切换执行 Agent（可选）
            </label>
            <CustomSelect
              ariaLabel="重跑时切换执行 Agent"
              disabled={submitting}
              value={nextAgentId}
              onChange={setNextAgentId}
              options={[
                { value: '', label: '保持当前步骤原 Agent' },
                ...enabledAgents.map((ag) => ({
                  value: ag.id,
                  label: ag.name,
                  icon: (
                    <span
                      className="inline-block h-2 w-2 rounded-full"
                      style={{ backgroundColor: getAgentVisual(ag.id, agents).color }}
                    />
                  ),
                })),
              ]}
            />
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-[var(--radius-sm)] border border-[var(--status-danger)]/40 bg-[var(--status-danger-soft)] px-3 py-2 text-[var(--status-danger)]"
            >
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3 text-xs">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-45"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting || !feedback.trim()}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-3.5 py-1.5 font-medium text-white transition hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
          >
            {submitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>提交重跑中…</span>
              </>
            ) : (
              <>
                <CornerUpLeft className="h-3.5 w-3.5" />
                <span>确认带回并重跑</span>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
};

export const AskExecutorModal: React.FC<{
  open: boolean;
  link: RunDiscussionLink | null;
  runs: RunRecord[];
  agents: AgentConfig[];
  onClose: () => void;
  onSubmit: (payload: { linkId: string; stepId: string; question: string }) => Promise<void>;
}> = ({ open, link, runs, agents, onClose, onSubmit }) => {
  const [stepId, setStepId] = useState('');
  const [question, setQuestion] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !link) return;
    setError(null);
    setQuestion('');
    const defaultExec =
      link.executors.find((e) => e.stepId === link.stepId) ?? link.executors[0];
    setStepId(defaultExec?.stepId ?? '');
  }, [open, link?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open || !link) return null;

  const matchedRun = runs.find((r) => r.id === link.runId);

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = question.trim();
    if (!stepId || !trimmed || submitting) {
      if (!stepId) setError('请选择要提问的执行者步骤');
      else if (!trimmed) setError('请输入要向执行者提问的内容');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit({
        linkId: link.id,
        stepId,
        question: trimmed,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '向执行者提问失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-overlay)] p-4 backdrop-blur-xs"
      onClick={() => !submitting && onClose()}
    >
      <form
        onSubmit={(e) => void handleConfirm(e)}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-[var(--radius-lg)] border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-panel)]"
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <AtSign className="h-4 w-4 text-[var(--accent-primary)]" />
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">临时 @ 执行者</h3>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3.5 p-5 text-xs">
          <p className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 px-3 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            独立向原任务（
            <span className="font-medium text-[var(--text-primary)]">
              {matchedRun?.pipelineName || `RUN #${link.runId.slice(-6)}`}
            </span>
            ）中的步骤执行者追问上下文，不进入圆桌普通自动讨论队列，回复将直接写入本房间。
          </p>

          <div>
            <label className="mb-1.5 block font-medium text-[var(--text-secondary)]">
              选择执行者步骤
            </label>
            <CustomSelect
              ariaLabel="选择执行者步骤"
              disabled={submitting}
              value={stepId}
              onChange={setStepId}
              options={link.executors.map((ex) => {
                const vis = getAgentVisual(ex.agentId, agents);
                return {
                  value: ex.stepId,
                  label: `${ex.name} · ${vis.label}`,
                  sublabel: ex.stepId === link.stepId ? '当前暂停步骤' : undefined,
                  icon: (
                    <span
                      className="inline-block h-2 w-2 rounded-full"
                      style={{ backgroundColor: vis.color }}
                    />
                  ),
                };
              })}
            />
          </div>

          <div>
            <label className="mb-1.5 block font-medium text-[var(--text-secondary)]">
              提问内容
            </label>
            <textarea
              rows={4}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="例如：刚才测试失败的具体报错堆栈是什么？为什么改了那两个文件？"
              className="w-full resize-y rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] p-3 text-xs leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-[var(--radius-sm)] border border-[var(--status-danger)]/40 bg-[var(--status-danger-soft)] px-3 py-2 text-[var(--status-danger)]"
            >
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3 text-xs">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-45"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting || !stepId || !question.trim()}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-3.5 py-1.5 font-medium text-white transition hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
          >
            {submitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>追问中…</span>
              </>
            ) : (
              <>
                <AtSign className="h-3.5 w-3.5" />
                <span>发送追问</span>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
};
