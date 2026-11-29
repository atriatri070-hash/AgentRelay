import React, { useEffect, useState } from 'react';
import { CheckCircle2, FolderOpen, X } from 'lucide-react';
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-overlay)] p-4 backdrop-blur-xs">
      <div className="w-full max-w-lg rounded-[var(--radius-lg)] border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-panel)]">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="flex items-center gap-2">
            <FolderOpen className="h-4 w-4 text-[var(--accent-primary)]" />
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              切换工作区
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
              项目目录路径
            </label>
            <input
              type="text"
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              placeholder="粘贴本地项目文件夹的完整路径"
              className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
            />
            <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">
              将在该目录内初始化 <code className="font-mono">.agent-hub/</code> 并自动写入 <code className="font-mono">.gitignore</code>。
            </p>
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
