import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  GitBranch,
  Loader2,
  RefreshCw,
  Stethoscope,
  XCircle,
  Zap,
} from 'lucide-react';
import type {
  AgentConfig,
  AgentExecutionVerifyResponse,
  AgentModelDiscoveryResponse,
  AgentReadinessDetail,
  DoctorAgentCheck,
  DoctorCheckStatus,
  DoctorReport,
} from '@agent-relay/shared';
import { apiClient, type DoctorTestResult } from '../api/client';
import { formatDateTime, getAgentVisual } from '../utils/agentStyle';

interface DoctorPanelProps {
  report: DoctorReport | null;
  agents: AgentConfig[];
  onRefreshDoctor: () => Promise<DoctorReport>;
}

const STATUS_META: Record<
  DoctorCheckStatus,
  { label: string; color: string; softBg: string }
> = {
  ready: {
    label: '已就绪',
    color: 'var(--status-success)',
    softBg: 'var(--status-success-soft)',
  },
  desktop_only: {
    label: '仅桌面版',
    color: 'var(--status-warning)',
    softBg: 'var(--status-warning-soft)',
  },
  missing: {
    label: '未检测到',
    color: 'var(--status-danger)',
    softBg: 'var(--status-danger-soft)',
  },
  error: {
    label: '检测异常',
    color: 'var(--status-danger)',
    softBg: 'var(--status-danger-soft)',
  },
};

export const DoctorPanel: React.FC<DoctorPanelProps> = ({
  report,
  agents,
  onRefreshDoctor,
}) => {
  const [refreshing, setRefreshing] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, DoctorTestResult>>({});
  const [discoveryResults, setDiscoveryResults] = useState<Record<string, AgentModelDiscoveryResponse>>({});
  const [verifyResults, setVerifyResults] = useState<Record<string, AgentExecutionVerifyResponse>>({});

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshDoctor();
    } finally {
      setRefreshing(false);
    }
  };

  const handleCopy = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 1600);
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    try {
      const [res, disc] = await Promise.all([
        apiClient.testDoctorAgent(id),
        apiClient.discoverAgentModels(id).catch(() => null),
      ]);
      setTestResults((prev) => ({ ...prev, [id]: res }));
      if (disc) {
        setDiscoveryResults((prev) => ({ ...prev, [id]: disc }));
      }
      await onRefreshDoctor().catch(() => undefined);
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [id]: {
          ok: false,
          message: err instanceof Error ? err.message : '连通性测试失败',
        },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleVerifyExecution = async (id: string) => {
    setVerifyingId(id);
    try {
      const res = await apiClient.verifyDoctorAgentExecution(id);
      setVerifyResults((prev) => ({ ...prev, [id]: res }));
      await onRefreshDoctor().catch(() => undefined);
    } catch (err) {
      setVerifyResults((prev) => ({
        ...prev,
        [id]: {
          agentId: id,
          ok: false,
          status: 'failed',
          latencyMs: 0,
          message: err instanceof Error ? err.message : '账户执行验证失败',
          error: err instanceof Error ? err.message : '账户执行验证失败',
          readiness: {
            cliInstall: { status: 'error', message: '验证请求异常' },
            modelDiscovery: { status: 'not_checked', models: [], message: '未检查' },
            accountExecution: { status: 'failed', message: err instanceof Error ? err.message : '验证失败' },
          },
        },
      }));
    } finally {
      setVerifyingId(null);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3">
        <div className="flex items-center gap-2.5">
          <Stethoscope className="h-4 w-4 text-[var(--accent-primary)]" />
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              环境自检 (Doctor)
            </h2>
            <p className="text-[11px] text-[var(--text-muted)]">
              自动探测 Node / Git 与各 AI CLI 安装状态、桌面端路径及单点连通性
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={refreshing}
          onClick={() => void handleRefresh()}
          className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          {refreshing ? '扫描中...' : '重新检测'}
        </button>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
        {/* Node & Git 基础设施状态 */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3.5">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                <Cpu className="h-4 w-4 text-[var(--status-success)]" />
                Node.js 运行时
              </span>
              <span className="rounded bg-[var(--status-success-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-success)]">
                正常
              </span>
            </div>
            <div className="mt-2 font-mono text-sm font-semibold text-[var(--text-primary)]">
              {report?.nodeVersion || '检测中...'}
            </div>
          </div>

          <div className="rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3.5">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                <GitBranch className="h-4 w-4 text-[var(--status-info)]" />
                Git 版本控制
              </span>
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                  report?.gitAvailable
                    ? 'bg-[var(--status-success-soft)] text-[var(--status-success)]'
                    : 'bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
                }`}
              >
                {report?.gitAvailable ? '可用' : '不可用'}
              </span>
            </div>
            <div className="mt-2 font-mono text-sm font-semibold text-[var(--text-primary)]">
              {report?.gitVersion || (report ? '未安装 Git' : '检测中...')}
            </div>
          </div>

          <div className="rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3.5">
            <div className="text-xs text-[var(--text-secondary)]">最近自检时间</div>
            <div className="mt-2 font-mono text-sm font-semibold text-[var(--text-primary)]">
              {report ? formatDateTime(report.timestamp) : '--'}
            </div>
          </div>
        </div>

        {/* Agent 环境检测卡片 */}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {(report?.checks ?? []).map((check) => (
            <DoctorCheckCard
              key={check.agentId}
              check={check}
              agents={agents}
              copied={copiedId === check.agentId}
              testing={testingId === check.agentId}
              verifying={verifyingId === check.agentId}
              testResult={testResults[check.agentId]}
              discoveryResult={discoveryResults[check.agentId]}
              verifyResult={verifyResults[check.agentId]}
              onCopy={() => void handleCopy(check.agentId, check.installHint)}
              onTest={() => void handleTest(check.agentId)}
              onVerifyExecution={() => void handleVerifyExecution(check.agentId)}
            />
          ))}
        </div>
      </div>
    </div>
  );
};

function readinessPillClass(tone: 'success' | 'warning' | 'danger' | 'neutral'): string {
  if (tone === 'success') return 'bg-[var(--status-success-soft)] text-[var(--status-success)]';
  if (tone === 'warning') return 'bg-[var(--status-warning-soft)] text-[var(--status-warning)]';
  if (tone === 'danger') return 'bg-[var(--status-danger-soft)] text-[var(--status-danger)]';
  return 'bg-[var(--bg-active)] text-[var(--text-secondary)]';
}

const DoctorCheckCard: React.FC<{
  check: DoctorAgentCheck;
  agents: AgentConfig[];
  copied: boolean;
  testing: boolean;
  verifying: boolean;
  testResult?: DoctorTestResult;
  discoveryResult?: AgentModelDiscoveryResponse;
  verifyResult?: AgentExecutionVerifyResponse;
  onCopy: () => void;
  onTest: () => void;
  onVerifyExecution: () => void;
}> = ({
  check,
  agents,
  copied,
  testing,
  verifying,
  testResult,
  discoveryResult,
  verifyResult,
  onCopy,
  onTest,
  onVerifyExecution,
}) => {
  const visual = getAgentVisual(check.agentId, agents);
  const meta = STATUS_META[check.status];
  const readiness: AgentReadinessDetail | undefined =
    verifyResult?.readiness ?? discoveryResult?.readiness ?? check.readiness;

  const cliBadge = readiness
    ? readiness.cliInstall.status === 'installed'
      ? { label: `CLI 已安装${readiness.cliInstall.version ? ` (${readiness.cliInstall.version})` : ''}`, tone: 'success' as const }
      : readiness.cliInstall.status === 'not_applicable'
        ? { label: '无需 CLI（API/待命）', tone: 'neutral' as const }
        : readiness.cliInstall.status === 'desktop_only'
          ? { label: '仅桌面端', tone: 'warning' as const }
          : { label: 'CLI 未就绪', tone: 'danger' as const }
    : null;

  const modelBadge = readiness
    ? readiness.modelDiscovery.status === 'discovered'
      ? { label: `模型已发现 (${readiness.modelDiscovery.models.length})`, tone: 'success' as const }
      : readiness.modelDiscovery.status === 'configured_only'
        ? { label: `仅手动配置 (${readiness.modelDiscovery.models.length})`, tone: 'warning' as const }
        : readiness.modelDiscovery.status === 'failed'
          ? { label: '模型发现失败', tone: 'danger' as const }
          : { label: '模型未探测', tone: 'neutral' as const }
    : null;

  const execBadge = readiness
    ? readiness.accountExecution.status === 'verified'
      ? { label: '账户已验证可执行', tone: 'success' as const }
      : readiness.accountExecution.status === 'failed'
        ? { label: '账户执行验证失败', tone: 'danger' as const }
        : { label: '账户执行未验证', tone: 'warning' as const }
    : null;

  return (
    <div className="flex flex-col justify-between rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
      <div>
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span
              className="flex h-7 w-7 items-center justify-center rounded-md text-xs font-bold text-white"
              style={{ backgroundColor: visual.color }}
            >
              {visual.short}
            </span>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-[var(--text-primary)]">
                  {check.name}
                </span>
                <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                  {check.driver}
                </span>
              </div>
              <div className="font-mono text-[11px] text-[var(--text-muted)]">
                cmd: {check.command}
                {check.version ? ` · ${check.version}` : ''}
              </div>
            </div>
          </div>

          <span
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium"
            style={{ backgroundColor: meta.softBg, color: meta.color }}
          >
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: meta.color }}
            />
            {meta.label}
          </span>
        </div>

        <p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">
          {check.message}
        </p>

        {readiness && (
          <div className="mt-2.5 space-y-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 p-2.5 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              {cliBadge && (
                <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${readinessPillClass(cliBadge.tone)}`}>
                  {cliBadge.label}
                </span>
              )}
              {modelBadge && (
                <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${readinessPillClass(modelBadge.tone)}`}>
                  {modelBadge.label}
                </span>
              )}
              {execBadge && (
                <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${readinessPillClass(execBadge.tone)}`}>
                  {execBadge.label}
                </span>
              )}
            </div>
            <div className="text-[10px] text-[var(--text-secondary)]">
              模型探测：{readiness.modelDiscovery.message}
              {readiness.modelDiscovery.source ? `（来源：${readiness.modelDiscovery.source}）` : ''}
            </div>
            {readiness.modelDiscovery.error && (
              <div className="text-[10px] text-[var(--status-danger)]">
                发现错误：{readiness.modelDiscovery.error}
              </div>
            )}
            <div className="text-[10px] text-[var(--text-muted)]">
              账户能力：{readiness.accountExecution.message}
            </div>
          </div>
        )}

        {check.resolvedPath && (
          <div className="mt-2 truncate rounded bg-[var(--bg-code)] px-2.5 py-1 font-mono text-[11px] text-[var(--text-secondary)]">
            CLI 路径：{check.resolvedPath}
          </div>
        )}

        {check.desktopAppDetected && (
          <div className="mt-2 flex items-center gap-1.5 truncate rounded bg-[var(--status-warning-soft)] px-2.5 py-1 font-mono text-[11px] text-[var(--status-warning)]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">桌面端已安装：{check.desktopAppDetected}</span>
          </div>
        )}

        {/* 安装命令一键复制 */}
        {check.installHint && (
          <div className="mt-3 flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5">
            <code className="truncate font-mono text-[11px] text-[var(--text-secondary)]">
              {check.installHint}
            </code>
            <button
              type="button"
              onClick={onCopy}
              className="inline-flex shrink-0 items-center gap-1 rounded bg-[var(--bg-elevated)] px-2 py-1 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              {copied ? (
                <>
                  <Check className="h-3 w-3 text-[var(--status-success)]" />
                  已复制
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  复制命令
                </>
              )}
            </button>
          </div>
        )}

        {testResult && (
          <div
            className={`mt-3 flex items-start gap-2 rounded-[var(--radius-sm)] px-2.5 py-2 text-xs ${
              testResult.ok
                ? 'bg-[var(--status-success-soft)] text-[var(--status-success)]'
                : 'bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
            }`}
          >
            {testResult.ok ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : (
              <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <div className="min-w-0 flex-1">
              <div className="font-medium">
                {testResult.ok ? '连通性测试通过' : '连通性测试未通过'}
                {typeof testResult.latencyMs === 'number' && ` (${testResult.latencyMs} ms)`}
              </div>
              <div className="mt-0.5 break-all text-[11px] opacity-90">
                {testResult.message}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
        <span className="text-[10px] text-[var(--text-muted)]">
          版本与模型检查不消耗额度；真实执行验证会发一次极短测试并可能消耗少量额度
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={testing || verifying}
            onClick={onTest}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
          >
            {testing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-primary)]" />
            ) : (
              <Zap className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
            )}
            {testing ? '检测中...' : '检测安装与模型'}
          </button>
          <button
            type="button"
            disabled={verifying || testing}
            onClick={onVerifyExecution}
            title="发送一次极短真实模型调用以验证当前账户可执行，可能消耗少量账户额度"
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--accent-primary)]/50 bg-[var(--accent-primary-soft)] px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] transition hover:brightness-110 disabled:opacity-50"
          >
            {verifying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5" />
            )}
            {verifying ? '验证中...' : '验证真实执行（耗少量额度）'}
          </button>
        </div>
      </div>
    </div>
  );
};
