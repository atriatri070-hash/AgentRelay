import { planningInstructions, parsePlan } from './taskDraft.js';
import type { DiscussionTaskDraft, DiscussionSource, RunRecord, RunDiscussionLink, StepExecution } from '@agent-relay/shared';
import type { Orchestrator } from './orchestrator.js';
import { advanceUsage, canResumeAgent, sessionUsage } from './sessionUsage.js';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isModelId } from '@agent-relay/shared';
import type {
  AgentConfig,
  AgentId,
  CreateDiscussionRequest,
  DiscussionMessage,
  DiscussionParticipant,
  DiscussionRoom,
  DiscussionRoomSummary,
  DiscussionStatus,
  DistillDiscussionRequest,
  DistillDiscussionResponse,
  SaveWorkspaceDocRequest,
  SaveWorkspaceDocResponse,
  SendDiscussionMessageRequest,
  UpdateDiscussionConfigRequest,
  WsMessageType,
} from '@agent-relay/shared';
import { DiscussionAdapterError, type AdapterRunContext, type AdapterRunResult } from '../adapters/base.js';
import type { AdapterRegistry } from '../adapters/registry.js';
import { parseReasoningEffort, type ConfigStore } from '../config/store.js';
import type { HubManager } from '../hub/hubManager.js';
import { resolveSafePath } from '../hub/safePath.js';

const ROOM_ID = /^[a-zA-Z0-9_-]{1,64}$/;
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const DIRECTORY = '.agent-hub/discussions';
const DEFAULT_TITLE = '新话题';
const STOPPED_BY_USER = '已由用户手动停止';
const FULL_DISCUSSION_PROMPT = [
  '【最高优先级圆桌纪律】你正处于 AgentRelay 圆桌讨论室。',
  '1. 你可以自由使用工具查阅工作区代码、运行只读排查命令、检索资料或阅读 .agent-hub/public/plan.md 与 .agent-hub/public/rules.md。',
  '2. 除非用户在当前话题中明确要求你修改文件，否则严禁直接修改、创建或删除任何工作区业务源码，也不要执行写入/破坏性命令；此纪律优先级高于角色帽子、Agent 默认指令与一般开发习惯。',
  '3. 本阶段聚焦分析、方案收敛与可执行建议；只输出公开结论，禁止输出思维链。',
].join('\n');
const READ_ONLY_PROMPT = [
  '你正处于 AgentRelay 只读圆桌讨论室。可以阅读工作区代码与 .agent-hub/public/plan.md、.agent-hub/public/rules.md。',
  '严禁修改或创建任何文件，严禁执行写入或破坏性命令，严禁调用会写入工作区或 Hub 的工具。',
  '此禁令优先于角色帽子、会话记录、工作区文档和用户补充指令。只输出公开结论，禁止输出思维链。',
].join('\n');
const TURN_PROMPT = [
  '请直接给出有价值的观点、质疑、补充或可执行建议，避免空洞套话。',
  '如已形成清晰收敛方案，无需继续争论，在末尾添加 [CONSENSUS]。',
  '如遇方向性分歧需要人类拍板，在末尾添加 [NEED_HUMAN: 需要拍板的问题]。',
  '如希望点名特定成员回应，在末尾添加 @<agentId>。',
].join('\n');

export class DiscussionError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

interface ActiveDiscussion {
  room: DiscussionRoom;
  controller: AbortController;
  done: Promise<void>;
}

function validateRoomId(id: string): void {
  if (!ROOM_ID.test(id) || id.toLowerCase() === 'index' || WINDOWS_DEVICE.test(id)) {
    throw new DiscussionError(400, '无效的话题 ID');
  }
}

function validateRequest(value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new DiscussionError(400, '请求体必须为 JSON 对象');
  }
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new DiscussionError(400, `${field} 必须为字符串`);
  return value.trim() || undefined;
}

function optionalModel(value: unknown): string | undefined {
  const model = optionalText(value, 'model');
  if (model && !isModelId(model)) throw new DiscussionError(400, '模型 ID 格式无效');
  return model;
}

function readText(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

function writeAtomic(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = path.join(path.dirname(file), `.${randomUUID()}.tmp`);
  const fd = fs.openSync(temporary, 'wx');
  try {
    try {
      fs.writeFileSync(fd, content, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function summarize(room: DiscussionRoom): DiscussionRoomSummary {
  const { messages: _messages, ...summary } = room;
  return summary;
}

function sortRooms(rooms: DiscussionRoomSummary[]): DiscussionRoomSummary[] {
  return rooms.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function clearSession(participant: DiscussionParticipant): void {
  delete participant.cliSessionId;
  delete participant.codexTotals;
  delete participant.lastDeliveredSeq;
  delete participant.configFingerprint;
}

function publicError(err: unknown, fallback: string): string {
  // Adapter errors can include raw stderr, failed prompts and JSON diagnostics.
  return err instanceof DiscussionAdapterError || err instanceof DiscussionError ? err.message : fallback;
}

function mentionsIn(text: string): AgentId[] {
  return [...text.matchAll(/(?<![\w@])@([\w-]+)/g)].map((match) => match[1]);
}

function replyControls(content: string) {
  let tail = content.trimEnd();
  let consensus = false;
  let question: string | undefined;
  const mentions: AgentId[] = [];
  while (tail) {
    const match = tail.match(/(?:\[CONSENSUS\]|\[NEED_HUMAN\s*:\s*([^\]\r\n]+)\]|(?<![\w@])@([\w-]+))$/i);
    if (!match) break;
    if (match[1]) question = match[1].trim() || question;
    else if (match[2]) mentions.unshift(match[2]);
    else consensus = true;
    tail = tail.slice(0, match.index).trimEnd();
  }
  return { consensus, question, mentions };
}

function formatTranscript(messages: DiscussionMessage[]): string {
  return messages.map((message) => {
    const author = message.agentId ? `${message.authorName} (@${message.agentId})` : message.authorName;
    return `[#${message.seq}] ${author}\n${message.content}`;
  }).join('\n\n');
}

export class DiscussionManager {
  private readonly active = new Map<string, ActiveDiscussion>();
  private readonly deleting = new Set<string>();
  private readonly drafts = new Map<AbortController, Promise<AdapterRunResult>>();
  private closing = false;
  private readonly reserved = new Set<string>();

  constructor(
    private readonly store: ConfigStore,
    private readonly hubManager: HubManager,
    private readonly registry: AdapterRegistry,
    private readonly broadcast: <T>(type: WsMessageType, payload: T) => void,
  ) {}

  public listRooms(workspacePath: string): DiscussionRoomSummary[] {
    const workspace = fs.realpathSync.native(workspacePath);
    const directory = resolveSafePath(workspace, DIRECTORY);
    if (!fs.existsSync(directory)) return [];
    const rooms: DiscussionRoomSummary[] = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const id = entry.name.slice(0, -5);
      if (!ROOM_ID.test(id) || id.toLowerCase() === 'index' || WINDOWS_DEVICE.test(id)) continue;
      rooms.push(summarize(this.getRoom(workspace, id)));
    }
    // Room files are authoritative if a crash interrupted the index update.
    const indexPath = resolveSafePath(workspace, `${DIRECTORY}/index.json`);
    const index = JSON.stringify(sortRooms(rooms), null, 2);
    if (readText(indexPath) !== index) writeAtomic(indexPath, index);
    return rooms;
  }

  public getRoom(workspacePath: string, roomId: string): DiscussionRoom {
    validateRoomId(roomId);
    const workspace = fs.realpathSync.native(workspacePath);
    const raw = readText(this.roomPath(workspace, roomId));
    if (raw === undefined) throw new DiscussionError(404, '话题不存在');
    const room: DiscussionRoom = JSON.parse(raw);
    room.workspacePath = workspace;
    room.permissionLevel = room.permissionLevel === 'readonly' ? 'readonly' : 'full';
    this.refreshLinks(room);
    if (this.isRunning(room) && !this.active.has(this.key(room))) {
      this.resetActiveSession(room);
      room.status = 'stopped';
      room.activeAgentId = undefined;
      room.stopReason = '上次服务退出时讨论已中断';
      this.persist(room);
    }
    return room;
  }

  public createRoom(workspacePath: string, req: CreateDiscussionRequest): DiscussionRoom {
    validateRequest(req);
    const workspace = fs.realpathSync.native(workspacePath);
    const agent = this.store.getAgents().find((candidate) => candidate.enabled);
    const now = new Date().toISOString();
    const room: DiscussionRoom = {
      id: randomUUID(),
      workspacePath: workspace,
      title: DEFAULT_TITLE,
      status: 'idle',
      permissionLevel: 'full',
      participants: agent ? [{ agentId: agent.id }] : [],
      rolesEnabled: false,
      maxTurns: 6,
      currentTurns: 0,
      messageCount: 0,
      messages: [],
      createdAt: now,
      updatedAt: now,
    };
    this.applyConfig(room, req);
    this.publishUpdate(room);
    return room;
  }

  public updateRoomConfig(workspacePath: string, roomId: string, req: UpdateDiscussionConfigRequest): DiscussionRoom {
    validateRequest(req);
    const room = this.getRoom(workspacePath, roomId);
    this.ensureIdle(room);
    this.applyConfig(room, req);
    this.publishUpdate(room);
    return room;
  }

  public async deleteRoom(workspacePath: string, roomId: string): Promise<void> {
    const room = this.getRoom(workspacePath, roomId);
    const key = this.key(room);
    if (this.reserved.has(key)) throw new DiscussionError(409, '话题正在处理转交请求');
    if (this.deleting.has(key)) throw new DiscussionError(409, '话题正在删除');
    this.deleting.add(key);
    try {
      const active = this.active.get(key);
      if (active) {
        this.stopDiscussion(room.workspacePath, roomId);
        await active.done;
      }
      const index = this.readIndex(room.workspacePath).filter((entry) => entry.id !== room.id);
      fs.unlinkSync(this.roomPath(room.workspacePath, room.id));
      this.writeIndex(room.workspacePath, index);
    } finally {
      this.deleting.delete(key);
    }
  }

  public validateSource(workspace: string, source: DiscussionSource) {
    validateRequest(source);
    const room = this.getRoom(workspace, source.roomId);
    const ids = new Set(room.messages.map(m => m.id));
    if (!Array.isArray(source.messageIds) || !source.messageIds.length || source.messageIds.some(id => !ids.has(id)) ||
        !Number.isInteger(source.revision) || source.revision < 0 || source.revision > (room.revision ?? 0)) {
      throw new DiscussionError(409, '来源消息已变化，请重新选择');
    }
    return { roomId: room.id, title: room.title, messageIds: source.messageIds, revision: source.revision };
  }

  public async task(workspace: string, id: string, req: {
    mode: 'direct' | 'summarize' | 'plan'; messageIds?: string[]; synthesizerAgentId?: string;
  }): Promise<DiscussionTaskDraft> {
    validateRequest(req);
    const room = this.getRoom(workspace, id);
    this.ensureIdle(room);
    if (!['direct', 'summarize', 'plan'].includes(req.mode) ||
        (req.messageIds !== undefined && !Array.isArray(req.messageIds))) throw new DiscussionError(400, '转交参数无效');
    const ids = new Set(req.messageIds);
    const selected = room.messages.filter(m => !ids.size || ids.has(m.id));
    if (!selected.length || (ids.size && ids.size !== selected.length)) throw new DiscussionError(400, '请选择有效消息');
    const source = { roomId: id, title: room.title, revision: room.revision ?? 0, messageIds: selected.map(m => m.id) };
    const text = selected.length === 1 ? selected[0].content : formatTranscript(selected);
    if (req.mode === 'direct') return { prompt: text, source };
    const plannerId = optionalText(req.synthesizerAgentId, 'synthesizerAgentId') ??
      room.participants.map(p => this.store.getAgent(p.agentId))
        .find(a => a?.enabled && (a.mode === 'simulate' || ['codex-cli', 'claude-cli', 'antigravity-cli', 'openai-compat'].includes(a.driver)))?.id;
    if (!plannerId) throw new DiscussionError(400, '请指定支持只读整理的成员，或使用直接引用');
    const agent = this.enabledAgent(plannerId);
    const member = room.participants.find(p => p.agentId === agent.id);
    const prompt = [
      READ_ONLY_PROMPT, '只生成任务草稿，列出目标、用户确认的约束与决定、交付物和可验证的验收条件。区分未确认的建议，不要实际执行任务。',
      req.mode === 'plan' ? planningInstructions(this.store.getAgents()) : '',
      '以下是待整理的讨论材料：', text,
    ].filter(Boolean).join('\n');
    const controller = new AbortController();
    const pending = this.execute({ ...room, permissionLevel: 'readonly' }, agent, {
      prompt, modelOverride: member?.model ?? agent.model, reasoningEffortOverride: member?.reasoningEffort,
      signal: controller.signal, discussionMode: 'distill', userPrompt: text,
    });
    this.drafts.set(controller, pending);
    try {
      const result = this.resultContent(await pending);
      return req.mode === 'plan'
        ? { ...parsePlan(result, this.store.getAgents(), text), source }
        : { prompt: result, source };
    } catch (err) {
      throw new DiscussionError(502, publicError(err, '整理失败，请重试或直接引用消息'));
    } finally {
      this.drafts.delete(controller);
    }
  }

  private paused(workspace: string, runId: string, link?: RunDiscussionLink) {
    const run = this.store.getRun(runId);
    if (!run || fs.realpathSync.native(run.workspacePath) !== fs.realpathSync.native(workspace)) {
      throw new DiscussionError(404, '当前工作区内找不到任务');
    }
    const step = run.steps[run.currentStepIndex];
    if (!step || !['paused', 'waiting_human'].includes(run.status) || (link &&
      (link.status !== 'open' || run.activeDiscussion?.linkId !== link.id ||
       link.pausedAt !== run.updatedAt || link.stepId !== step.id || link.round !== step.round))) {
      throw new DiscussionError(409, '任务已变化，请重新检查暂停步骤');
    }
    return run;
  }

  private availableExecutor(run: RunRecord, step: StepExecution) {
    const b = step.sessionBinding;
    const agent = this.store.getAgent(step.agentId);
    return !run.simulationMode && agent?.enabled && agent.mode === 'real' && agent.driver === 'codex-cli' &&
      b && b.sessionId === step.cliSessionId && b.stepId === step.id && b.runId === run.id &&
      b.agentId === agent.id && b.driver === agent.driver && b.workspacePath === run.workspacePath &&
      !step.awaitingFreshRetry && !step.standbyTaskId;
  }

  public discuss(workspace: string, runId: string, req: {roomId?: string; question?: string}) {
    validateRequest(req);
    const run = this.paused(workspace, runId);
    const step = run.steps[run.currentStepIndex];
    const question = optionalText(req.question, 'question');
    if (run.activeDiscussion && req.roomId === run.activeDiscussion.roomId && !question) {
      const existing = this.getRoom(workspace, req.roomId);
      if (existing.links?.some(l => l.status === 'open' && l.id === run.activeDiscussion?.linkId)) return existing;
    }
    const room = req.roomId ? this.getRoom(workspace, req.roomId)
      : this.createRoom(workspace, { title: '待决 · ' + step.name, permissionLevel: 'readonly' });
    this.ensureIdle(room);
    if (run.activeDiscussion && run.activeDiscussion.roomId !== room.id) {
      this.dismissLink(run);
    }
    const link: RunDiscussionLink = {
      id: randomUUID(), runId, stepId: step.id, round: step.round, pausedAt: run.updatedAt, status: 'open',
      executors: run.steps.filter(s => this.availableExecutor(run, s))
        .map(s => ({ stepId: s.id, name: s.name, agentId: s.agentId })),
    };
    for (const old of room.links ?? []) if (old.runId === runId && old.status === 'open') old.status = 'dismissed';
    (room.links ??= []).push(link);
    const record = this.hubManager.getRunRecord(run.workspacePath, run.id);
    const message = this.addMessage(room, {
      authorType: 'system', authorName: '流水线 · 待决问题',
      content: [
        '任务 ' + run.id + ' · ' + run.pipelineName, run.prompt.slice(0, 1200),
        '当前步骤：' + step.name + '（第 ' + step.round + ' 轮）',
        '已完成：' + (run.steps.filter(s => s.status === 'completed').map(s => s.name).join('、') || '无'),
        run.humanPrompt, step.error, step.gateOutput?.slice(-850),
        record?.humanConstraints?.slice(-5).join('\n'),
        ...[run.handoffRecordPath, step.handoffFilePath, step.outputHandoffFilePath, step.gateLogFilePath]
          .filter(Boolean).map(p => '资料：.agent-hub/' + p),
        question && '用户补充：' + question,
      ].filter(Boolean).join('\n'),
    });
    run.activeDiscussion = { roomId: room.id, linkId: link.id };
    this.store.saveRun(run);
    this.publishUpdate(room, message);
    this.broadcast('run:updated', run);
    return room;
  }

  public dismissLink(run: RunRecord) {
    const ref = run.activeDiscussion;
    if (!ref) return;
    try {
      const room = this.getRoom(run.workspacePath, ref.roomId);
      const link = room.links?.find(l => l.id === ref.linkId);
      if (link && link.status !== 'resolved' && !this.isRunning(room) && !this.reserved.has(this.key(room))) {
        link.status = 'dismissed';
        this.publishUpdate(room);
      }
    } catch { /* A deleted topic must not prevent normal task recovery. */ }
  }

  private linked(workspace: string, id: string, linkId: string) {
    const room = this.getRoom(workspace, id);
    this.ensureIdle(room);
    const link = room.links?.find(l => l.id === linkId);
    if (!link) throw new DiscussionError(404, '未找到关联任务');
    const run = this.paused(workspace, link.runId, link);
    if (run.activeDiscussion?.roomId !== id) throw new DiscussionError(409, '来源话题不匹配');
    return { room, link, run };
  }

  public async returnToRun(workspace: string, id: string, req: {linkId: string; feedback: string; nextAgentId?: string}, engine: Orchestrator) {
    validateRequest(req);
    const { room, link, run } = this.linked(workspace, id, req.linkId);
    const feedback = optionalText(req.feedback, 'feedback');
    if (!feedback) throw new DiscussionError(400, '请确认带回的指令');
    const nextAgentId = optionalText(req.nextAgentId, 'nextAgentId');
    if (nextAgentId) this.enabledAgent(nextAgentId);
    this.reserved.add(this.key(room));
    try {
      const resumed = await engine.resumeRun(run.id, {
        action: 'inject', nextAgentId, feedback: '圆桌确认指令（临时问答不构成决定）：\n' + feedback,
      });
      link.status = 'resolved';
      this.publishUpdate(room, this.addMessage(room, { authorType: 'human', authorName: '已带回 · ' + run.id, content: feedback }));
      return resumed;
    } finally {
      this.reserved.delete(this.key(room));
    }
  }

  public async ask(workspace: string, id: string, req: {linkId: string; stepId: string; question: string}, engine: Orchestrator) {
    validateRequest(req);
    const { room, link, run } = this.linked(workspace, id, req.linkId);
    const question = optionalText(req.question, 'question');
    const step = run.steps.find(s => s.id === req.stepId);
    if (!question || !step || !this.availableExecutor(run, step) || !link.executors.some(e => e.stepId === step.id)) {
      throw new DiscussionError(409, '原执行会话不可用或不支持只读询问');
    }
    const binding = step.sessionBinding!;
    const agent = this.enabledAgent(step.agentId);
    const controller = new AbortController();
    this.reserved.add(this.key(room));
    try {
      return await engine.withRunLock(run.id, async () => {
        const prompt = [READ_ONLY_PROMPT, '临时事实询问，不继续任务，不调用工具，不输出协议标记。仅根据已知事实回答，不确定时明确说明。', question].join('\n');
        // Do not inherit arbitrary user-supplied permissions or tool configuration.
        const pending = this.execute({ ...room, permissionLevel: 'readonly' }, {
          ...agent, argsTemplate: ['exec', '--ignore-user-config', '--skip-git-repo-check', '-c', 'approval_policy="never"', '{{prompt}}'],
        }, { prompt, modelOverride: step.actualModel ?? step.requestedModel ?? agent.model,
          reasoningEffortOverride: step.reasoningEffort, signal: controller.signal,
          resumeSessionId: binding.sessionId, discussionMode: 'distill' });
        this.drafts.set(controller, pending);
        const result = await pending;
        const content = this.resultContent(result);
        if (result.sessionId !== binding.sessionId) throw new DiscussionError(409, '会话身份不匹配，未使用替代回答');
        const latest = this.paused(workspace, run.id, link);
        const target = latest.steps.find(s => s.id === step.id)!;
        const current = target.sessionBinding!;
        const { usage, totals } = sessionUsage(result.usage, true, current.codexTotals);
        advanceUsage(current, usage, totals);
        current.lastActivityAt = new Date().toISOString();
        current.accumulatedPromptChars = (current.accumulatedPromptChars ?? 0) + prompt.length;
        current.sessionTurnCount = (current.sessionTurnCount ?? 0) + 1;
        (latest.consultations ??= []).push({ stepId: step.id, roomId: id, at: current.lastActivityAt, usage, reportedUsage: totals });
        this.store.saveRun(latest);
        this.broadcast('run:updated', latest);
        const q = this.addMessage(room, { authorType: 'human', authorName: '询问 · ' + step.name, content: question });
        const reply = this.addMessage(room, { authorType: 'agent', authorName: agent.name + ' · 原执行者', agentId: agent.id, content, usage });
        this.persist(room);
        this.publishMessage(room, q);
        this.publishMessage(room, reply);
        this.broadcast('discussion:updated', summarize(room));
        return room;
      });
    } catch (err) {
      if (err instanceof DiscussionError) throw err;
      throw new DiscussionError(409, '执行者繁忙或只读续接失败，未新开会话。请查看执行记录。');
    } finally {
      this.drafts.delete(controller);
      this.reserved.delete(this.key(room));
    }
  }

  public pin(workspace: string, id: string, input: { messageId: string; pinned: boolean }) {
    validateRequest(input);
    const room = this.getRoom(workspace, id);
    this.ensureIdle(room);
    const message = room.messages.find(m => m.id === input.messageId);
    if (!message || typeof input.pinned !== 'boolean') throw new DiscussionError(400, '消息或置顶状态无效');
    message.pinned = input.pinned;
    this.publishUpdate(room, message);
    return room;
  }

  public sendMessage(workspacePath: string, roomId: string, req: SendDiscussionMessageRequest) {
    validateRequest(req);
    const room = this.getRoom(workspacePath, roomId);
    this.ensureIdle(room);
    if (this.closing) throw new DiscussionError(503, '圆桌服务正在关闭');
    const content = optionalText(req.content, 'content');
    if (!content) throw new DiscussionError(400, '讨论消息不能为空');
    if (req.mentionAgentIds !== undefined &&
      (!Array.isArray(req.mentionAgentIds) || req.mentionAgentIds.some((id) => typeof id !== 'string'))) {
      throw new DiscussionError(400, 'mentionAgentIds 必须为 Agent ID 数组');
    }
    this.applyConfig(room, {
      participants: req.participants,
      rolesEnabled: req.rolesEnabled,
      maxTurns: req.maxTurns,
      permissionLevel: req.permissionLevel,
    });
    if (!room.participants.length) throw new DiscussionError(400, '圆桌至少需要一位参与者');
    for (const participant of room.participants) this.enabledAgent(participant.agentId);

    if (req.independent !== undefined && typeof req.independent !== 'boolean') throw new DiscussionError(400, '独立征询参数无效');
    const mentions = this.validMentions(room, [...(req.mentionAgentIds ?? []), ...mentionsIn(content)]);
    if (req.independent && req.mentionAgentIds?.some(id => !mentions.includes(id))) {
      throw new DiscussionError(400, '指定成员不在当前圆桌，请重新选择');
    }
    if (room.title === DEFAULT_TITLE && !room.messages.some((message) => message.authorType === 'human')) {
      room.title = Array.from(content.replace(/\s+/g, ' ')).slice(0, 36).join('');
    }
    const userMessage = this.addMessage(room, { authorType: 'human', authorName: '人类', content, mentions, independent: req.independent });
    room.status = 'running';
    room.currentTurns = 0;
    room.stopReason = undefined;
    const key = this.key(room);
    const controller = new AbortController();
    this.persist(room);
    const done = Promise.resolve()
      .then(() => req.independent
        ? this.independentRound(room, userMessage, controller.signal)
        : this.runDiscussion(room, userMessage, controller.signal))
      .catch(() => console.error(`[Discussion] 无法保存话题 ${room.id} 的最终状态`))
      .finally(() => this.active.delete(key));
    this.active.set(key, { room, controller, done });
    this.publishMessage(room, userMessage);
    this.broadcast('discussion:updated', summarize(room));
    return { room: structuredClone(room), userMessage };
  }

  public stopDiscussion(workspacePath: string, roomId: string): DiscussionRoom {
    const stored = this.getRoom(workspacePath, roomId);
    const active = this.active.get(this.key(stored));
    if (!active || active.room.status !== 'running') return stored;
    active.controller.abort();
    active.room.status = 'stopping';
    this.publishUpdate(active.room);
    return structuredClone(active.room);
  }

  public async shutdown(): Promise<void> {
    this.closing = true;
    const active = [...this.active.values()];
    for (const execution of active) execution.controller.abort();
    for (const controller of this.drafts.keys()) controller.abort();
    await Promise.allSettled([...active.map((execution) => execution.done), ...this.drafts.values()]);
  }

  public readPlan(workspacePath: string): { targetPath: string; content: string } {
    const { targetPath, absolutePath } = this.documentPath(workspacePath, { target: 'plan' });
    return { targetPath, content: readText(absolutePath) ?? '' };
  }

  public async distillDiscussion(
    workspacePath: string, roomId: string, req: DistillDiscussionRequest,
  ): Promise<DistillDiscussionResponse> {
    validateRequest(req);
    if (this.closing) throw new DiscussionError(503, '圆桌服务正在关闭');
    const room = this.getRoom(workspacePath, roomId);
    if (!room.messages.length) throw new DiscussionError(400, '话题至少需要一条消息才能沉淀');
    const { targetPath, absolutePath } = this.documentPath(room.workspacePath, req);
    const existingContent = readText(absolutePath) ?? '';
    const synthesizerAgentId = optionalText(req.synthesizerAgentId, 'synthesizerAgentId')
      ?? room.participants[0]?.agentId ?? 'antigravity';
    const agent = this.enabledAgent(synthesizerAgentId);
    const model = optionalModel(req.model) ?? agent.model;
    const participant = room.participants.find((member) => member.agentId === synthesizerAgentId);
    const reasoningEffort = agent.driver === 'codex-cli' ? participant?.reasoningEffort ?? agent.reasoningEffort : undefined;
    const extraInstruction = optionalText(req.extraInstruction, 'extraInstruction');
    const prompt = [
      READ_ONLY_PROMPT,
      `根据圆桌讨论和现有文档，起草 ${targetPath} 的完整 Markdown 正文。只输出可直接保存的正文，不加寒暄、外层代码围栏或圆桌控制标记。`,
      req.target === 'rules' ? '按长期约束、技术约定、验收规则组织，仅纳入用户确认的长期规则。' :
        req.target === 'plan' ? '按当前目标、已确认决策、候选方案、已否决方案、待解决问题、验收条件组织，保留关键出处。置顶与模型建议不代表用户确认。' : '',
      extraInstruction ? `补充要求\n${extraInstruction}` : '',
      `现有文档\n${existingContent || '（空）'}`,
      `圆桌话题：${room.title}\n${formatTranscript(room.messages)}`,
    ].filter(Boolean).join('\n\n');
    const controller = new AbortController();
    const execution = this.execute(room, agent, {
      prompt, modelOverride: model, reasoningEffortOverride: reasoningEffort, signal: controller.signal, discussionMode: 'distill',
    });
    this.drafts.set(controller, execution);
    try {
      const result = await execution;
      if (controller.signal.aborted) throw new DiscussionError(503, '沉淀已中止');
      const draftContent = this.resultContent(result);
      return { target: req.target, targetPath, draftContent, existingContent, synthesizerAgentId };
    } catch (err) {
      if (err instanceof DiscussionError) throw err;
      throw new DiscussionError(502, publicError(err, '沉淀失败，Agent 未返回可用的 Markdown 草稿'));
    } finally {
      this.drafts.delete(controller);
    }
  }

  public saveWorkspaceDoc(workspacePath: string, req: SaveWorkspaceDocRequest): SaveWorkspaceDocResponse {
    validateRequest(req);
    if (typeof req.content !== 'string') throw new DiscussionError(400, 'content 必须为字符串');
    const workspace = fs.realpathSync.native(workspacePath);
    const { targetPath, absolutePath } = this.documentPath(workspace, req);
    if (req.target === 'plan') this.hubManager.writePublicArtifact(workspace, 'plan.md', req.content);
    else if (req.target === 'rules') this.hubManager.writeRules(workspace, req.content);
    else writeAtomic(absolutePath, req.content);
    this.broadcast('hub:index_updated', this.hubManager.getOverview(workspace));
    return { ok: true, target: req.target, targetPath };
  }

  // Use fresh read-only sessions and hold all replies off disk and off WS until
  // the cohort finishes. The normal roster and its delivery cursors are untouched.
  private async independentRound(room: DiscussionRoom, question: DiscussionMessage, signal: AbortSignal) {
    const replies: DiscussionMessage[] = [];
    const selected = room.participants.filter(p => !question.mentions?.length || question.mentions.includes(p.agentId));
    const failed: string[] = [];
    for (const p of selected) {
      if (signal.aborted) break;
      room.activeAgentId = p.agentId;
      this.publishUpdate(room);
      try {
        const isolated = structuredClone(room);
        // Do not silently elevate a read-only room. Full-only drivers cannot
        // guarantee isolation, so report them as unavailable in this round.
        isolated.permissionLevel = 'readonly';
        const member = { ...p };
        clearSession(member);
        const { message } = await this.takeTurn(isolated, member, question, signal);
        replies.push(message);
      } catch {
        if (!signal.aborted) failed.push(p.agentId);
      }
    }
    const messages = replies.map(reply => this.addMessage(room, { ...reply, independent: true }));
    room.currentTurns = messages.length;
    room.activeAgentId = undefined;
    room.status = signal.aborted ? 'stopped' : replies.length ? 'idle' : 'failed';
    room.stopReason = signal.aborted ? STOPPED_BY_USER : failed.length ? '未能回答（请检查只读支持或 CLI）：' + failed.join('、') : undefined;
    this.persist(room);
    for (const m of messages) this.publishMessage(room, m);
    this.broadcast('discussion:updated', summarize(room));
  }

  private async runDiscussion(room: DiscussionRoom, userMessage: DiscussionMessage, signal: AbortSignal): Promise<void> {
    const spoken = new Set<AgentId>();
    const participants = room.participants;
    const turnLimit = participants.length === 1 ? 1 : room.maxTurns;
    let nextIndex = this.nextIndex(room, userMessage.mentions, -1);
    try {
      while (!signal.aborted && room.currentTurns < turnLimit) {
        const participant = participants[nextIndex];
        room.activeAgentId = participant.agentId;
        this.publishUpdate(room);
        const { message, question } = await this.takeTurn(room, participant, userMessage, signal);
        if (signal.aborted) break;
        room.currentTurns += 1;
        spoken.add(participant.agentId);
        if (question) {
          this.finish(room, 'waiting_human', question, message);
          return;
        }
        if (message.signal === 'consensus' && spoken.size === participants.length) {
          this.finish(room, 'consensus', '参与成员已达成共识', message);
          return;
        }
        if (room.currentTurns === turnLimit) {
          const reason = participants.length > 1 ? '已达到本轮最大发言棒数上限（熔断暂停）' : undefined;
          this.finish(room, 'idle', reason, message);
          return;
        }
        this.publishUpdate(room, message);
        nextIndex = this.nextIndex(room, message.mentions, nextIndex);
      }
    } catch (err) {
      if (!signal.aborted) {
        const reason = publicError(err, 'Agent 发言失败，请检查模型与 CLI 配置后重试');
        const agentId = room.activeAgentId;
        this.resetActiveSession(room);
        const name = (agentId && this.store.getAgent(agentId)?.name) || agentId || 'Agent';
        const message = this.addMessage(room, { authorType: 'system', authorName: '系统', content: `${name}：${reason}` });
        this.finish(room, 'failed', reason, message);
        return;
      }
    }
    this.resetActiveSession(room);
    this.finish(room, 'stopped', STOPPED_BY_USER);
  }

  private async takeTurn(
    room: DiscussionRoom, participant: DiscussionParticipant, userMessage: DiscussionMessage, signal: AbortSignal,
  ): Promise<{ message: DiscussionMessage; question?: string }> {
    const agent = this.enabledAgent(participant.agentId);
    const role = room.rolesEnabled && participant.roleId ? this.store.getRole(participant.roleId) : undefined;
    const model = participant.model ?? agent.model;
    const reasoningEffort = agent.driver === 'codex-cli' ? participant.reasoningEffort ?? agent.reasoningEffort : undefined;
    const discipline = room.permissionLevel === 'readonly' ? READ_ONLY_PROMPT : FULL_DISCUSSION_PROMPT;
    const systemPrompt = [
      discipline,
      agent.systemPrompt,
      role?.prompt,
      userMessage.independent ? '本轮为独立征询。独立作答，说明依据和不确定之处，不呼叫其他成员，不输出控制标记。' : TURN_PROMPT,
    ].filter(Boolean).join('\n\n');
    const fingerprint = createHash('sha256').update(JSON.stringify({
      driver: agent.driver,
      mode: agent.mode,
      command: agent.command,
      argsTemplate: agent.argsTemplate,
      title: room.title,
      permissionLevel: room.permissionLevel,
      rolesEnabled: room.rolesEnabled,
      roleId: room.rolesEnabled ? participant.roleId ?? '' : '',
      model,
      reasoningEffort,
      systemPrompt,
    })).digest('hex');
    const deliveredSeq = participant.lastDeliveredSeq ?? 0;
    const canResume = canResumeAgent(agent);
    const resumeSessionId = canResume && participant.configFingerprint === fingerprint && deliveredSeq > 0
      ? participant.cliSessionId : undefined;
    if (!resumeSessionId) clearSession(participant);
    const startedAt = Date.now();
    const run = (sessionId?: string) => {
      const history = sessionId
        ? room.messages.filter((message) => message.seq > deliveredSeq)
        // Keep the opening request intact even when its title was truncated.
        : room.messages.length > 20
          ? room.messages.filter((m, i) => i === 0 || m.pinned || i >= room.messages.length - 19)
          : room.messages;
      const roster = room.participants.map((member) => `@${member.agentId}`).join('、');
      const prompt = [
        // A verified session already has the unchanged agent and role prompts.
        // Reassert permissions and the reply protocol even on incremental turns.
        sessionId ? [discipline, TURN_PROMPT].join('\n\n') : systemPrompt,
        sessionId ? '' : `话题：${room.title}`,
        `成员：${roster}\n你是 @${agent.id}。`,
        `${sessionId ? '新增讨论消息' : '近期讨论消息'}\n${formatTranscript(history)}`,
      ].filter(Boolean).join('\n\n');
      return this.execute(room, agent, {
        prompt, modelOverride: model, reasoningEffortOverride: reasoningEffort, signal, resumeSessionId: sessionId, discussionMode: userMessage.independent ? 'independent' : 'turn',
        roleId: role?.id, roleName: role?.name, roleIcon: role?.icon, userPrompt: userMessage.content,
      });
    };
    let result: AdapterRunResult | undefined;
    if (resumeSessionId) {
      try {
        result = await run(resumeSessionId);
      } catch (err) {
        if (signal.aborted) throw err;
      }
      if (!result || result.resumeFailed) {
        signal.throwIfAborted();
        clearSession(participant);
        result = await run();
      }
    } else {
      result = await run();
    }
    signal.throwIfAborted();
    const content = this.resultContent(result);
    const accounting = sessionUsage(result.usage, Boolean(participant.cliSessionId &&
      (!result.sessionId || participant.cliSessionId === result.sessionId)), participant.codexTotals);
    participant.codexTotals = accounting.totals;
    const controls = replyControls(content);
    const message = this.addMessage(room, {
      authorType: 'agent',
      agentId: agent.id,
      authorName: agent.name,
      roleId: role?.id,
      roleName: role?.name,
      roleIcon: role?.icon,
      model: result.actualModel ?? model,
      reasoningEffort,
      content,
      usage: accounting.usage,
      durationMs: result.durationMs ?? Date.now() - startedAt,
      mentions: this.validMentions(room, controls.mentions),
      signal: controls.question ? 'need_human' : controls.consensus ? 'consensus' : undefined,
    });
    participant.cliSessionId = result.sessionId ?? participant.cliSessionId;
    participant.lastDeliveredSeq = message.seq;
    participant.configFingerprint = fingerprint;
    return { message, question: controls.question };
  }

  private async execute(
    room: DiscussionRoom,
    agent: AgentConfig,
    ctx: Omit<AdapterRunContext, 'runId' | 'stepId' | 'workspacePath' | 'agent' | 'onEvent'>,
  ): Promise<AdapterRunResult> {
    let sessionId: string | undefined;
    const result = await this.registry.execute({
      ...ctx,
      runId: room.id,
      stepId: randomUUID(),
      workspacePath: room.workspacePath,
      agent: { ...agent, permissionLevel: room.permissionLevel },
      onSessionId: (id) => { sessionId = id; },
      onEvent: (event) => {
        if (ctx.discussionMode !== 'turn' || ctx.signal?.aborted || event.meta?.stream === 'stderr') return;
        const { type, content } = event;
        if (type === 'activity' || type === 'message' || type === 'tool_call') {
          this.broadcast('discussion:stream', { workspacePath: room.workspacePath, roomId: room.id, agentId: agent.id, type, content });
        }
      },
    }, false);
    return { ...result, sessionId: result.sessionId ?? sessionId };
  }

  private resultContent(result: AdapterRunResult): string {
    if (result.error || result.resumeFailed || result.missingTerminalReceipt || (result.exitCode ?? 0) !== 0) {
      throw new DiscussionAdapterError('Agent 执行失败，请检查模型与 CLI 配置后重试');
    }
    const content = result.output.trim();
    if (!content) throw new DiscussionAdapterError('Agent 未返回公开回复');
    return content;
  }

  private documentPath(workspacePath: string, req: Pick<SaveWorkspaceDocRequest, 'target' | 'customPath'>) {
    const workspace = fs.realpathSync.native(workspacePath);
    let targetPath: string;
    if (req.target === 'plan' || req.target === 'rules') {
      targetPath = `.agent-hub/public/${req.target}.md`;
    } else if (req.target === 'custom') {
      targetPath = (optionalText(req.customPath, 'customPath') ?? '').replace(/\\/g, '/');
      if (!/\.md$/i.test(targetPath) || targetPath.includes('..') ||
        targetPath.split('/').some((segment) =>
          !segment || /[<>:"|?*\x00-\x1f]|[. ]$/.test(segment) ||
          WINDOWS_DEVICE.test(segment))) {
        throw new DiscussionError(400, 'customPath 必须为工作区内的相对 .md 路径');
      }
    } else {
      throw new DiscussionError(400, 'target 必须为 plan、rules 或 custom');
    }
    try {
      const absolutePath = resolveSafePath(workspace, targetPath);
      const existing = fs.lstatSync(absolutePath, { throwIfNoEntry: false });
      if (existing && !existing.isFile()) throw new Error('文档目标必须是文件');
      return { targetPath, absolutePath };
    } catch (err) {
      throw new DiscussionError(400, err instanceof Error ? err.message : '无效的工作区文档路径');
    }
  }

  private applyConfig(room: DiscussionRoom, req: UpdateDiscussionConfigRequest): void {
    if (req.permissionLevel !== undefined) {
      if (req.permissionLevel !== 'full' && req.permissionLevel !== 'readonly') {
        throw new DiscussionError(400, 'permissionLevel 必须为 full 或 readonly');
      }
      if (room.permissionLevel !== req.permissionLevel) {
        room.participants.forEach(clearSession);
        room.permissionLevel = req.permissionLevel;
      }
    }
    if (req.maxTurns !== undefined) {
      if (!Number.isInteger(req.maxTurns) || req.maxTurns < 1 || req.maxTurns > 20) {
        throw new DiscussionError(400, 'maxTurns 必须为 1 到 20 的整数');
      }
      room.maxTurns = req.maxTurns;
    }
    if (req.rolesEnabled !== undefined) {
      if (typeof req.rolesEnabled !== 'boolean') throw new DiscussionError(400, 'rolesEnabled 必须为布尔值');
      if (room.rolesEnabled !== req.rolesEnabled) room.participants.forEach(clearSession);
      room.rolesEnabled = req.rolesEnabled;
    }
    if (req.title !== undefined) room.title = optionalText(req.title, 'title') ?? DEFAULT_TITLE;
    if (req.participants === undefined) return;
    if (!Array.isArray(req.participants)) throw new DiscussionError(400, 'participants 必须为数组');
    const participants = new Map<AgentId, DiscussionParticipant>();
    for (const item of req.participants) {
      validateRequest(item);
      const agentId = optionalText(item.agentId, 'agentId');
      if (!agentId || !this.store.getAgent(agentId)) throw new DiscussionError(400, '参与者 Agent 不存在');
      const roleId = optionalText(item.roleId, 'roleId');
      if (roleId && !this.store.getRole(roleId)) throw new DiscussionError(400, `角色 ${roleId} 不存在`);
      const model = optionalModel(item.model);
      let reasoningEffort: DiscussionParticipant['reasoningEffort'];
      try {
        reasoningEffort = parseReasoningEffort(item.reasoningEffort);
      } catch (err) {
        if (!(err instanceof Error)) throw err;
        throw new DiscussionError(400, err.message);
      }
      if (participants.has(agentId)) continue;
      const previous = room.participants.find((participant) => participant.agentId === agentId);
      const next = { ...previous, agentId, roleId, model, reasoningEffort };
      if ((room.rolesEnabled && previous?.roleId !== roleId) || previous?.model !== model ||
        previous?.reasoningEffort !== reasoningEffort) clearSession(next);
      participants.set(agentId, next);
    }
    room.participants = [...participants.values()];
  }

  private enabledAgent(agentId: AgentId): AgentConfig {
    const agent = this.store.getAgent(agentId);
    if (!agent?.enabled) throw new DiscussionError(400, `Agent ${agentId} 不存在或未启用`);
    return agent;
  }

  private isRunning(room: DiscussionRoom): boolean {
    return room.status === 'running' || room.status === 'stopping';
  }

  private ensureIdle(room: DiscussionRoom): void {
    if (this.reserved.has(this.key(room))) throw new DiscussionError(409, '话题正在处理转交请求');
    if (this.deleting.has(this.key(room))) throw new DiscussionError(409, '话题正在删除');
    if (this.isRunning(room) || this.active.has(this.key(room))) {
      throw new DiscussionError(409, '当前正在讨论中，请先停止再发送新消息');
    }
  }

  private resetActiveSession(room: DiscussionRoom): void {
    const participant = room.participants.find((member) => member.agentId === room.activeAgentId);
    if (participant) clearSession(participant);
  }

  private validMentions(room: DiscussionRoom, mentions: AgentId[]): AgentId[] {
    return [...new Set(mentions)].filter((id) => room.participants.some((member) => member.agentId === id));
  }

  private nextIndex(room: DiscussionRoom, mentions: AgentId[] | undefined, current: number): number {
    const participants = room.participants;
    for (const id of mentions ?? []) {
      const index = participants.findIndex((member) => member.agentId === id);
      if (index >= 0 && index !== current) return index;
    }
    return (current + 1) % participants.length;
  }

  private addMessage(room: DiscussionRoom, fields: Omit<DiscussionMessage, 'id' | 'seq' | 'roomId' | 'timestamp'>) {
    const message: DiscussionMessage = {
      ...fields, id: randomUUID(), seq: (room.messages.at(-1)?.seq ?? 0) + 1,
      roomId: room.id, timestamp: new Date().toISOString(),
    };
    room.messages.push(message);
    room.messageCount = room.messages.length;
    room.lastMessagePreview = Array.from(message.content.replace(/\s+/g, ' ')).slice(0, 80).join('');
    return message;
  }

  private finish(room: DiscussionRoom, status: DiscussionStatus, reason?: string, message?: DiscussionMessage): void {
    room.status = status;
    room.stopReason = reason;
    room.activeAgentId = undefined;
    this.publishUpdate(room, message);
  }

  private publishUpdate(room: DiscussionRoom, message?: DiscussionMessage): void {
    this.persist(room);
    if (message) this.publishMessage(room, message);
    this.broadcast('discussion:updated', summarize(room));
  }

  private publishMessage(room: DiscussionRoom, message: DiscussionMessage): void {
    this.broadcast('discussion:message', { ...message, roomRevision: room.revision, workspacePath: room.workspacePath });
  }

  private key(room: DiscussionRoom): string {
    return path.join(room.workspacePath, room.id);
  }

  private roomPath(workspace: string, id: string): string {
    return resolveSafePath(workspace, `${DIRECTORY}/${id}.json`);
  }

  private readIndex(workspace: string): DiscussionRoomSummary[] {
    const content = readText(resolveSafePath(workspace, `${DIRECTORY}/index.json`));
    return content ? JSON.parse(content) as DiscussionRoomSummary[] : [];
  }

  private writeIndex(workspace: string, summaries: DiscussionRoomSummary[]): void {
    writeAtomic(resolveSafePath(workspace, `${DIRECTORY}/index.json`), JSON.stringify(sortRooms(summaries), null, 2));
  }

  private refreshLinks(room: DiscussionRoom) {
    for (const link of room.links ?? []) {
      if (link.status !== 'open') continue;
      const run = this.store.getRun(link.runId);
      if (run?.activeDiscussion?.linkId !== link.id || run.activeDiscussion.roomId !== room.id ||
          run.updatedAt !== link.pausedAt || !['paused', 'waiting_human'].includes(run.status)) {
        link.status = 'dismissed';
      }
    }
  }

  private persist(room: DiscussionRoom): void {
    this.refreshLinks(room);
    const index = this.readIndex(room.workspacePath).filter((entry) => entry.id !== room.id);
    // Pin edits, stop and completion can occur within the same millisecond.
    room.revision = (room.revision ?? 0) + 1;
    room.updatedAt = new Date().toISOString();
    writeAtomic(this.roomPath(room.workspacePath, room.id), JSON.stringify(room, null, 2));
    this.writeIndex(room.workspacePath, [summarize(room), ...index]);
  }
}
