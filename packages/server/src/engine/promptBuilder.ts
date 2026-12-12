import crypto from 'node:crypto';
import type {
  AgentConfig,
  PipelineStepDef,
  PromptDeliveryMode,
  RunRecord,
  SessionContextWaterline,
  StepExecution,
  StepSessionBinding,
  TurnContextBreakdown,
} from '@agent-relay/shared';
import type { ConfigStore } from '../config/store.js';
import type { GitManager } from '../hub/gitManager.js';
import type { HubManager } from '../hub/hubManager.js';

export const DEFAULT_API_INLINE_MAX_CHARS = 64_000;
export const DEFAULT_MAX_SESSION_INPUT_TOKENS = 120_000;
export const DEFAULT_SESSION_IDLE_TTL_MS = 30 * 60 * 1000;
const SESSION_WATERLINE_WARNING_RATIO = 0.75;
const CLI_HANDOFF_INLINE_LIMIT = 4_000;

export function estimateTokensFromChars(chars: number): number {
  if (!Number.isFinite(chars) || chars <= 0) return 0;
  return Math.max(1, Math.ceil(chars / 3));
}

export interface SessionWaterlineEvaluation {
  shouldRotate: boolean;
  waterline: SessionContextWaterline;
  idleMs?: number;
}

export function buildSessionWaterlineSnapshot(
  binding: StepSessionBinding,
  maxSessionInputTokens = DEFAULT_MAX_SESSION_INPUT_TOKENS,
): SessionContextWaterline {
  const maxTokens = Math.max(1, Math.round(maxSessionInputTokens));
  // Some CLIs report session totals. Keep the existing guard without claiming
  // these are live context measurements or adding overlapping inputs together.
  const input = binding.latestInputTokens;
  const reportedInputTokens = input && Number.isFinite(input) && input > 0 ? Math.round(input) : undefined;
  const estimatedPromptTokens = estimateTokensFromChars(binding.accumulatedPromptChars ?? 0);
  const currentTokens = Math.max(reportedInputTokens ?? 0, estimatedPromptTokens);
  const ratio = Number((currentTokens / maxTokens).toFixed(3));
  return {
    currentTokens,
    maxTokens,
    ratio,
    source: reportedInputTokens !== undefined && reportedInputTokens >= estimatedPromptTokens
      ? 'reported_input' : 'estimated',
    reportedInputTokens,
    estimatedPromptTokens,
    status: ratio >= SESSION_WATERLINE_WARNING_RATIO ? 'warning' : 'healthy',
    ...(binding.sessionTurnCount !== undefined ? { sessionTurnCount: binding.sessionTurnCount } : {}),
  };
}

export function evaluateSessionWaterline(params: {
  binding?: StepSessionBinding;
  maxSessionInputTokens?: number;
  sessionIdleTtlMs?: number;
  nowMs?: number;
}): SessionWaterlineEvaluation | undefined {
  const { binding } = params;
  if (!binding) return undefined;

  const maxTokens = Math.max(1, Math.round(params.maxSessionInputTokens ?? DEFAULT_MAX_SESSION_INPUT_TOKENS));
  const idleTtlMs = Math.max(1_000, Math.round(params.sessionIdleTtlMs ?? DEFAULT_SESSION_IDLE_TTL_MS));
  const nowMs = params.nowMs ?? Date.now();
  const base = buildSessionWaterlineSnapshot(binding, maxTokens);

  let idleMs: number | undefined;
  if (binding.lastActivityAt) {
    const parsed = Date.parse(binding.lastActivityAt);
    if (Number.isFinite(parsed)) {
      idleMs = Math.max(0, nowMs - parsed);
    }
  }

  if (base.currentTokens >= maxTokens) {
    const label = base.source === 'reported_input' ? '上报输入（可能累计）' : '提示词字符估算值';
    return {
      shouldRotate: true,
      idleMs,
      waterline: {
        ...base,
        status: 'rotated',
        rotatedReason: 'token_waterline',
        rotatedMessage: `同步骤会话${label}已达 ${base.currentTokens.toLocaleString()} / ${maxTokens.toLocaleString()} Token（达到保护阈值），已自动切换为全新干净会话并携带最新交接文件指针`,
      },
    };
  }

  if (idleMs !== undefined && idleMs >= idleTtlMs) {
    const idleMins = Math.max(1, Math.round(idleMs / 60_000));
    const ttlMins = Math.max(1, Math.round(idleTtlMs / 60_000));
    return {
      shouldRotate: true,
      idleMs,
      waterline: {
        ...base,
        status: 'rotated',
        rotatedReason: 'idle_ttl',
        rotatedMessage: `同步骤会话已闲置约 ${idleMins} 分钟（超过 ${ttlMins} 分钟缓存有效期），已自动切换为全新干净会话并携带最新交接文件指针`,
      },
    };
  }

  return {
    shouldRotate: false,
    idleMs,
    waterline: base,
  };
}

interface PromptDeliverySnapshot {
  rulesHash: string;
  systemPromptHash: string;
  rolePromptHash: string;
  decisionsHash: string;
  humanConstraintCount: number;
  rejectedCount: number;
  decisionCount: number;
  verificationCount: number;
  deliveredHumanConstraints: string[];
  deliveredRejected: string[];
  deliveredDecisions: string[];
  deliveredVerifications: string[];
  handoffFilePath?: string;
}

interface AssembledPromptResult {
  prompt: string;
  lastDeliveredSeq?: number;
  contextBreakdown: TurnContextBreakdown;
  deliverySnapshot: PromptDeliverySnapshot;
  overflow?: {
    filePath: string;
    actualChars: number;
    maxChars: number;
  };
  handoffReadError?: {
    filePath: string;
    reason: string;
  };
}

interface PromptBuilderContext {
  store: Pick<ConfigStore, 'getRole'>;
  hubManager: HubManager;
  gitManager: GitManager;
  apiInlineMaxChars: number;
}

export function buildHandoffPayload(
  step: StepExecution,
  fullOutput: string,
  handoffRelPath: string,
  headerLabel?: string,
): string {
  const parts: string[] = [];
  if (headerLabel) {
    parts.push(`【${headerLabel}】`);
  }
  parts.push(`【交接来源】${step.name} (@${step.agentId} · 第 ${step.round} 轮)`);
  parts.push(`【交接原文文件】.agent-hub/${handoffRelPath}`);
  const trimmed = fullOutput.trim();
  const trimmedStatements = new Set<string>();
  addNormalizedStatements(trimmedStatements, trimmed);
  if (step.intent && !isCoveredByStatements(step.intent, trimmedStatements)) {
    parts.push(`【上一棒意图】${step.intent}`);
  }
  if (step.didWhat && !isCoveredByStatements(step.didWhat, trimmedStatements)) {
    parts.push(`【上一棒简报】${step.didWhat}`);
  }
  if (trimmed) {
    if (trimmed.length <= CLI_HANDOFF_INLINE_LIMIT) {
      parts.push(`【上一棒完整交接原文】\n${trimmed}`);
    } else {
      parts.push(
        [
          `【交接原文较长 (${trimmed.length} 字符)，动手前必须先读取完整文件: .agent-hub/${handoffRelPath}】`,
          `涉及接口约束、整改意见或验收条件时，必须直接读取 .agent-hub/${handoffRelPath} 中的完整原文并逐条引用原句回执；仅定位特定细节时可按需读取相关段落。`,
        ].join('\n'),
      );
    }
  }
  return parts.join('\n');
}

function normalizeForDedup(text: string): string {
  return text
    .replace(/^[-*•]\s+/, '')
    .replace(/^\[(?:行动简报[^\]]*|[^\]]+\/[^\]]+|#\d+[^\]]*)\]\s*/i, '')
    .replace(/^人工介入指令\s*\([^)]+\)\s*[:：]\s*/i, '')
    .replace(/^\[(?:approve|inject|reject)\]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract normalized exact statement lines & structured protocol tag payloads
 * so deduplication matches identical statements without false-positive substring
 * suppression (e.g. "保留 X" must never match inside "不要保留 X").
 */
function addNormalizedStatements(target: Set<string>, text: string): void {
  const tagRe = /\[(?:INTENT|DID|DECISION|REJECTED|VERIFIED|PUBLIC_NOTE)\s*[:：]\s*([^\]]+)\]/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(text)) !== null) {
    const norm = normalizeForDedup(m[1]);
    if (norm.length >= 4) target.add(norm);
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const norm = normalizeForDedup(trimmed);
    if (norm.length >= 4) target.add(norm);
  }
}

function isCoveredByStatements(candidate: string, covered: ReadonlySet<string>): boolean {
  const norm = normalizeForDedup(candidate);
  if (norm.length < 4) return false;
  return covered.has(norm);
}

export function hashText(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

function sameWorkspacePath(a: string, b: string): boolean {
  const norm = (v: string) => v.replaceAll('\\', '/').replace(/\/+$/, '');
  const left = norm(a);
  const right = norm(b);
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function canUseVerifiedResumeDelta(params: {
  run: RunRecord;
  step: StepExecution;
  agent: AgentConfig;
  role: 'primary' | 'partner' | 'diplomat' | 'counterpart';
  activeRoleId?: string;
  systemPromptHash: string;
  rolePromptHash: string;
  resumeSessionId?: string;
  useLightweight: boolean;
}): boolean {
  const {
    run,
    step,
    agent,
    role,
    activeRoleId,
    systemPromptHash,
    rolePromptHash,
    resumeSessionId,
    useLightweight,
  } = params;
  if (useLightweight || role !== 'primary' || !resumeSessionId) return false;
  const binding = step.sessionBinding;
  if (!binding) return false;
  const effectiveDriver =
    run.simulationMode || agent.mode === 'simulate' ? 'simulator' : agent.driver;
  const driverSupportsResume =
    run.simulationMode ||
    agent.driver === 'codex-cli' ||
    agent.driver === 'claude-cli' ||
    agent.driver === 'antigravity-cli';
  if (!driverSupportsResume) return false;
  if (binding.sessionId !== resumeSessionId) return false;
  if (binding.runId !== run.id) return false;
  if (binding.stepId !== step.id) return false;
  if (binding.agentId !== agent.id) return false;
  if (!sameWorkspacePath(binding.workspacePath, run.workspacePath)) return false;
  if (binding.driver !== effectiveDriver) return false;
  if ((binding.roleId ?? undefined) !== (activeRoleId ?? undefined)) return false;
  if ((binding.contextMode ?? 'standard') !== (run.contextMode ?? 'standard')) return false;
  if (binding.lastDeliveredRound < 1) return false;
  if (!binding.lastRulesHash || !binding.lastSystemPromptHash || !binding.lastRolePromptHash) return false;
  if (binding.lastSystemPromptHash !== systemPromptHash) return false;
  if (binding.lastRolePromptHash !== rolePromptHash) return false;
  if (!Array.isArray(binding.deliveredHumanConstraints) || !Array.isArray(binding.deliveredDecisions)) {
    return false;
  }
  return true;
}

export async function assemblePrompt(
  { store, hubManager, gitManager, apiInlineMaxChars }: PromptBuilderContext,
  run: RunRecord,
  step: StepExecution,
  agent: AgentConfig,
  stepInstruction: string,
  turnRole: 'primary' | 'partner' | 'diplomat' | 'counterpart' = 'primary',
  stepDef?: PipelineStepDef,
  resumeSessionId?: string,
): Promise<AssembledPromptResult> {
  type ContextBucket = 'fixed' | 'handoff' | 'runRecord' | 'deltaMessages' | 'taskMeta';
  const counts: Record<ContextBucket, number> = {
    fixed: 0,
    handoff: 0,
    runRecord: 0,
    deltaMessages: 0,
    taskMeta: 0,
  };
  const renderedSections: string[] = [];
  const addSection = (bucket: ContextBucket, text: string) => {
    const cleaned = text.trim();
    if (!cleaned) return;
    const prefix = renderedSections.length > 0 ? '\n\n' : '';
    const chunk = `${prefix}${cleaned}`;
    counts[bucket] += chunk.length;
    renderedSections.push(chunk);
  };

  const failedGateInfo =
    (step.latestGateStatus === 'failed' || step.latestGateStatus === 'timeout') &&
    step.gateOutput?.trim()
      ? {
          excerpt: step.gateOutput.trim(),
          logFilePath: step.gateLogFilePath,
          originalChars: step.gateOutputOriginalChars ?? step.gateOutput.trim().length,
          trimmedChars: step.gateOutput.trim().length,
        }
      : undefined;

  const failedGatePromptBlock = failedGateInfo
    ? [
        `【上一轮门禁${step.latestGateStatus === 'timeout' ? '超时' : '失败'}关键报错摘录（已代码裁剪，勿重复盲跑无关检查）】`,
        failedGateInfo.logFilePath
          ? `完整门禁日志路径: .agent-hub/${failedGateInfo.logFilePath}（需要完整上下文时请直接按需读取该文件）`
          : '',
        failedGateInfo.excerpt,
      ]
        .filter(Boolean)
        .join('\n')
    : undefined;

  const gateLogTrimmedMeta =
    failedGateInfo && failedGateInfo.originalChars > failedGateInfo.trimmedChars
      ? {
          originalChars: failedGateInfo.originalChars,
          trimmedChars: failedGateInfo.trimmedChars,
          ...(failedGateInfo.logFilePath ? { logFilePath: failedGateInfo.logFilePath } : {}),
        }
      : undefined;

  const buildBreakdown = (
    mode: PromptDeliveryMode,
    handoffDelivery: 'none' | 'inline' | 'file_ref',
    dedupedItems: number,
  ): TurnContextBreakdown => {
    const prompt = renderedSections.join('');
    return {
      mode,
      fixedChars: counts.fixed,
      handoffChars: counts.handoff,
      runRecordChars: counts.runRecord,
      deltaMessagesChars: counts.deltaMessages,
      taskMetaChars: counts.taskMeta,
      totalChars: prompt.length,
      ...(dedupedItems > 0 ? { dedupedItems } : {}),
      handoffDelivery,
      ...(gateLogTrimmedMeta ? { gateLogTrimmed: gateLogTrimmedMeta } : {}),
    };
  };

  const activeRoleId =
    turnRole === 'counterpart'
      ? step.partnerRoleId || agent.defaultRoleId
      : step.roleId || agent.defaultRoleId;
  const rolePreset = activeRoleId ? store.getRole(activeRoleId) : undefined;
  const rulesContent = hubManager.getRules(run.workspacePath).trim();
  const systemPromptHash = hashText(agent.systemPrompt ?? '');
  const rolePromptHash = hashText(rolePreset?.prompt ?? '');
  const runRec = hubManager.getRunRecord(run.workspacePath, run.id);
  const runRecMd = hubManager.getRunRecordMarkdown(run.workspacePath, run.id).trim();
  const deliverySnapshot: PromptDeliverySnapshot = {
    rulesHash: hashText(rulesContent),
    systemPromptHash,
    rolePromptHash,
    decisionsHash: hashText(runRecMd),
    humanConstraintCount: runRec?.humanConstraints.length ?? 0,
    rejectedCount: runRec?.rejected.length ?? 0,
    decisionCount: runRec?.decisions.length ?? 0,
    verificationCount: runRec?.verifications.length ?? 0,
    deliveredHumanConstraints: [...(runRec?.humanConstraints ?? [])],
    deliveredRejected: [...(runRec?.rejected ?? [])],
    deliveredDecisions: [...(runRec?.decisions ?? [])],
    deliveredVerifications: [...(runRec?.verifications ?? [])],
    handoffFilePath: step.handoffFilePath,
  };

  // Resolve handoff payload once (and guard API Agent read failure & overflow without silent fallback/truncation)
  let handoffSectionText = '';
  let handoffDelivery: 'none' | 'inline' | 'file_ref' = 'none';
  let inlinedHandoffRaw = '';
  if (agent.driver === 'openai-compat' && step.handoffFilePath) {
    let rawHandoff: string;
    try {
      rawHandoff = hubManager.readHubFile(run.workspacePath, step.handoffFilePath).trim();
    } catch (err) {
      return {
        prompt: '',
        contextBreakdown: buildBreakdown(
          run.contextMode === 'lightweight' ? 'lightweight' : 'full',
          'none',
          0,
        ),
        deliverySnapshot,
        handoffReadError: {
          filePath: step.handoffFilePath,
          reason: err instanceof Error ? err.message : String(err),
        },
      };
    }
    if (rawHandoff.length > apiInlineMaxChars) {
      return {
        prompt: '',
        contextBreakdown: buildBreakdown(
          run.contextMode === 'lightweight' ? 'lightweight' : 'full',
          'none',
          0,
        ),
        deliverySnapshot,
        overflow: {
          filePath: step.handoffFilePath,
          actualChars: rawHandoff.length,
          maxChars: apiInlineMaxChars,
        },
      };
    }
    const headerPrefix = step.handoffHeaderLabel ? `【${step.handoffHeaderLabel}】\n` : '';
    const sourceLine =
      step.handoffSourceStepName && step.handoffSourceAgentId
        ? `【交接来源】${step.handoffSourceStepName} (@${step.handoffSourceAgentId} · 第 ${step.handoffSourceRound ?? 1} 轮)\n`
        : '';
    handoffSectionText = [
      `=== 上一棒完整交接原文（已为 API Agent 完整内联: .agent-hub/${step.handoffFilePath}） ===`,
      `${headerPrefix}${sourceLine}${rawHandoff}`,
    ].join('\n');
    handoffDelivery = 'inline';
    inlinedHandoffRaw = rawHandoff;
  }
  if (!handoffSectionText && (step.handoffNote || step.handoffFilePath)) {
    const note = step.handoffNote?.trim() ?? '';
    if (note) {
      handoffSectionText = `=== 上一棒交接 ===\n${note}`;
      handoffDelivery = note.includes('动手前必须先读取完整文件') ? 'file_ref' : 'inline';
      if (handoffDelivery === 'inline') {
        inlinedHandoffRaw = note;
      }
    } else if (step.handoffFilePath) {
      handoffSectionText = `=== 上一棒交接 ===\n【交接原文文件】.agent-hub/${step.handoffFilePath}\n动手前请读取该完整交接文件。`;
      handoffDelivery = 'file_ref';
    }
  }

  // Check explicit lightweight context mode (steps requiring repo/review/gate/acceptance automatically stay full)
  const stepRequiresHeavyContext = Boolean(
    step.kind === 'review' ||
      step.kind === 'negotiate' ||
      stepDef?.gateCommand ||
      stepDef?.outputArtifact ||
      stepDef?.acceptance?.requireGatePass ||
      stepDef?.acceptance?.requireReviewLgtm ||
      stepDef?.acceptance?.criteria?.length,
  );
  const useLightweight = run.contextMode === 'lightweight' && !stepRequiresHeavyContext;

  if (useLightweight) {
    const explicitRole = step.roleId ? store.getRole(step.roleId) : undefined;
    addSection(
      'fixed',
      [
        `当前执行成员: ${agent.name} (${agent.id})${explicitRole ? ` · 角色: ${explicitRole.name}` : ''}`,
        '输出要求: 直接完成用户指令，结尾附带 [DONE]（如需人工介入请附带 [NEED_HUMAN: 问题]），不要输出原始思维链。',
      ].join('\n'),
    );

    const taskLines = [`用户指令: ${run.prompt}`];
    const trimmedInst = stepInstruction.trim();
    if (trimmedInst && trimmedInst !== run.prompt.trim()) {
      taskLines.push(`本步指令 (${step.name}): ${trimmedInst}`);
    }
    addSection('taskMeta', taskLines.join('\n'));

    if (runRec && runRec.humanConstraints.length > 0) {
      addSection(
        'runRecord',
        `必须遵守的人类限制:\n${runRec.humanConstraints.map((c) => `- ${c}`).join('\n')}`,
      );
    }

    if (handoffSectionText) {
      addSection('handoff', handoffSectionText);
    }

    if (step.humanFeedback?.trim()) {
      addSection('deltaMessages', `补充人工指令:\n${step.humanFeedback.trim()}`);
    }

    const prompt = renderedSections.join('');
    return {
      prompt,
      lastDeliveredSeq: undefined,
      contextBreakdown: buildBreakdown('lightweight', handoffDelivery, 0),
      deliverySnapshot,
    };
  }

  // Phase 2: Verified same-step session resume delta mode
  const useResumeDelta = canUseVerifiedResumeDelta({
    run,
    step,
    agent,
    role: turnRole,
    activeRoleId,
    systemPromptHash,
    rolePromptHash,
    resumeSessionId,
    useLightweight,
  });

  if (useResumeDelta && step.sessionBinding && resumeSessionId) {
    const binding = step.sessionBinding;
    let dedupedItems = 0;
    const coveredStatements = new Set<string>();

    const unreadMsgs = hubManager.getUnreadPublicDelta(run.workspacePath, agent.id);
    const diffStat = await gitManager.getDiffStatSummary(run.workspacePath);

    addSection(
      'fixed',
      [
        `=== 同步骤会话续接增量 (${resumeSessionId.slice(0, 12)}…) ===`,
        `当前执行成员: ${agent.name} (${agent.id}) · 续接步骤「${step.name}」第 ${step.round} 轮。`,
        '本会话已包含前置角色说明、项目基础规范与历史背景，本轮仅发送新增交接、变更约束与未读增量。',
        '回复请逐条引用关键新要求并附带 [INTENT: ...]、[DID: ...] 与协议终态标记（[DONE]/[LGTM]/[CHANGES_REQUESTED]/[NEED_HUMAN: ...]），严禁输出原始思维链。',
      ].join('\n'),
    );

    // Only send handoff if it is new/updated since last delivered to this session
    const isNewHandoffFile =
      Boolean(step.handoffFilePath) && step.handoffFilePath !== binding.lastDeliveredHandoffFilePath;
    let deltaHandoffDelivery: 'none' | 'inline' | 'file_ref' = 'none';
    if (isNewHandoffFile && handoffSectionText) {
      addSection('handoff', handoffSectionText);
      deltaHandoffDelivery = handoffDelivery;
      if (inlinedHandoffRaw) {
        addNormalizedStatements(coveredStatements, inlinedHandoffRaw);
      }
    } else if (!step.handoffFilePath && handoffSectionText) {
      addSection('handoff', handoffSectionText);
      deltaHandoffDelivery = handoffDelivery;
      if (inlinedHandoffRaw) {
        addNormalizedStatements(coveredStatements, inlinedHandoffRaw);
      }
    } else if (step.handoffFilePath) {
      dedupedItems += 1;
    }

    // Only send changed rules.md & newly added constraints/rejected/decisions (set-based diff so capped 12-item ring buffer never misses new entries!)
    const changedRecordLines: string[] = [];
    if (deliverySnapshot.rulesHash !== binding.lastRulesHash && rulesContent) {
      changedRecordLines.push(`【项目规范 rules.md 已更新，请按最新规则执行】\n${rulesContent}`);
    }
    if (runRec) {
      const prevConstraints = new Set(binding.deliveredHumanConstraints ?? []);
      const prevRejected = new Set(binding.deliveredRejected ?? []);
      const prevDecisions = new Set(binding.deliveredDecisions ?? []);
      const prevVerifications = new Set(binding.deliveredVerifications ?? []);
      const humanFeedbackNorm = step.humanFeedback ? normalizeForDedup(step.humanFeedback) : '';

      const newConstraints = runRec.humanConstraints.filter((item) => {
        if (prevConstraints.has(item)) return false;
        if (humanFeedbackNorm && normalizeForDedup(item) === humanFeedbackNorm) {
          dedupedItems += 1;
          return false;
        }
        return true;
      });
      if (newConstraints.length > 0) {
        changedRecordLines.push('【新增人类限制】');
        for (const item of newConstraints) {
          changedRecordLines.push(`- ${item}`);
          addNormalizedStatements(coveredStatements, item);
        }
      }
      const newRejected = runRec.rejected.filter((item) => !prevRejected.has(item));
      if (newRejected.length > 0) {
        changedRecordLines.push('【新增已排除方案（严禁改回）】');
        for (const item of newRejected) {
          changedRecordLines.push(`- ${item}`);
          addNormalizedStatements(coveredStatements, item);
        }
      }
      const newDecisions = runRec.decisions.filter((item) => {
        if (prevDecisions.has(item)) return false;
        if (isCoveredByStatements(item, coveredStatements)) {
          dedupedItems += 1;
          return false;
        }
        return true;
      });
      if (newDecisions.length > 0) {
        changedRecordLines.push('【新增已确认决定】');
        for (const item of newDecisions) {
          changedRecordLines.push(`- ${item}`);
          addNormalizedStatements(coveredStatements, item);
        }
      }
      const newVerifications = runRec.verifications.filter((item) => {
        if (prevVerifications.has(item)) return false;
        if (isCoveredByStatements(item, coveredStatements)) {
          dedupedItems += 1;
          return false;
        }
        return true;
      });
      if (newVerifications.length > 0) {
        changedRecordLines.push('【新增验证记录】');
        for (const item of newVerifications) {
          changedRecordLines.push(`- ${item}`);
          addNormalizedStatements(coveredStatements, item);
        }
      }
    }
    if (changedRecordLines.length > 0) {
      addSection(
        'runRecord',
        [
          `=== 变更约束与新增运行记录 (.agent-hub/runs/${run.id}/decisions.md) ===`,
          ...changedRecordLines,
        ].join('\n'),
      );
    }

    const acceptanceHintLines: string[] = [];
    if (stepDef?.gateCommand) {
      acceptanceHintLines.push(`本步门禁命令: ${stepDef.gateCommand}`);
    }
    if (stepDef?.acceptance?.criteria?.length) {
      acceptanceHintLines.push(`本步验收条件: ${stepDef.acceptance.criteria.join('；')}`);
    }
    addSection(
      'taskMeta',
      [
        '=== 本轮整改目标与步骤指令 ===',
        `任务目标: ${run.prompt}`,
        `当前步骤: ${step.name} (round=${step.round})`,
        `步骤指令: ${stepInstruction}`,
        ...acceptanceHintLines,
        `最近 Git 状态:\n${diffStat}`,
      ]
        .filter(Boolean)
        .join('\n'),
    );

    const deltaLines: string[] = [];
    const feedbackStatements = new Set(coveredStatements);
    if (step.humanFeedback) {
      addNormalizedStatements(feedbackStatements, step.humanFeedback);
    }
    for (const m of unreadMsgs) {
      if (m.runId === run.id && m.kind !== 'broadcast' && isCoveredByStatements(m.content, feedbackStatements)) {
        dedupedItems += 1;
        continue;
      }
      deltaLines.push(`- [#${m.seq} ${m.authorName}/${m.kind}] ${m.content}`);
    }
    if (failedGatePromptBlock) {
      deltaLines.push(failedGatePromptBlock);
    }
    if (step.humanFeedback?.trim()) {
      deltaLines.push(`【本轮人工追加指令】\n${step.humanFeedback.trim()}`);
    }
    if (deltaLines.length > 0) {
      addSection('deltaMessages', ['=== 新增未读消息与人工补充 ===', ...deltaLines].join('\n'));
    }

    const prompt = renderedSections.join('');
    return {
      prompt,
      lastDeliveredSeq: unreadMsgs.at(-1)?.seq,
      contextBreakdown: buildBreakdown('resume_delta', deltaHandoffDelivery, dedupedItems),
      deliverySnapshot,
    };
  }

  // Standard ('full') context assembly with exact statement-level same-turn deduplication
  let dedupedItems = 0;
  const coveredStatements = new Set<string>();
  if (inlinedHandoffRaw) {
    addNormalizedStatements(coveredStatements, inlinedHandoffRaw);
  }

  const indexContent = hubManager.getIndexContent(run.workspacePath).trim();
  const unreadMsgs = hubManager.getUnreadPublicDelta(run.workspacePath, agent.id);
  const diffStat = await gitManager.getDiffStatSummary(run.workspacePath);

  // 1. Static / fixed instructions first (friendly to upstream prompt caching)
  addSection(
    'fixed',
    [
      '=== 1. Agent 基础说明与当前所戴角色帽子 ===',
      `当前执行成员: ${agent.name} (${agent.id})`,
      agent.systemPrompt,
      rolePreset
        ? [
            '',
            `当前所戴角色帽子: ${rolePreset.name} (${rolePreset.id})`,
            `角色简介: ${rolePreset.summary}`,
            rolePreset.prompt,
          ].join('\n')
        : '',
      '',
      '=== 2. 公共区代码规范与协作公约 (.agent-hub/public/rules.md) ===',
      rulesContent,
      '',
      '=== 3. .agent-hub/INDEX.md 轻索引 (<=30行) ===',
      indexContent,
      '',
      '=== 4. 透明行动简报、原句引用与结构化协议要求 (严禁输出原始思维链) ===',
      '1. 【逐条引用原句回执】若上一棒交接原文包含明确限制、接口要求或审查意见，请在回复中直接引用关键原句，并写清你做了什么改动、跑了什么验证；如有歧义请针对原句用 [NEED_HUMAN: 问题] 提问，严禁擅自改写原要求。',
      '2. 【公开行动简报】请在公开回复中包含：[INTENT: 一句话说明打算干什么]、[DID: 简述实际改动与取舍]，重要决策/排坑建议附带 [DECISION: ...]、[REJECTED: ...]、[VERIFIED: ...]。',
      '3. 输出末尾附带结构化协议标记：[DONE] / [LGTM] / [CHANGES_REQUESTED] / [HANDOFF @agentId: reason] / [NEED_HUMAN: question]。',
    ]
      .filter(Boolean)
      .join('\n'),
  );

  // 2. Deduplicated Run Record (decisions, rejected, verifications, humanConstraints)
  if (runRec) {
    const recordLines: string[] = [];
    const humanFeedbackNorm = step.humanFeedback ? normalizeForDedup(step.humanFeedback) : '';

    const uniqueConstraints = runRec.humanConstraints.filter((item) => {
      if (humanFeedbackNorm && normalizeForDedup(item) === humanFeedbackNorm) {
        dedupedItems += 1;
        return false;
      }
      return true;
    });
    if (uniqueConstraints.length > 0) {
      recordLines.push('【人类追加限制】');
      for (const item of uniqueConstraints) {
        recordLines.push(`- ${item}`);
        addNormalizedStatements(coveredStatements, item);
      }
    }

    if (runRec.rejected.length > 0) {
      recordLines.push('【已排除/失败的方案（严禁改回）】');
      for (const item of runRec.rejected) {
        recordLines.push(`- ${item}`);
        addNormalizedStatements(coveredStatements, item);
      }
    }

    const uniqueDecisions = runRec.decisions.filter((item) => {
      if (isCoveredByStatements(item, coveredStatements)) {
        dedupedItems += 1;
        return false;
      }
      return true;
    });
    if (uniqueDecisions.length > 0) {
      recordLines.push('【已确认决定】');
      for (const item of uniqueDecisions) {
        recordLines.push(`- ${item}`);
        addNormalizedStatements(coveredStatements, item);
      }
    }

    const uniqueVerifications = runRec.verifications.filter((item) => {
      if (isCoveredByStatements(item, coveredStatements)) {
        dedupedItems += 1;
        return false;
      }
      return true;
    });
    if (uniqueVerifications.length > 0) {
      recordLines.push('【已验证记录】');
      for (const item of uniqueVerifications) {
        recordLines.push(`- ${item}`);
        addNormalizedStatements(coveredStatements, item);
      }
    }

    if (recordLines.length > 0) {
      addSection(
        'runRecord',
        [
          `=== 本轮运行决策与排坑记录 (.agent-hub/runs/${run.id}/decisions.md) ===`,
          ...recordLines,
        ].join('\n'),
      );
    } else if (
      runRec.decisions.length > 0 ||
      runRec.humanConstraints.length > 0 ||
      runRec.verifications.length > 0
    ) {
      addSection(
        'runRecord',
        `=== 本轮运行决策记录引用 ===\n本轮已有决定已体现在交接正文或补充指令中，完整记录见 .agent-hub/runs/${run.id}/decisions.md。`,
      );
    }
  }

  // 3. Task header & step instruction & acceptance reminder & git status
  const acceptanceHintLines: string[] = [];
  if (stepDef?.gateCommand) {
    acceptanceHintLines.push(`本步门禁命令: ${stepDef.gateCommand}`);
  }
  if (stepDef?.acceptance?.criteria?.length) {
    acceptanceHintLines.push(`本步验收条件: ${stepDef.acceptance.criteria.join('；')}`);
  }
  addSection(
    'taskMeta',
    [
      '=== 当前任务与步骤指令 ===',
      `用户原始需求: ${run.prompt}`,
      `当前步骤: ${step.name} (round=${step.round})`,
      `步骤指令: ${stepInstruction}`,
      ...acceptanceHintLines,
      `最近 Git 状态:\n${diffStat}`,
    ]
      .filter(Boolean)
      .join('\n'),
  );

  // 4. Unified Handoff section (single occurrence, no duplicate path or prevDidWhat)
  if (handoffSectionText) {
    addSection('handoff', handoffSectionText);
  }

  // 5. Deduplicated unread public messages + user-injected feedback
  const deltaLines: string[] = [];
  const feedbackStatements = new Set(coveredStatements);
  if (step.humanFeedback) {
    addNormalizedStatements(feedbackStatements, step.humanFeedback);
  }
  for (const m of unreadMsgs) {
    // Suppress same-run auto-posted briefs/decisions that are already covered in this turn's handoff/runRecord/humanFeedback;
    // always preserve independent broadcasts and distinct messages.
    if (m.runId === run.id && m.kind !== 'broadcast' && isCoveredByStatements(m.content, feedbackStatements)) {
      dedupedItems += 1;
      continue;
    }
    deltaLines.push(`- [#${m.seq} ${m.authorName}/${m.kind}] ${m.content}`);
  }
  if (failedGatePromptBlock) {
    deltaLines.push(failedGatePromptBlock);
  }
  if (step.humanFeedback?.trim()) {
    deltaLines.push(`【本轮人工追加指令】\n${step.humanFeedback.trim()}`);
  }
  if (deltaLines.length > 0) {
    addSection('deltaMessages', ['=== 新增未读消息与人工补充 ===', ...deltaLines].join('\n'));
  }

  const prompt = renderedSections.join('');
  return {
    prompt,
    lastDeliveredSeq: unreadMsgs.at(-1)?.seq,
    contextBreakdown: buildBreakdown('full', handoffDelivery, dedupedItems),
    deliverySnapshot,
  };
}
