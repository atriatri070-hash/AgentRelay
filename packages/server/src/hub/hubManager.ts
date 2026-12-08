import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentId,
  DirectChannelSummary,
  DirectMessage,
  HandoffClaim,
  HandoffResult,
  HandoffTask,
  HubFileNode,
  HubOverview,
  PublicMessage,
  RunHandoffRecord,
} from '@agent-relay/shared';

interface LegacyHandoff {
  id: string;
  fromAgentId: string;
  toAgentId: string;
  summary: string;
  artifactPath?: string;
  timestamp: string;
}

interface StoredHandoff extends HandoffTask {
  claimToken?: string;
  idempotencyKey?: string;
}

type NewHandoff = Pick<HandoffTask, 'fromAgentId' | 'toAgentId' | 'summary' | 'artifactPath' |
  'runId' | 'stepId' | 'turnRole' | 'requestedModel' | 'modelFallbackPolicy'> & { idempotencyKey?: string };

const HANDOFF_LEASE_MS = 10 * 60_000;
const MAX_HANDOFF_ATTEMPTS = 2;

export class HandoffConflict extends Error {}

export interface HubState {
  watermarks: Record<string, number>;
  lastSeq: number;
  handoffTasks: StoredHandoff[];
  updatedAt: string;
}

const DEFAULT_RULES = `# 项目全局共识与协作公约 (Rules)

1. **遵循项目既有风格**：修改前先阅读 \`.agent-hub/INDEX.md\` 与相关源码文件，沿用当前目录结构、命名习惯、错误处理与类型契约，禁止凭猜测盲改或越权修改无关模块。
2. **克制管理依赖**：不无故新增第三方依赖或引入重型工具库，优先复用项目内已有能力与标准库。
3. **透明行动简报（禁原始思维链）**：严禁输出或传递原始思维链（CoT）；每次接手与交付必须在公开回复中使用结构化标签写清：
   - \`[INTENT: 一句话说明你打算干什么]\`
   - \`[DID: 简述你实际做了哪些改动、改了哪些文件、遇到了什么取舍或留下哪些注意点]\`
   方便人类指挥官审阅与下一位 Agent 无缝接棒。
4. **务实审查与门禁纪律**：禁止泛泛安全空话与免责套话，审查意见须落到具体文件、行号与可执行 Diff；关键决策或阻塞问题须通过 \`[DONE]\` / \`[LGTM]\` / \`[CHANGES_REQUESTED]\` / \`[HANDOFF @agentId: 原因]\` / \`[NEED_HUMAN: 问题]\` 同步，不私下跳过门禁。
`;

const DEFAULT_PLAN = `# 技术实施计划 (Plan)

> 尚未生成具体任务计划，等待架构师或外交官对线输出。
`;

const MAX_INDEX_LINES = 30;

export class HubManager {
  public getHubDir(workspacePath: string): string {
    return path.join(path.resolve(workspacePath), '.agent-hub');
  }

  public isInitialized(workspacePath: string): boolean {
    const hubDir = this.getHubDir(workspacePath);
    return (
      fs.existsSync(hubDir) &&
      fs.existsSync(path.join(hubDir, 'INDEX.md')) &&
      fs.existsSync(path.join(hubDir, 'state.json')) &&
      fs.existsSync(path.join(hubDir, 'public', 'feed.jsonl'))
    );
  }

  public initHub(workspacePath: string): void {
    const resolvedWs = path.resolve(workspacePath);
    if (!fs.existsSync(resolvedWs) || !fs.statSync(resolvedWs).isDirectory()) {
      throw new Error(`工作区目录无效: ${resolvedWs}`);
    }

    const hubDir = this.getHubDir(resolvedWs);
    this.checkHubPaths(resolvedWs);
    const publicDir = path.join(hubDir, 'public');
    const directDir = path.join(hubDir, 'direct');

    fs.mkdirSync(publicDir, { recursive: true });
    fs.mkdirSync(directDir, { recursive: true });

    const rulesPath = path.join(publicDir, 'rules.md');
    if (!fs.existsSync(rulesPath)) {
      fs.writeFileSync(rulesPath, DEFAULT_RULES, 'utf8');
    }

    const planPath = path.join(publicDir, 'plan.md');
    if (!fs.existsSync(planPath)) {
      fs.writeFileSync(planPath, DEFAULT_PLAN, 'utf8');
    }

    const feedPath = path.join(publicDir, 'feed.jsonl');
    if (!fs.existsSync(feedPath)) {
      fs.writeFileSync(feedPath, '', 'utf8');
    }

    const statePath = path.join(hubDir, 'state.json');
    if (!fs.existsSync(statePath)) {
      const initialState: HubState = {
        watermarks: {},
        lastSeq: 0,
        handoffTasks: [],
        updatedAt: new Date().toISOString(),
      };
      this.writeState(resolvedWs, initialState);
    }

    this.ensureGitignore(resolvedWs);
    this.refreshIndex(resolvedWs);
  }

  public ensureGitignore(workspacePath: string): void {
    const gitignorePath = path.join(path.resolve(workspacePath), '.gitignore');
    if (fs.lstatSync(gitignorePath, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('工作区 .gitignore 不能使用符号链接');
    }
    const entry = '.agent-hub/';
    if (fs.existsSync(gitignorePath)) {
      const raw = fs.readFileSync(gitignorePath, 'utf8');
      const lines = raw.split(/\r?\n/).map((l) => l.trim());
      if (
        lines.includes('.agent-hub') ||
        lines.includes('.agent-hub/') ||
        lines.includes('/.agent-hub') ||
        lines.includes('/.agent-hub/')
      ) {
        return;
      }
      const needsNewline = raw.length > 0 && !raw.endsWith('\n');
      const addition = `${needsNewline ? '\n' : ''}\n# AgentRelay workspace hub\n${entry}\n`;
      fs.appendFileSync(gitignorePath, addition, 'utf8');
    } else {
      fs.writeFileSync(gitignorePath, `# AgentRelay workspace hub\n${entry}\n`, 'utf8');
    }
  }

  private ensureInitialized(workspacePath: string): void {
    this.checkHubPaths(workspacePath);
    if (!this.isInitialized(workspacePath)) {
      this.initHub(workspacePath);
    }
  }

  private checkHubPaths(workspacePath: string): void {
    const hub = this.getHubDir(workspacePath);
    const entries = ['', 'public', 'direct', 'INDEX.md', 'state.json', 'state.json.tmp',
      'public/rules.md', 'public/plan.md', 'public/feed.jsonl', 'public/feed.jsonl.tmp'];
    for (const relPath of entries) {
      if (fs.lstatSync(path.join(hub, relPath), { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error('.agent-hub 的存储路径不能使用符号链接');
      }
    }
  }

  public readState(workspacePath: string): HubState {
    this.ensureInitialized(workspacePath);
    const statePath = path.join(this.getHubDir(workspacePath), 'state.json');
    try {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Partial<HubState> & {
        pendingHandoffs?: Record<string, LegacyHandoff[]>;
      };
      const legacy = Object.values(parsed.pendingHandoffs ?? {}).flat().map(({ timestamp, ...task }): StoredHandoff => ({
        ...task, workspacePath, status: 'pending', attempts: 0, createdAt: timestamp, updatedAt: timestamp,
      }));
      return {
        watermarks: parsed.watermarks && typeof parsed.watermarks === 'object' ? { ...parsed.watermarks } : {},
        lastSeq: typeof parsed.lastSeq === 'number' ? parsed.lastSeq : 0,
        handoffTasks: parsed.handoffTasks ?? legacy,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      };
    } catch (err) {
      throw new Error('无法读取 .agent-hub/state.json，已保留原文件。', { cause: err });
    }
  }

  private writeState(workspacePath: string, state: HubState): void {
    const statePath = path.join(this.getHubDir(workspacePath), 'state.json');
    const tmpPath = `${statePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmpPath, statePath);
  }

  public getRules(workspacePath: string): string {
    this.ensureInitialized(workspacePath);
    return fs.readFileSync(path.join(this.getHubDir(workspacePath), 'public', 'rules.md'), 'utf8');
  }

  public updateRules(workspacePath: string, content: string): string {
    this.ensureInitialized(workspacePath);
    const rulesPath = path.join(this.getHubDir(workspacePath), 'public', 'rules.md');
    fs.writeFileSync(rulesPath, content, 'utf8');
    this.refreshIndex(workspacePath);
    return content;
  }

  public getIndexContent(workspacePath: string): string {
    this.ensureInitialized(workspacePath);
    return fs.readFileSync(path.join(this.getHubDir(workspacePath), 'INDEX.md'), 'utf8');
  }

  public writePublicArtifact(workspacePath: string, relPublicPath: string, content: string): string {
    this.ensureInitialized(workspacePath);
    const publicDir = path.join(this.getHubDir(workspacePath), 'public');
    const cleanRel = relPublicPath.replace(/^public[\\/]/, '');
    const target = this.resolveSafePath(publicDir, cleanRel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
    this.refreshIndex(workspacePath);
    return path.relative(this.getHubDir(workspacePath), target).replace(/\\/g, '/');
  }

  public getPublicMessages(workspacePath: string): PublicMessage[] {
    this.ensureInitialized(workspacePath);
    const feedPath = path.join(this.getHubDir(workspacePath), 'public', 'feed.jsonl');
    const raw = fs.readFileSync(feedPath, 'utf8');
    const messages: PublicMessage[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        messages.push(JSON.parse(trimmed) as PublicMessage);
      } catch {
        // Skip corrupted line
      }
    }
    return messages;
  }

  public appendPublicMessage(
    workspacePath: string,
    input: {
      authorId: AgentId | 'human' | 'system';
      authorName: string;
      kind: PublicMessage['kind'];
      content: string;
      pinned?: boolean;
      runId?: string;
    },
  ): PublicMessage {
    this.ensureInitialized(workspacePath);
    const state = this.readState(workspacePath);
    const existing = this.getPublicMessages(workspacePath);
    const maxExistingSeq = existing.reduce((max, m) => Math.max(max, m.seq || 0), 0);
    const nextSeq = Math.max(state.lastSeq, maxExistingSeq) + 1;

    const message: PublicMessage = {
      seq: nextSeq,
      id: `pub_${crypto.randomUUID().slice(0, 8)}`,
      authorId: input.authorId,
      authorName: input.authorName,
      kind: input.kind,
      content: input.content.trim(),
      pinned: input.pinned,
      runId: input.runId,
      timestamp: new Date().toISOString(),
    };

    const feedPath = path.join(this.getHubDir(workspacePath), 'public', 'feed.jsonl');
    fs.appendFileSync(feedPath, `${JSON.stringify(message)}\n`, 'utf8');

    state.lastSeq = nextSeq;
    state.updatedAt = message.timestamp;
    this.writeState(workspacePath, state);
    this.refreshIndex(workspacePath);

    return message;
  }

  public getUnreadPublicDelta(workspacePath: string, agentId: AgentId): PublicMessage[] {
    this.ensureInitialized(workspacePath);
    const state = this.readState(workspacePath);
    const watermark = state.watermarks[agentId] ?? 0;
    return this.getPublicMessages(workspacePath).filter((msg) => msg.seq > watermark);
  }

  public markPublicRead(workspacePath: string, agentId: AgentId, upToSeq?: number): number {
    this.ensureInitialized(workspacePath);
    const state = this.readState(workspacePath);
    const targetSeq = upToSeq ?? state.lastSeq;
    const prev = state.watermarks[agentId] ?? 0;
    const next = Math.max(prev, targetSeq);
    state.watermarks[agentId] = next;
    state.updatedAt = new Date().toISOString();
    this.writeState(workspacePath, state);
    return next;
  }

  public clearPublicMessages(
    workspacePath: string,
    options?: {
      keepPinned?: boolean;
      onlyRunMessages?: boolean;
      excludeRunIds?: ReadonlySet<string>;
    },
  ): { removedCount: number; remainingCount: number; overview: HubOverview } {
    this.ensureInitialized(workspacePath);
    const state = this.readState(workspacePath);
    const existing = this.getPublicMessages(workspacePath);
    const maxExistingSeq = existing.reduce((max, m) => Math.max(max, m.seq || 0), 0);
    const keepPinned = Boolean(options?.keepPinned);
    const onlyRunMessages = Boolean(options?.onlyRunMessages);
    const excludeRunIds = options?.excludeRunIds;

    const kept = existing.filter((msg) => {
      if (keepPinned && msg.pinned) return true;
      if (onlyRunMessages) {
        if (!msg.runId) return true;
        if (excludeRunIds?.has(msg.runId)) return true;
        return false;
      }
      return false;
    });

    const removedCount = existing.length - kept.length;
    const feedPath = path.join(this.getHubDir(workspacePath), 'public', 'feed.jsonl');
    const tmpPath = `${feedPath}.tmp`;
    const serialized = kept.length > 0 ? `${kept.map((m) => JSON.stringify(m)).join('\n')}\n` : '';
    fs.writeFileSync(tmpPath, serialized, 'utf8');
    fs.renameSync(tmpPath, feedPath);

    // Keep lastSeq strictly monotonic so future messages never collide with prior watermarks
    state.lastSeq = Math.max(state.lastSeq, maxExistingSeq);
    for (const agentId of Object.keys(state.watermarks)) {
      const prevWm = state.watermarks[agentId] ?? 0;
      const hasKeptUnread = kept.some((m) => m.seq > prevWm);
      if (!hasKeptUnread) {
        state.watermarks[agentId] = Math.max(prevWm, state.lastSeq);
      }
    }
    state.updatedAt = new Date().toISOString();
    this.writeState(workspacePath, state);
    this.refreshIndex(workspacePath);

    return {
      removedCount,
      remainingCount: kept.length,
      overview: this.getOverview(workspacePath),
    };
  }

  public deletePublicMessage(
    workspacePath: string,
    messageId: string,
  ): { id: string; overview: HubOverview } {
    this.ensureInitialized(workspacePath);
    const existing = this.getPublicMessages(workspacePath);
    const next = existing.filter((m) => m.id !== messageId);
    if (next.length === existing.length) {
      throw new Error(`未找到公共区消息 "${messageId}"`);
    }
    const feedPath = path.join(this.getHubDir(workspacePath), 'public', 'feed.jsonl');
    const tmpPath = `${feedPath}.tmp`;
    const serialized = next.length > 0 ? `${next.map((m) => JSON.stringify(m)).join('\n')}\n` : '';
    fs.writeFileSync(tmpPath, serialized, 'utf8');
    fs.renameSync(tmpPath, feedPath);

    this.refreshIndex(workspacePath);
    return {
      id: messageId,
      overview: this.getOverview(workspacePath),
    };
  }

  private publicHandoff({ claimToken: _token, idempotencyKey: _key, ...task }: StoredHandoff): HandoffTask {
    return task;
  }

  private handoffState(workspacePath: string, now = Date.now()): HubState {
    const state = this.readState(workspacePath);
    let changed = false;
    for (const task of state.handoffTasks) {
      if (task.status === 'claimed' && Date.parse(task.leaseExpiresAt ?? '') <= now) {
        // An expired desktop task may still be modifying files. Linked runs wait for review.
        const retry = !task.runId && task.attempts < MAX_HANDOFF_ATTEMPTS;
        task.status = retry ? 'pending' : 'failed';
        task.error = retry ? undefined : '领取租约已过期，请确认旧执行已停止后再重试。';
        task.claimToken = undefined;
        task.claimedBy = undefined;
        task.claimedModel = undefined;
        task.leaseExpiresAt = undefined;
        task.updatedAt = new Date(now).toISOString();
        changed = true;
      }
    }
    if (changed) this.saveHandoffs(workspacePath, state);
    return state;
  }

  private saveHandoffs(workspacePath: string, state: HubState): void {
    const terminal = state.handoffTasks.filter((task) => task.status === 'acked' || task.status === 'failed')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const expiredIds = new Set(terminal.slice(50).map((task) => task.id));
    state.handoffTasks = state.handoffTasks.filter((task) => !expiredIds.has(task.id) || Boolean(task.runId));
    state.updatedAt = new Date().toISOString();
    this.writeState(workspacePath, state);
  }

  public enqueueHandoff(workspacePath: string, input: NewHandoff): { task: HandoffTask; created: boolean } {
    const state = this.handoffState(workspacePath);
    const key = input.idempotencyKey;
    const existing = key ? state.handoffTasks.find((task) =>
      task.idempotencyKey === key && task.fromAgentId === input.fromAgentId,
    ) : undefined;
    if (existing) {
      if (existing.toAgentId !== input.toAgentId || existing.summary !== input.summary.trim() ||
          existing.requestedModel !== input.requestedModel || existing.artifactPath !== input.artifactPath) {
        throw new HandoffConflict('该幂等键已被另一条交棒任务使用');
      }
      return { task: this.publicHandoff(existing), created: false };
    }
    const timestamp = new Date().toISOString();
    const task: StoredHandoff = {
      ...input, id: `ho_${crypto.randomUUID()}`, workspacePath, summary: input.summary.trim(),
      status: 'pending', attempts: 0, createdAt: timestamp, updatedAt: timestamp,
    };
    state.handoffTasks.push(task);
    this.saveHandoffs(workspacePath, state);
    return { task: this.publicHandoff(task), created: true };
  }

  public peekHandoffs(workspacePath: string, agentId: string): HandoffTask[] {
    return this.handoffState(workspacePath).handoffTasks
      .filter((task) => task.toAgentId === agentId && (task.status === 'pending' || task.status === 'claimed'))
      .map((task) => this.publicHandoff(task));
  }

  public getHandoff(workspacePath: string, taskId: string): HandoffTask | undefined {
    const task = this.handoffState(workspacePath).handoffTasks.find((item) => item.id === taskId);
    return task ? this.publicHandoff(task) : undefined;
  }

  public claimHandoff(workspacePath: string, taskId: string, agentId: string, workerId: string, model?: string): HandoffClaim {
    const state = this.handoffState(workspacePath);
    const task = state.handoffTasks.find((item) => item.id === taskId && item.toAgentId === agentId);
    if (!task || task.status !== 'pending') throw new HandoffConflict('该任务已被领取、已结束或不属于当前 Agent');
    if (task.requestedModel && task.requestedModel !== model && task.modelFallbackPolicy !== 'fallback_same_agent') {
      throw new HandoffConflict(`该任务需要模型 ${task.requestedModel}`);
    }
    task.status = 'claimed';
    task.claimedBy = workerId;
    task.claimedModel = model;
    task.claimToken = crypto.randomUUID();
    task.attempts += 1;
    task.updatedAt = new Date().toISOString();
    task.leaseExpiresAt = new Date(Date.now() + HANDOFF_LEASE_MS).toISOString();
    this.saveHandoffs(workspacePath, state);
    return { task: this.publicHandoff(task), claimToken: task.claimToken };
  }

  public settleHandoff(
    workspacePath: string, taskId: string, agentId: string, claimToken: string,
    outcome: { result: HandoffResult } | { error: string; requeue?: boolean } | { renew: true },
  ): { task: HandoffTask; changed: boolean } {
    const state = this.handoffState(workspacePath);
    const task = state.handoffTasks.find((item) => item.id === taskId && item.toAgentId === agentId);
    if (!task || !claimToken || task.claimToken !== claimToken) throw new HandoffConflict('领取凭据无效或租约已过期');
    if (task.status === 'acked' && 'result' in outcome) return { task: this.publicHandoff(task), changed: false };
    if (task.status !== 'claimed') throw new HandoffConflict('该任务当前不在已领取状态');
    if ('renew' in outcome) {
      task.leaseExpiresAt = new Date(Date.now() + HANDOFF_LEASE_MS).toISOString();
    } else if ('result' in outcome) {
      if (task.requestedModel && task.modelFallbackPolicy !== 'fallback_same_agent' &&
          outcome.result.actualModel !== task.requestedModel) {
        throw new HandoffConflict(`结果必须报告所要求的模型 ${task.requestedModel}`);
      }
      task.result = outcome.result;
      task.status = 'acked';
      task.leaseExpiresAt = undefined;
    } else {
      task.status = outcome.requeue && task.attempts < MAX_HANDOFF_ATTEMPTS ? 'pending' : 'failed';
      task.error = outcome.error;
      task.claimToken = undefined;
      task.claimedBy = undefined;
      task.claimedModel = undefined;
      task.leaseExpiresAt = undefined;
    }
    task.updatedAt = new Date().toISOString();
    this.saveHandoffs(workspacePath, state);
    return { task: this.publicHandoff(task), changed: true };
  }

  public cancelPendingHandoff(workspacePath: string, taskId: string): void {
    const state = this.handoffState(workspacePath);
    const task = state.handoffTasks.find((item) => item.id === taskId && item.status === 'pending');
    if (!task) return;
    task.status = 'failed';
    task.error = '运行已停止，待领取的交棒已撤回。';
    task.updatedAt = new Date().toISOString();
    this.saveHandoffs(workspacePath, state);
  }

  public getDirectMessages(workspacePath: string, channelId: string): DirectMessage[] {
    this.ensureInitialized(workspacePath);
    const safeChannel = this.sanitizeChannelId(channelId);
    const channelPath = this.resolveSafePath(
      path.join(this.getHubDir(workspacePath), 'direct'),
      `${safeChannel}.jsonl`,
    );
    if (!fs.existsSync(channelPath)) {
      return [];
    }
    const raw = fs.readFileSync(channelPath, 'utf8');
    const messages: DirectMessage[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        messages.push(JSON.parse(trimmed) as DirectMessage);
      } catch {
        // Ignore malformed line
      }
    }
    return messages;
  }

  public appendDirectMessage(
    workspacePath: string,
    input: Omit<DirectMessage, 'id' | 'timestamp'>,
  ): DirectMessage {
    this.ensureInitialized(workspacePath);
    const safeChannel = this.sanitizeChannelId(input.channelId);
    const directDir = path.join(this.getHubDir(workspacePath), 'direct');
    const channelPath = this.resolveSafePath(directDir, `${safeChannel}.jsonl`);

    const message: DirectMessage = {
      ...input,
      channelId: safeChannel,
      id: `dm_${crypto.randomUUID().slice(0, 8)}`,
      timestamp: new Date().toISOString(),
    };

    fs.appendFileSync(channelPath, `${JSON.stringify(message)}\n`, 'utf8');
    this.refreshIndex(workspacePath);
    return message;
  }

  public listDirectChannels(workspacePath: string): DirectChannelSummary[] {
    this.ensureInitialized(workspacePath);
    const directDir = path.join(this.getHubDir(workspacePath), 'direct');
    if (!fs.existsSync(directDir)) return [];

    const entries = fs.readdirSync(directDir, { withFileTypes: true });
    const summaries: DirectChannelSummary[] = [];

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      const channelId = entry.name.slice(0, -'.jsonl'.length);
      const msgs = this.getDirectMessages(workspacePath, channelId);
      if (msgs.length === 0) continue;
      const participants = Array.from(
        new Set(msgs.flatMap((m) => [String(m.fromAgentId), String(m.toAgentId)])),
      );
      const last = msgs[msgs.length - 1];
      summaries.push({
        channelId,
        participants,
        messageCount: msgs.length,
        lastMessagePreview: last.content.replace(/\s+/g, ' ').slice(0, 80),
        updatedAt: last.timestamp,
      });
    }

    return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  public readHubFile(workspacePath: string, relPath: string): string {
    this.ensureInitialized(workspacePath);
    const hubDir = this.getHubDir(workspacePath);
    const target = this.resolveSafePath(hubDir, relPath);
    if (!fs.existsSync(target)) {
      throw new Error(`Hub 文件不存在: ${relPath}`);
    }
    const stat = fs.statSync(target);
    if (!stat.isFile()) {
      throw new Error(`目标路径不是文件: ${relPath}`);
    }
    return fs.readFileSync(target, 'utf8');
  }

  public getFileTree(workspacePath: string): HubFileNode[] {
    this.ensureInitialized(workspacePath);
    const hubDir = this.getHubDir(workspacePath);
    return this.scanTree(hubDir, hubDir);
  }

  private scanTree(rootDir: string, currentDir: string): HubFileNode[] {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    const nodes: HubFileNode[] = [];
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPath = path.relative(rootDir, fullPath).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        nodes.push({
          name: entry.name,
          relPath,
          isDir: true,
          children: this.scanTree(rootDir, fullPath),
        });
      } else if (entry.isFile()) {
        const stat = fs.statSync(fullPath);
        nodes.push({
          name: entry.name,
          relPath,
          isDir: false,
          size: stat.size,
        });
      }
    }
    return nodes;
  }

  public refreshIndex(workspacePath: string): string {
    const hubDir = this.getHubDir(workspacePath);
    const publicDir = path.join(hubDir, 'public');
    const rulesPath = path.join(publicDir, 'rules.md');
    const planPath = path.join(publicDir, 'plan.md');

    const rulesRaw = fs.existsSync(rulesPath) ? fs.readFileSync(rulesPath, 'utf8') : '';
    const planRaw = fs.existsSync(planPath) ? fs.readFileSync(planPath, 'utf8') : '';
    const publicMsgs = this.existsFeed(workspacePath) ? this.getPublicMessagesSafe(workspacePath) : [];
    const channels = this.listDirectChannelsSafe(workspacePath);

    const ruleSummary = this.summarizeFirstLines(rulesRaw, 2) || '遵守项目架构边界与零安全空话规范';
    const planSummary = this.summarizeFirstLines(planRaw, 1) || '待生成/更新实施计划';
    const pinnedMsgs = publicMsgs.filter((m) => m.pinned).slice(-2);
    const latestMsg = publicMsgs[publicMsgs.length - 1];

    const lines: string[] = [
      '# .agent-hub INDEX (<=30行省Token轻索引)',
      '',
      '## 置顶红线',
      `- ${ruleSummary}`,
      ...pinnedMsgs.map((m) => `- [置顶 #${m.seq}] ${m.authorName}: ${this.compactLine(m.content, 72)}`),
      '',
      '## 文件索引与摘要',
      `- \`public/rules.md\`: 全局共识与禁止事项`,
      `- \`public/plan.md\`: ${planSummary}`,
      `- \`public/feed.jsonl\`: 共 ${publicMsgs.length} 条广播${latestMsg ? ` (最新 #${latestMsg.seq}: ${this.compactLine(latestMsg.content, 50)})` : ''}`,
      `- \`state.json\`: 各 Agent 已读游标 watermarks`,
    ];

    // List extra files in public/ if any
    if (fs.existsSync(publicDir)) {
      const extraPublic = fs
        .readdirSync(publicDir)
        .filter((name) => !['rules.md', 'plan.md', 'feed.jsonl'].includes(name))
        .slice(0, 4);
      for (const file of extraPublic) {
        lines.push(`- \`public/${file}\`: 产物文档`);
      }
    }

    if (channels.length > 0) {
      lines.push('## 私聊/对线频道');
      for (const ch of channels.slice(0, 6)) {
        lines.push(`- \`direct/${ch.channelId}.jsonl\`: ${ch.messageCount}条 (${this.compactLine(ch.lastMessagePreview, 44)})`);
      }
    }

    const runsDir = path.join(hubDir, 'runs');
    if (fs.existsSync(runsDir)) {
      const latestRunEntries = fs
        .readdirSync(runsDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
        .slice(-2)
        .reverse();
      if (latestRunEntries.length > 0) {
        lines.push('## 运行决策与交接目录');
        for (const runDirName of latestRunEntries) {
          const handoffsDir = path.join(runsDir, runDirName, 'handoffs');
          const count = fs.existsSync(handoffsDir)
            ? fs.readdirSync(handoffsDir).filter((f) => f.endsWith('.md')).length
            : 0;
          lines.push(`- \`runs/${runDirName}/decisions.md\` (交接原文 ${count} 份)`);
        }
      }
    }

    lines.push('', '> 提示: 仅按需读取上述文件，禁止全量重复扫描。');

    const clamped = lines.slice(0, MAX_INDEX_LINES).join('\n') + '\n';
    fs.writeFileSync(path.join(hubDir, 'INDEX.md'), clamped, 'utf8');
    return clamped;
  }

  private resolveSafeRunPath(workspacePath: string, ...segments: string[]): string {
    const hubDir = this.getHubDir(workspacePath);
    if (fs.lstatSync(hubDir, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('.agent-hub 的存储路径不能使用符号链接');
    }
    const rel = segments.length > 0 ? path.join('runs', ...segments) : 'runs';
    return this.resolveSafePath(hubDir, rel);
  }

  private normalizeRunRecord(raw: Partial<RunHandoffRecord>, fallbackId: string): RunHandoffRecord {
    const list = (val: unknown): string[] =>
      Array.isArray(val) ? val.filter((item): item is string => typeof item === 'string') : [];
    return {
      runId: typeof raw.runId === 'string' && raw.runId.trim() ? raw.runId : fallbackId,
      pipelineName: typeof raw.pipelineName === 'string' && raw.pipelineName.trim() ? raw.pipelineName : '运行任务',
      goal: typeof raw.goal === 'string' ? raw.goal : '',
      decisions: list(raw.decisions),
      rejected: list(raw.rejected),
      humanConstraints: list(raw.humanConstraints),
      verifications: list(raw.verifications),
      nextStep: typeof raw.nextStep === 'string' ? raw.nextStep : undefined,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
    };
  }

  public initRunRecord(
    workspacePath: string,
    runId: string,
    pipelineName: string,
    goal: string,
  ): { record: RunHandoffRecord; relPath: string } {
    this.ensureInitialized(workspacePath);
    const safeId = this.sanitizeChannelId(runId);
    const runDir = this.resolveSafeRunPath(workspacePath, safeId);
    const handoffsDir = this.resolveSafeRunPath(workspacePath, safeId, 'handoffs');
    fs.mkdirSync(runDir, { recursive: true });
    fs.mkdirSync(handoffsDir, { recursive: true });
    const existing = this.getRunRecord(workspacePath, safeId);
    if (existing) {
      const newJsonPath = this.resolveSafeRunPath(workspacePath, safeId, 'decisions.json');
      const newMdPath = this.resolveSafeRunPath(workspacePath, safeId, 'decisions.md');
      if (!fs.existsSync(newJsonPath) || !fs.existsSync(newMdPath)) {
        this.writeRunRecord(workspacePath, existing);
        this.refreshIndex(workspacePath);
      }
      return { record: existing, relPath: `runs/${safeId}/decisions.md` };
    }
    const record: RunHandoffRecord = {
      runId: safeId,
      pipelineName,
      goal: goal.trim().slice(0, 400),
      decisions: [],
      rejected: [],
      humanConstraints: [],
      verifications: [],
      updatedAt: new Date().toISOString(),
    };
    this.writeRunRecord(workspacePath, record);
    this.refreshIndex(workspacePath);
    return { record, relPath: `runs/${safeId}/decisions.md` };
  }

  public getRunRecord(workspacePath: string, runId: string): RunHandoffRecord | undefined {
    const safeId = this.sanitizeChannelId(runId);
    const jsonPath = this.resolveSafeRunPath(workspacePath, safeId, 'decisions.json');
    const legacyJsonPath = this.resolveSafeRunPath(workspacePath, `${safeId}.json`);
    const targetPath = fs.existsSync(jsonPath)
      ? jsonPath
      : fs.existsSync(legacyJsonPath)
        ? legacyJsonPath
        : undefined;
    if (!targetPath) return undefined;
    try {
      const parsed = JSON.parse(fs.readFileSync(targetPath, 'utf8')) as Partial<RunHandoffRecord>;
      return this.normalizeRunRecord(parsed, safeId);
    } catch {
      return undefined;
    }
  }

  public getRunRecordMarkdown(workspacePath: string, runId: string): string {
    const safeId = this.sanitizeChannelId(runId);
    const mdPath = this.resolveSafeRunPath(workspacePath, safeId, 'decisions.md');
    if (fs.existsSync(mdPath)) {
      try {
        return fs.readFileSync(mdPath, 'utf8');
      } catch {
        return '';
      }
    }
    const legacyMdPath = this.resolveSafeRunPath(workspacePath, `${safeId}.md`);
    if (fs.existsSync(legacyMdPath)) {
      try {
        return fs.readFileSync(legacyMdPath, 'utf8');
      } catch {
        return '';
      }
    }
    const legacyRecord = this.getRunRecord(workspacePath, safeId);
    return legacyRecord ? this.renderRunRecordMarkdown(legacyRecord) : '';
  }

  public writeRunHandoff(
    workspacePath: string,
    runId: string,
    input: {
      stepDefId: string;
      stepName: string;
      fromAgentId: string;
      fromAgentName: string;
      toAgentId?: string;
      round: number;
      kind: string;
      model?: string;
      roleLabel?: string;
      intent?: string;
      didWhat?: string;
      artifactPaths?: string[];
      verbatimContent: string;
    },
  ): { relPath: string; fileName: string } {
    this.ensureInitialized(workspacePath);
    const safeRunId = this.sanitizeChannelId(runId);
    const handoffsDir = this.resolveSafeRunPath(workspacePath, safeRunId, 'handoffs');
    fs.mkdirSync(handoffsDir, { recursive: true });

    const existingCount = fs
      .readdirSync(handoffsDir)
      .filter((name) => name.endsWith('.md')).length;
    const seq = String(existingCount + 1).padStart(2, '0');
    const safeStep = this.sanitizeChannelId(input.stepDefId).slice(0, 40);
    const roundSuffix = input.round > 1 ? `-r${input.round}` : '';
    const fileName = `${seq}-${safeStep}${roundSuffix}.md`;

    const targetPath = this.resolveSafeRunPath(workspacePath, safeRunId, 'handoffs', fileName);
    const tmpPath = this.resolveSafeRunPath(workspacePath, safeRunId, 'handoffs', `${fileName}.tmp`);

    const metaLines = [
      `# 交接原文 ${seq}: ${input.stepName}`,
      '',
      `- 运行 ID: \`${safeRunId}\``,
      `- 交棒方: ${input.fromAgentName} (\`${input.fromAgentId}\`)${input.model ? ` · 模型 \`${input.model}\`` : ''}${input.roleLabel ? ` · 角色 ${input.roleLabel}` : ''}`,
      input.toAgentId ? `- 接棒方: \`${input.toAgentId}\`` : '',
      `- 阶段类型: \`${input.kind}\` (Round ${input.round})`,
      `- 生成时间: ${new Date().toISOString()}`,
      input.artifactPaths && input.artifactPaths.length > 0
        ? `- 关联产物: ${input.artifactPaths.map((p) => `\`${p}\``).join(', ')}`
        : '',
      input.intent ? `- 本步意图: ${input.intent}` : '',
      input.didWhat ? `- 行动简报: ${input.didWhat}` : '',
      '',
      '## 完整交接原文',
      '',
      input.verbatimContent.trim() || '（无正文输出）',
      '',
    ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === '')).join('\n');

    fs.writeFileSync(tmpPath, metaLines, 'utf8');
    fs.renameSync(tmpPath, targetPath);
    this.refreshIndex(workspacePath);
    return {
      relPath: `runs/${safeRunId}/handoffs/${fileName}`,
      fileName,
    };
  }

  public writeRunGateLog(
    workspacePath: string,
    runId: string,
    input: {
      stepDefId: string;
      stepName: string;
      round: number;
      command: string;
      status: 'passed' | 'failed' | 'timeout';
      exitCode: number | null;
      durationMs: number;
      rawOutput: string;
    },
  ): { relPath: string; fileName: string } {
    this.ensureInitialized(workspacePath);
    const safeRunId = this.sanitizeChannelId(runId);
    const gatesDir = this.resolveSafeRunPath(workspacePath, safeRunId, 'gates');
    fs.mkdirSync(gatesDir, { recursive: true });

    const existingCount = fs
      .readdirSync(gatesDir)
      .filter((name) => name.endsWith('.log')).length;
    const seq = String(existingCount + 1).padStart(2, '0');
    const safeStep = this.sanitizeChannelId(input.stepDefId).slice(0, 40);
    const fileName = `${seq}-${safeStep}-r${input.round}.log`;

    const targetPath = this.resolveSafeRunPath(workspacePath, safeRunId, 'gates', fileName);
    const tmpPath = this.resolveSafeRunPath(workspacePath, safeRunId, 'gates', `${fileName}.tmp`);

    const header = [
      `# Gate Command Log`,
      `# Run: ${safeRunId} | Step: ${input.stepName} (${input.stepDefId}) | Round: ${input.round}`,
      `# Command: ${input.command}`,
      `# Status: ${input.status} | ExitCode: ${input.exitCode ?? 'null'} | DurationMs: ${input.durationMs}`,
      `# Timestamp: ${new Date().toISOString()}`,
      `--------------------------------------------------------------------------------`,
      '',
    ].join('\n');

    fs.writeFileSync(tmpPath, `${header}${input.rawOutput}\n`, 'utf8');
    fs.renameSync(tmpPath, targetPath);
    return {
      relPath: `runs/${safeRunId}/gates/${fileName}`,
      fileName,
    };
  }

  public updateRunRecord(
    workspacePath: string,
    runId: string,
    patch: {
      pipelineName?: string;
      goal?: string;
      decisions?: string[];
      rejected?: string[];
      humanConstraints?: string[];
      verifications?: string[];
      nextStep?: string;
    },
  ): RunHandoffRecord {
    this.ensureInitialized(workspacePath);
    const safeId = this.sanitizeChannelId(runId);
    const current = this.getRunRecord(workspacePath, safeId) ?? {
      runId: safeId,
      pipelineName: patch.pipelineName ?? '运行任务',
      goal: (patch.goal ?? '').trim().slice(0, 400),
      decisions: [],
      rejected: [],
      humanConstraints: [],
      verifications: [],
      updatedAt: new Date().toISOString(),
    };

    const mergeUnique = (prev: string[], incoming?: string[], maxItems = 12): string[] => {
      if (!incoming || incoming.length === 0) return prev;
      const out = [...prev];
      for (const raw of incoming) {
        const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, 240);
        if (cleaned && !out.includes(cleaned)) {
          out.push(cleaned);
        }
      }
      return out.slice(-maxItems);
    };

    const updated: RunHandoffRecord = {
      ...current,
      decisions: mergeUnique(current.decisions, patch.decisions),
      rejected: mergeUnique(current.rejected, patch.rejected),
      humanConstraints: mergeUnique(current.humanConstraints, patch.humanConstraints),
      verifications: mergeUnique(current.verifications, patch.verifications),
      nextStep: patch.nextStep !== undefined ? patch.nextStep.replace(/\s+/g, ' ').trim().slice(0, 300) : current.nextStep,
      updatedAt: new Date().toISOString(),
    };
    this.writeRunRecord(workspacePath, updated);
    this.refreshIndex(workspacePath);
    return updated;
  }

  private renderRunRecordMarkdown(record: RunHandoffRecord): string {
    const renderList = (items: string[], emptyText: string) =>
      items.length > 0 ? items.map((item) => `- ${item}`).join('\n') : `- ${emptyText}`;

    return [
      `# 运行交接与决策记录 (${record.runId})`,
      '',
      `- 流程: ${record.pipelineName}`,
      `- 任务目标: ${record.goal}`,
      `- 更新时间: ${record.updatedAt}`,
      '',
      '## 1. 已确认决定与原因 (Decisions & Why)',
      renderList(record.decisions, '（暂无）'),
      '',
      '## 2. 已排除 / 失败的方案（禁止改回或重复踩坑）',
      renderList(record.rejected, '（暂无）'),
      '',
      '## 3. 人类追加限制与要求',
      renderList(record.humanConstraints, '（暂无）'),
      '',
      '## 4. 测试与门禁验证结果',
      renderList(record.verifications, '（暂无）'),
      '',
      '## 5. 下一步交接重点',
      record.nextStep ? `- ${record.nextStep}` : '- （按流水线继续推进）',
      '',
    ].join('\n');
  }

  private writeRunRecord(workspacePath: string, record: RunHandoffRecord): void {
    const runDir = this.resolveSafeRunPath(workspacePath, record.runId);
    fs.mkdirSync(runDir, { recursive: true });
    const jsonPath = this.resolveSafeRunPath(workspacePath, record.runId, 'decisions.json');
    const mdPath = this.resolveSafeRunPath(workspacePath, record.runId, 'decisions.md');
    const tmpJson = this.resolveSafeRunPath(workspacePath, record.runId, 'decisions.json.tmp');
    fs.writeFileSync(tmpJson, JSON.stringify(record, null, 2), 'utf8');
    fs.renameSync(tmpJson, jsonPath);

    const markdown = this.renderRunRecordMarkdown(record);
    const tmpMd = this.resolveSafeRunPath(workspacePath, record.runId, 'decisions.md.tmp');
    fs.writeFileSync(tmpMd, markdown, 'utf8');
    fs.renameSync(tmpMd, mdPath);
  }

  public getOverview(workspacePath: string): HubOverview {
    const resolved = path.resolve(workspacePath);
    if (!this.isInitialized(resolved)) {
      return {
        workspacePath: resolved,
        initialized: false,
        indexContent: '',
        rulesContent: '',
        watermarks: {},
        publicMessages: [],
        directChannels: [],
        files: [],
      };
    }

    const state = this.readState(resolved);
    return {
      workspacePath: resolved,
      initialized: true,
      indexContent: this.getIndexContent(resolved),
      rulesContent: this.getRules(resolved),
      watermarks: state.watermarks,
      publicMessages: this.getPublicMessages(resolved),
      directChannels: this.listDirectChannels(resolved),
      files: this.getFileTree(resolved),
    };
  }

  private existsFeed(workspacePath: string): boolean {
    return fs.existsSync(path.join(this.getHubDir(workspacePath), 'public', 'feed.jsonl'));
  }

  private getPublicMessagesSafe(workspacePath: string): PublicMessage[] {
    const feedPath = path.join(this.getHubDir(workspacePath), 'public', 'feed.jsonl');
    if (!fs.existsSync(feedPath)) return [];
    const raw = fs.readFileSync(feedPath, 'utf8');
    const out: PublicMessage[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        out.push(JSON.parse(trimmed) as PublicMessage);
      } catch {
        // ignore
      }
    }
    return out;
  }

  private listDirectChannelsSafe(workspacePath: string): DirectChannelSummary[] {
    const directDir = path.join(this.getHubDir(workspacePath), 'direct');
    if (!fs.existsSync(directDir)) return [];
    const entries = fs.readdirSync(directDir, { withFileTypes: true });
    const out: DirectChannelSummary[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      const channelId = entry.name.slice(0, -'.jsonl'.length);
      const raw = fs.readFileSync(path.join(directDir, entry.name), 'utf8');
      const msgs: DirectMessage[] = [];
      for (const line of raw.split(/\r?\n/)) {
        const t = line.trim();
        if (!t) continue;
        try {
          msgs.push(JSON.parse(t) as DirectMessage);
        } catch {
          // ignore
        }
      }
      if (msgs.length === 0) continue;
      const last = msgs[msgs.length - 1];
      out.push({
        channelId,
        participants: Array.from(new Set(msgs.flatMap((m) => [String(m.fromAgentId), String(m.toAgentId)]))),
        messageCount: msgs.length,
        lastMessagePreview: last.content.replace(/\s+/g, ' ').slice(0, 80),
        updatedAt: last.timestamp,
      });
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  private resolveSafePath(baseDir: string, unsafeRelPath: string): string {
    if (!unsafeRelPath || typeof unsafeRelPath !== 'string') {
      throw new Error('文件路径不能为空');
    }
    if (path.isAbsolute(unsafeRelPath) || /^[a-zA-Z]:/.test(unsafeRelPath)) {
      throw new Error(`禁止使用绝对路径: ${unsafeRelPath}`);
    }
    const normalizedBase = path.resolve(baseDir);
    const resolvedTarget = path.resolve(normalizedBase, unsafeRelPath);
    const rel = path.relative(normalizedBase, resolvedTarget);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`检测到非法路径穿越: ${unsafeRelPath}`);
    }
    let entryPath = normalizedBase;
    for (const segment of rel.split(path.sep)) {
      entryPath = path.join(entryPath, segment);
      if (fs.lstatSync(entryPath, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error('.agent-hub 的文件不能使用符号链接');
      }
    }
    return resolvedTarget;
  }

  private sanitizeChannelId(channelId: string): string {
    const cleaned = channelId.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
    if (!cleaned) {
      throw new Error('无效的频道 ID');
    }
    return cleaned;
  }

  private summarizeFirstLines(text: string, maxItems: number): string {
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && !l.startsWith('>'))
      .slice(0, maxItems)
      .map((l) => this.compactLine(l, 70));
    return lines.join('；');
  }

  private compactLine(text: string, maxLen: number): string {
    const single = text.replace(/\s+/g, ' ').trim();
    return single.length > maxLen ? `${single.slice(0, maxLen - 1)}…` : single;
  }
}
