import React, { useEffect, useState } from 'react';
import { CheckCircle2, FolderOpen, Info, X } from 'lucide-react';
import type { WorkspaceInfo } from '@agent-relay/shared';

interface WorkspaceModalProps {
  open: boolean;
  workspace: WorkspaceInfo | null;
  onClose: () => void;
  onSwitch: (path: string) => Promise<WorkspaceInfo>;
}

export const WorkspaceModal: React.FC<WorkspaceModalProps> = ({
  open,
  workspace,
  onClose,
  onSwitch,
}) => {
  const [pathInput, setPathInput] = useState(workspace?.currentPath || '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open && workspace?.currentPath) {
      setPathInput(workspace.currentPath);
      setError(null);
    }
  }, [open, workspace?.currentPath]);

  if (!open) return null;

  const handleSubmit = async (targetPath: string) => {
    const trimmed = targetPath.trim();
    if (!trimmed) {
      setError('请输入有效的工作区目录路径');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSwitch(trimmed);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换工作区失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="w-full max-w-lg rounded-[var(--radius-lg)] border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-panel)]">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="flex items-center gap-2">
            <FolderOpen className="h-4 w-4 text-[var(--accent-primary)]" />
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              切换或初始化目标工作区
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <div className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-[var(--status-info)]/40 bg-[var(--status-info-soft)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--text-primary)]">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-info)]" />
            <span>
              只需填入你电脑上任意已有项目的文件夹路径（例如 <code className="rounded bg-[var(--bg-canvas)]/70 px-1 py-0.5 font-mono text-[11px]">E:\my-project</code>），无需把项目文件搬进 <code className="rounded bg-[var(--bg-canvas)]/70 px-1 py-0.5 font-mono text-[11px]">E:\AgentRelay</code>；系统只会在目标项目内创建隐藏的 <code className="rounded bg-[var(--bg-canvas)]/70 px-1 py-0.5 font-mono text-[11px]">.agent-hub/</code> 目录并自动加入 <code className="rounded bg-[var(--bg-canvas)]/70 px-1 py-0.5 font-mono text-[11px]">.gitignore</code>。
            </span>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
              项目目录绝对路径（自动初始化 <code className="text-[var(--text-primary)]">.agent-hub/</code> 与 <code className="text-[var(--text-primary)]">.gitignore</code>）
            </label>
            <input
              type="text"
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              placeholder="例如：E:\MyProject 或 D:\workspace\app"
              className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
            />
          </div>

          {workspace?.recentPaths && workspace.recentPaths.length > 0 && (
            <div>
              <div className="mb-1.5 text-xs font-medium text-[var(--text-muted)]">
                最近使用的工作区
              </div>
              <div className="max-h-40 space-y-1.5 overflow-y-auto">
                {workspace.recentPaths.map((recent) => {
                  const isCurrent = recent === workspace.currentPath;
                  return (
                    <button
                      key={recent}
                      type="button"
                      onClick={() => {
                        setPathInput(recent);
                        void handleSubmit(recent);
                      }}
                      className="flex w-full items-center justify-between rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-left font-mono text-xs text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                    >
                      <span className="truncate">{recent}</span>
                      {isCurrent && (
                        <span className="ml-2 flex shrink-0 items-center gap-1 text-[10px] text-[var(--status-success)]">
                          <CheckCircle2 className="h-3 w-3" />
                          当前
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--status-danger)]/40 bg-[var(--status-danger-soft)] px-3 py-2 text-xs text-[var(--status-danger)]">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-[var(--radius-sm)] border border-[var(--border-default)] px-3.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleSubmit(pathInput)}
            className="rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-4 py-1.5 text-xs font-medium text-white transition hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
          >
            {submitting ? '初始化中...' : '切换并初始化'}
          </button>
        </div>
      </div>
    </div>
  );
};
