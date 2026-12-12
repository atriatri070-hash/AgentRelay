import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import type {
  AcceptanceEvidence,
  EvidenceSource,
  EvidenceVerdict,
  PipelineStepDef,
  RunRecord,
  StepExecution,
} from '@agent-relay/shared';
import { killProcessTree } from '../adapters/base.js';
import type { ConfigStore } from '../config/store.js';
import type { GitManager } from '../hub/gitManager.js';
import type { HubManager } from '../hub/hubManager.js';
import { detectModelTestClaims } from './protocol.js';

interface ChangedFilesContext {
  store: Pick<ConfigStore, 'getRunEventPage'>;
  gitManager: Pick<GitManager, 'getDiff'>;
}

const GATE_RAW_CAPTURE_MAX_CHARS = 512_000;
const DEFAULT_GATE_PRUNE_MAX_CHARS = 2_800;
const DEFAULT_GATE_TIMEOUT_MS = 60_000;
const ANSI_ESCAPE_RE = /\x1B\[[0-9;]*[a-zA-Z]/g;
const GATE_ERROR_LINE_RE =
  /\b(error|err!|failed|fail|exception|panic|fatal|assertionerror|typeerror|syntaxerror|referenceerror|rangeerror|enoent|not ok|traceback|unhandled|timed out)\b|ts\d{4}:|✖|✗|✘|❌|^\s*FAIL\b|^\s*ERROR\b|门禁执行超时/i;

export interface PrunedGateLogResult {
  pruned: string;
  wasPruned: boolean;
  originalChars: number;
  prunedChars: number;
  omittedLines: number;
}

export function getGateTimeoutMs(timeoutMs?: number): number {
  return typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs >= 100
    ? Math.round(timeoutMs)
    : DEFAULT_GATE_TIMEOUT_MS;
}

export function requiresStepGate(stepDef: PipelineStepDef | undefined): boolean {
  return stepDef?.acceptance?.requireGatePass === true ||
    Boolean(stepDef?.gateCommand && stepDef.acceptance?.requireGatePass !== false);
}

function getCurrentGateEvidence(step: StepExecution, round: number): AcceptanceEvidence | undefined {
  return step.evidences?.filter((evidence) => evidence.round === round && evidence.source === 'gate_command').at(-1);
}

export function getGateApprovalBlock(step: StepExecution, stepDef: PipelineStepDef | undefined): string | undefined {
  if (!requiresStepGate(stepDef)) return undefined;
  const evidence = getCurrentGateEvidence(step, step.round);
  if (stepDef?.gateCommand && evidence?.verdict === 'passed' && evidence.exitCode === 0) return undefined;
  return '当前轮次的必测门禁未通过。请补充指令后重试、修复后复验或终止任务。';
}

/**
 * Pure programmatic log pruning for long build/test/gate outputs:
 * keeps command head + matched Error/Fail stack spans + tail summary,
 * replacing noisy middle lines with a pointer to the persisted full log file.
 */
export function pruneGateLogOutput(
  rawOutput: string,
  options?: {
    command?: string;
    logFilePath?: string;
    maxChars?: number;
    headLines?: number;
    tailLines?: number;
    maxErrorLines?: number;
  },
): PrunedGateLogResult {
  const cleaned = rawOutput.replace(ANSI_ESCAPE_RE, '').trim();
  const originalChars = cleaned.length;
  const maxChars = options?.maxChars ?? DEFAULT_GATE_PRUNE_MAX_CHARS;
  const headCount = options?.headLines ?? 10;
  const tailCount = options?.tailLines ?? 14;
  const maxErrorLines = options?.maxErrorLines ?? 38;
  const logPointer = options?.logFilePath ? `.agent-hub/${options.logFilePath}` : undefined;

  if (!cleaned) {
    return { pruned: '', wasPruned: false, originalChars: 0, prunedChars: 0, omittedLines: 0 };
  }

  const lines = cleaned.split(/\r?\n/);
  if (originalChars <= maxChars && lines.length <= 45) {
    return {
      pruned: cleaned,
      wasPruned: false,
      originalChars,
      prunedChars: originalChars,
      omittedLines: 0,
    };
  }

  const keep = new Set<number>();
  for (let i = 0; i < Math.min(headCount, lines.length); i += 1) {
    keep.add(i);
  }
  const tailStart = Math.max(0, lines.length - tailCount);
  for (let i = tailStart; i < lines.length; i += 1) {
    keep.add(i);
  }

  let errorLinesAdded = 0;
  for (let i = headCount; i < tailStart && errorLinesAdded < maxErrorLines; i += 1) {
    if (!GATE_ERROR_LINE_RE.test(lines[i])) continue;
    const spanStart = Math.max(headCount, i - 1);
    const spanEnd = Math.min(tailStart - 1, i + 4);
    for (let j = spanStart; j <= spanEnd && errorLinesAdded < maxErrorLines; j += 1) {
      if (!keep.has(j)) {
        keep.add(j);
        errorLinesAdded += 1;
      }
    }
  }

  const sortedIndices = Array.from(keep).sort((a, b) => a - b);
  const outLines: string[] = [];
  if (options?.command) {
    outLines.push(`$ ${options.command}`);
  }

  let omittedLines = 0;
  let prev = -1;
  for (const idx of sortedIndices) {
    const gap = idx - prev - 1;
    if (prev >= 0 && gap > 0) {
      omittedLines += gap;
      outLines.push(
        `... [已省略 ${gap} 行无关输出${logPointer ? `，完整日志见 ${logPointer}` : ''}] ...`,
      );
    }
    const line = lines[idx].length > 260 ? `${lines[idx].slice(0, 257)}...` : lines[idx];
    outLines.push(line);
    prev = idx;
  }

  let pruned = outLines.join('\n');
  if (pruned.length > maxChars) {
    const footer = logPointer ? `\n... [完整门禁日志见 ${logPointer}]` : '\n... [日志已按预算截断]';
    const budget = Math.max(200, maxChars - footer.length);
    const headBudget = Math.floor(budget * 0.58);
    const tailBudget = budget - headBudget - 16;
    pruned = `${pruned.slice(0, headBudget)}\n... [省略中段] ...\n${pruned.slice(-Math.max(80, tailBudget))}${footer}`;
  } else if (logPointer && omittedLines === 0 && originalChars > pruned.length) {
    pruned = `${pruned}\n[完整门禁日志见 ${logPointer}]`;
  }

  return {
    pruned,
    wasPruned: true,
    originalChars,
    prunedChars: pruned.length,
    omittedLines,
  };
}

async function runGateCommand(
  workspacePath: string,
  command: string,
  signal: AbortSignal,
  timeoutMs?: number,
): Promise<{
  status: 'passed' | 'failed' | 'timeout';
  retryable: boolean;
  exitCode: number | null;
  durationMs: number;
  output: string;
  command: string;
}> {
  signal.throwIfAborted();
  const startedMs = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd: workspacePath,
      shell: true,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let timedOut = false;
    let launchFailed = false;
    let termination: Promise<void> | undefined;
    const appendOutput = (chunk: string) => {
      output = output + chunk;
      if (output.length > GATE_RAW_CAPTURE_MAX_CHARS) {
        const keepHead = Math.floor(GATE_RAW_CAPTURE_MAX_CHARS * 0.25);
        const keepTail = GATE_RAW_CAPTURE_MAX_CHARS - keepHead - 40;
        output = `${output.slice(0, keepHead)}\n... [超长原始输出中段已丢弃] ...\n${output.slice(-keepTail)}`;
      }
    };
    const stop = () => {
      termination ??= killProcessTree(child.pid);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, getGateTimeoutMs(timeoutMs));
    signal.addEventListener('abort', stop, { once: true });
    child.stdout.setEncoding('utf8').on('data', appendOutput);
    child.stderr.setEncoding('utf8').on('data', appendOutput);
    child.on('error', (err) => {
      launchFailed = true;
      appendOutput(err.message);
    });
    child.once('close', async (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      await termination;
      if (timedOut) appendOutput('\n门禁执行超时');
      const ok = code === 0 && !timedOut && !signal.aborted;
      const status: 'passed' | 'failed' | 'timeout' = timedOut
        ? 'timeout'
        : ok
          ? 'passed'
          : 'failed';
      resolve({
        status,
        // Shells use these exit codes for commands they cannot find or execute.
        retryable: status === 'failed' && !signal.aborted && !launchFailed &&
          code !== null && code > 0 && ![126, 127, 9009].includes(code),
        exitCode: timedOut ? null : code,
        durationMs: Date.now() - startedMs,
        output: output.trim(),
        command,
      });
    });
  });
}

export function appendStepEvidence(
  step: StepExecution,
  input: {
    round: number;
    criterion: string;
    verdict: EvidenceVerdict;
    source: EvidenceSource;
    summary: string;
    command?: string;
    exitCode?: number | null;
    durationMs?: number;
    required: boolean;
    changedFiles?: string[];
    handoffFilePath?: string;
    logFilePath?: string;
    outputExcerpt?: string;
  },
): AcceptanceEvidence {
  if (!Array.isArray(step.evidences)) {
    step.evidences = [];
  }
  const evidence: AcceptanceEvidence = {
    id: `ev_${crypto.randomUUID().slice(0, 8)}`,
    stepId: step.id,
    stepDefId: step.stepDefId,
    round: input.round,
    criterion: input.criterion,
    verdict: input.verdict,
    source: input.source,
    summary: input.summary,
    ...(input.command !== undefined ? { command: input.command } : {}),
    ...(input.exitCode !== undefined ? { exitCode: input.exitCode } : {}),
    ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
    required: input.required,
    ...(input.changedFiles && input.changedFiles.length > 0 ? { changedFiles: [...input.changedFiles] } : {}),
    ...(input.handoffFilePath ? { handoffFilePath: input.handoffFilePath } : {}),
    ...(input.logFilePath ? { logFilePath: input.logFilePath } : {}),
    ...(input.outputExcerpt ? { outputExcerpt: input.outputExcerpt } : {}),
    createdAt: new Date().toISOString(),
  };
  step.evidences.push(evidence);
  return evidence;
}

export function recordModelSelfReportEvidences(
  step: StepExecution,
  output: string,
  round: number,
  handoffFilePath?: string,
  changedFiles?: string[],
): void {
  const claims = detectModelTestClaims(output);
  for (const claim of claims) {
    appendStepEvidence(step, {
      round,
      criterion: '模型自述验证（不可替代实测门禁）',
      verdict: 'claimed',
      source: 'model_self_report',
      summary: `模型自述：${claim}`,
      required: false,
      changedFiles,
      handoffFilePath,
    });
  }
}

export function recordGateNotRunEvidence(
  step: StepExecution,
  stepDef: PipelineStepDef | undefined,
  reason: string,
  handoffFilePath?: string,
  changedFiles?: string[],
): void {
  step.latestGateStatus = 'not_run';
  step.latestGateExitCode = undefined;
  appendStepEvidence(step, {
    round: step.round,
    criterion: stepDef?.gateCommand ? `门禁命令通过: ${stepDef.gateCommand}` : '测试门禁执行',
    verdict: 'not_run',
    source: 'gate_command',
    summary: reason,
    command: stepDef?.gateCommand,
    exitCode: null,
    required: stepDef?.acceptance?.requireGatePass !== false,
    changedFiles,
    handoffFilePath,
  });
}

export async function runStepGateIfConfigured(
  hubManager: Pick<HubManager, 'updateRunRecord' | 'writeRunGateLog'>,
  run: RunRecord,
  step: StepExecution,
  stepDef: PipelineStepDef | undefined,
  signal: AbortSignal,
  changedFiles: string[],
  persistedHandoffPath: string,
  labelPrefix: string,
): Promise<{ aborted: boolean; retryableFailure?: AcceptanceEvidence }> {
  if (stepDef?.gateCommand) {
    const gateResult = await runGateCommand(
      run.workspacePath,
      stepDef.gateCommand,
      signal,
      stepDef.gateTimeoutMs,
    );
    if (signal.aborted) return { aborted: true };
    const { relPath: logFilePath } = hubManager.writeRunGateLog(run.workspacePath, run.id, {
      stepDefId: step.stepDefId,
      stepName: step.name,
      round: step.round,
      command: gateResult.command,
      status: gateResult.status,
      exitCode: gateResult.exitCode,
      durationMs: gateResult.durationMs,
      rawOutput: gateResult.output,
    });
    const prunedGate = pruneGateLogOutput(gateResult.output, {
      command: gateResult.command,
      logFilePath,
    });
    step.gateOutput = prunedGate.pruned;
    step.gateLogFilePath = logFilePath;
    step.gateOutputOriginalChars = prunedGate.originalChars;
    step.latestGateStatus = gateResult.status;
    step.latestGateExitCode = gateResult.exitCode;
    const gateVerdictLabel =
      gateResult.status === 'passed'
        ? `通过 (exit=${gateResult.exitCode})`
        : gateResult.status === 'timeout'
          ? '超时'
          : `失败 (exit=${gateResult.exitCode ?? 'unknown'})`;
    const evidence = appendStepEvidence(step, {
      round: step.round,
      criterion: `门禁命令通过: ${stepDef.gateCommand}`,
      verdict: gateResult.status,
      source: 'gate_command',
      summary: `${labelPrefix} "${stepDef.gateCommand}" ${gateVerdictLabel}`,
      command: gateResult.command,
      exitCode: gateResult.exitCode,
      durationMs: gateResult.durationMs,
      required: stepDef.acceptance?.requireGatePass !== false,
      changedFiles,
      handoffFilePath: persistedHandoffPath,
      logFilePath,
      outputExcerpt: pruneGateLogOutput(gateResult.output, {
        command: gateResult.command,
        logFilePath,
        maxChars: 1_200,
        headLines: 6,
        tailLines: 10,
        maxErrorLines: 20,
      }).pruned,
    });
    hubManager.updateRunRecord(run.workspacePath, run.id, {
      verifications: [
        `[R${step.round}] ${labelPrefix} "${stepDef.gateCommand}": ${gateVerdictLabel} (日志: .agent-hub/${logFilePath})`,
      ],
    });
    return { aborted: false, retryableFailure: gateResult.retryable && evidence.required ? evidence : undefined };
  }
  if (stepDef?.acceptance?.requireGatePass === true) {
    recordGateNotRunEvidence(
      step,
      stepDef,
      '步骤要求门禁通过，但未配置 gateCommand，测试未运行',
      persistedHandoffPath,
      changedFiles,
    );
  }
  return { aborted: false };
}

export function evaluateCurrentRoundAcceptance(
  step: StepExecution,
  stepDef: PipelineStepDef | undefined,
  round: number,
): { ok: boolean; configured: boolean; reason?: string } {
  const requiresGate = requiresStepGate(stepDef);
  const requiresReview =
    (step.kind === 'review' && stepDef?.acceptance?.requireReviewLgtm !== false) ||
    stepDef?.acceptance?.requireReviewLgtm === true;
  const hasCustomCriteria = Boolean(stepDef?.acceptance?.criteria?.length);

  if (!requiresGate && !requiresReview && !hasCustomCriteria) {
    step.acceptanceStatus = 'not_configured';
    step.acceptanceReason = undefined;
    return { ok: true, configured: false };
  }

  const roundEvidences = (step.evidences ?? []).filter((ev) => ev.round === round);
  const failures: string[] = [];

  if (requiresGate) {
    if (!stepDef?.gateCommand) {
      failures.push('步骤要求门禁通过，但未配置 gateCommand，测试未运行');
    } else {
      const latestGate = getCurrentGateEvidence(step, round);
      if (!latestGate) {
        failures.push(`第 ${round} 轮尚未运行门禁命令 "${stepDef.gateCommand}"`);
      } else if (latestGate.verdict === 'timeout') {
        failures.push(`第 ${round} 轮门禁命令 "${stepDef.gateCommand}" 执行超时，已阻止自动交棒`);
      } else if (latestGate.verdict === 'not_run') {
        failures.push(`第 ${round} 轮门禁命令 "${stepDef.gateCommand}" 未运行`);
      } else if (latestGate.verdict !== 'passed' || latestGate.exitCode !== 0) {
        failures.push(
          `第 ${round} 轮门禁命令 "${stepDef.gateCommand}" 执行失败 (exit=${latestGate.exitCode ?? 'unknown'})，已阻止自动交棒`,
        );
      }
    }
  }

  if (requiresReview) {
    const reviewEvs = roundEvidences.filter((ev) => ev.source === 'review_agent');
    const latestReview = reviewEvs[reviewEvs.length - 1];
    if (!latestReview || latestReview.verdict !== 'passed') {
      failures.push(latestReview?.summary || `第 ${round} 轮审查尚未通过 [LGTM]`);
    }
  }

  if (hasCustomCriteria && failures.length === 0) {
    // Custom free-text acceptance criteria cannot be auto-passed by generic [DONE],
    // generic [LGTM], or an unrelated shell gateCommand; require explicit per-criterion
    // passed evidence or human approval for the current round.
    const hasHumanApproval = roundEvidences.some(
      (ev) => ev.source === 'human_approval' && ev.verdict === 'approved',
    );
    if (!hasHumanApproval) {
      const unverifiedCriteria = stepDef!.acceptance!.criteria!.filter(
        (criterion) =>
          !roundEvidences.some(
            (ev) =>
              ev.criterion === criterion &&
              (ev.verdict === 'passed' || ev.verdict === 'approved') &&
              ev.source !== 'output_protocol' &&
              ev.source !== 'model_self_report',
          ),
      );
      if (unverifiedCriteria.length > 0) {
        failures.push(
          `第 ${round} 轮自定义验收条件（${unverifiedCriteria.join('；')}）缺少逐项验收证据或人工确认，不能仅凭 [DONE]、通用 [LGTM] 或通用门禁自动放行`,
        );
      }
    }
  }

  if (failures.length > 0) {
    step.acceptanceStatus = 'unsatisfied';
    step.acceptanceReason = failures.join('；');
    return { ok: false, configured: true, reason: step.acceptanceReason };
  }

  step.acceptanceStatus = 'satisfied';
  step.acceptanceReason = undefined;
  return { ok: true, configured: true };
}

export async function collectStepChangedFiles(
  { store, gitManager }: ChangedFilesContext,
  runId: string,
  stepId: string,
  workspacePath: string,
): Promise<string[]> {
  const files = new Set<string>();
  const page = store.getRunEventPage(runId, 200);
  for (const ev of page?.events ?? []) {
    if (ev.stepId !== stepId || ev.type !== 'file_changed') continue;
    const metaPath = typeof ev.meta?.filePath === 'string' ? ev.meta.filePath.trim() : '';
    if (metaPath) {
      files.add(metaPath);
    } else {
      const cleaned = ev.content.replace(/^(?:修改文件|变更文件|已更新|更新|写入)\s*[:：]?\s*/, '').trim();
      for (const item of cleaned.split(/,\s*/)) {
        const p = item.trim();
        if (p && p.length <= 200) files.add(p);
      }
    }
  }
  try {
    const diff = await gitManager.getDiff(workspacePath);
    if (diff.isGitRepo) {
      for (const f of diff.files) {
        if (f.path) files.add(f.path);
      }
    }
  } catch {
    // ignore git diff failures on non-git workspaces
  }
  return Array.from(files).slice(0, 30);
}
