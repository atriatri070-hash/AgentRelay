import React, { useId, useState } from 'react';
import { Copy, ExternalLink } from 'lucide-react';
import { isModelId, type AntigravityStandbyResult, type StandbyWorkerInfo } from '@agent-relay/shared';
import { ApiError, apiClient } from '../api/client';

interface Props {
  workspacePath?: string;
  workers: StandbyWorkerInfo[];
  modelChoices: string[];
  disabled: boolean;
  onEnable: () => Promise<void>;
}

function sameWorkspace(left: string, right: string): boolean {
  const normalize = (value: string) => value.replaceAll('\\', '/').replace(/\/+$/, '');
  const first = normalize(left);
  const second = normalize(right);
  return /^[a-z]:\//i.test(second) ? first.toLowerCase() === second.toLowerCase() : first === second;
}

export function AntigravityStandbyControls({ workspacePath, workers, modelChoices, disabled, onEnable }: Props) {
  const id = useId();
  const [model, setModel] = useState('');
  const [preparing, setPreparing] = useState(false);
  const [result, setResult] = useState<AntigravityStandbyResult>();
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const modelTag = model.trim() || undefined;
  const validModel = !modelTag || isModelId(modelTag);
  const workerWorkspace = result?.workspacePath ?? workspacePath;
  const matchingWorker = workerWorkspace && workers.find((worker) =>
    worker.agentId === 'antigravity' && worker.modelTag === modelTag &&
    sameWorkspace(worker.workspacePath, workerWorkspace),
  );

  const prepare = async (confirmWorkspace = false) => {
    if (!workspacePath || !validModel) return;
    setPreparing(true);
    setResult(undefined);
    setError('');
    setCopied(false);
    try {
      await onEnable();
      setResult(await apiClient.prepareAntigravityStandby(workspacePath, modelTag, confirmWorkspace));
    } catch (err) {
      setError(err instanceof ApiError && err.status === 404
        ? '当前后台没有桌面待命启动接口，请重启 AgentRelay 后重试。'
        : err instanceof Error ? err.message : '无法启动 Antigravity 桌面待命。');
    } finally {
      setPreparing(false);
    }
  };

  const copy = async (prompt: string) => {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      setError('');
    } catch {
      setError('无法访问剪贴板，请从下方文本框复制。');
    }
  };

  return (
    <div className="space-y-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
          待命模型标签
          <input
            list={id} value={model} disabled={preparing} placeholder="可选，匹配任务选的模型 ID"
            onChange={(event) => {
              setModel(event.target.value);
              setResult(undefined);
              setError('');
              setCopied(false);
            }}
            className="rounded border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-xs text-[var(--text-primary)]"
          />
          <datalist id={id}>{Array.from(new Set(modelChoices)).map((choice) => <option key={choice} value={choice} />)}</datalist>
        </label>
        <button
          type="button" onClick={() => void prepare()} disabled={disabled || preparing || !workspacePath || !validModel}
          className="inline-flex items-center gap-1.5 rounded bg-[var(--accent-primary)] px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-50"
        >
          <ExternalLink className="h-3.5 w-3.5" />
          {preparing ? '正在准备 Antigravity…' : '启用并打开待命'}
        </button>
      </div>
      {!validModel && <p className="text-xs text-[var(--status-danger)]">请输入有效的模型 ID。</p>}
      {error && <p role="alert" className="text-xs text-[var(--status-danger)]">{error}</p>}
      <p role="status" className="text-xs text-[var(--text-secondary)]">
        {matchingWorker ? matchingWorker.status === 'waiting' ? '已待命' : '待命端在线，正在接棒'
          : result?.status === 'online' ? '正在等待待命端状态同步。'
          : result?.message ?? '在 Antigravity 确认模型后发送，连接成功会显示在侧栏。'}
      </p>
      {!matchingWorker && result?.status === 'manual' && result.canConfirmWorkspace && (
        <button
          type="button" onClick={() => void prepare(true)}
          className="rounded border border-[var(--border-default)] px-2 py-1 text-xs text-[var(--text-primary)]"
        >
          已确认工作区 {workspacePath}，重试填写
        </button>
      )}
      {!matchingWorker && result && result.status !== 'online' && (
        <details className="space-y-2 text-xs text-[var(--text-secondary)]" open={result.status === 'manual'}>
          <summary className="cursor-pointer">待命指令</summary>
          <button
            type="button" onClick={() => void copy(result.prompt)}
            className="inline-flex items-center gap-1.5 rounded border border-[var(--border-default)] px-2 py-1"
          >
            <Copy className="h-3 w-3" />{copied ? '已复制' : '复制待命指令'}
          </button>
          <textarea
            aria-label="待命指令" readOnly rows={3} value={result.prompt}
            className="block w-full rounded border border-[var(--border-default)] bg-[var(--bg-input)] p-2 text-[var(--text-primary)]"
          />
        </details>
      )}
    </div>
  );
}
