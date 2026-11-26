import React, { useMemo, useState } from 'react';
import {
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  File,
  Folder,
  FolderOpen,
  GitBranch,
  GitCompare,
  PanelRightClose,
  RefreshCw,
} from 'lucide-react';
import type { GitDiffResponse, HubFileNode } from '@agent-relay/shared';
import { apiClient } from '../api/client';
import { formatDateTime } from '../utils/agentStyle';

interface RightInspectorProps {
  open: boolean;
  onClose: () => void;
  files: HubFileNode[];
  gitDiff: GitDiffResponse | null;
  onRefreshHub: () => Promise<void>;
  onRefreshGitDiff: () => Promise<void>;
  onCreateSnapshot: () => Promise<void>;
}

export const RightInspector: React.FC<RightInspectorProps> = ({
  open,
  onClose,
  files,
  gitDiff,
  onRefreshHub,
  onRefreshGitDiff,
  onCreateSnapshot,
}) => {
  const [tab, setTab] = useState<'hub' | 'diff'>('hub');
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState<string>('');
  const [loadingFile, setLoadingFile] = useState(false);
  const [copied, setCopied] = useState(false);
  const [snapshotting, setSnapshotting] = useState(false);

  const diffTotals = useMemo(() => {
    if (!gitDiff) return { additions: 0, deletions: 0 };
    return gitDiff.files.reduce(
      (acc, f) => ({
        additions: acc.additions + f.additions,
        deletions: acc.deletions + f.deletions,
      }),
      { additions: 0, deletions: 0 },
    );
  }, [gitDiff]);

  if (!open) return null;

  const handleSelectFile = async (relPath: string) => {
    setSelectedPath(relPath);
    setLoadingFile(true);
    try {
      const res = await apiClient.getHubFile(relPath);
      setFileContent(res.content);
    } catch (err) {
      setFileContent(
        `读取文件失败：${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setLoadingFile(false);
    }
  };

  const handleCopyContent = async () => {
    if (!fileContent) return;
    await navigator.clipboard.writeText(fileContent);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const handleSnapshot = async () => {
    setSnapshotting(true);
    try {
      await onCreateSnapshot();
    } finally {
      setSnapshotting(false);
    }
  };

  return (
    <aside className="flex h-full w-88 shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-sidebar)] xl:w-96">
      {/* Tab 栏与收起按钮 */}
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2.5">
        <div className="flex items-center gap-1 rounded-[var(--radius-sm)] bg-[var(--bg-input)] p-0.5">
          <button
            type="button"
            onClick={() => setTab('hub')}
            className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition ${
              tab === 'hub'
                ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
            }`}
          >
            <FolderOpen className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
            .agent-hub/
          </button>
          <button
            type="button"
            onClick={() => setTab('diff')}
            className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition ${
              tab === 'diff'
                ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
            }`}
          >
            <GitCompare className="h-3.5 w-3.5 text-[var(--status-info)]" />
            Git Diff
            {gitDiff && gitDiff.files.length > 0 && (
              <span className="rounded bg-[var(--status-info-soft)] px-1 font-mono text-[10px] text-[var(--status-info)]">
                {gitDiff.files.length}
              </span>
            )}
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          title="收起检查器"
          className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <PanelRightClose className="h-4 w-4" />
        </button>
      </div>

      {/* Tab 1: .agent-hub 文件树与只读预览 */}
      {tab === 'hub' ? (
        <div className="flex flex-1 flex-col overflow-hidden">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2 text-[11px] text-[var(--text-muted)]">
            <span>共享协议目录树</span>
            <button
              type="button"
              onClick={() => void onRefreshHub()}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <RefreshCw className="h-3 w-3" />
              刷新
            </button>
          </div>

          <div className="max-h-56 shrink-0 overflow-y-auto border-b border-[var(--border-subtle)] p-2">
            {files.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--text-muted)]">
                工作区尚未初始化 .agent-hub/
              </div>
            ) : (
              files.map((node) => (
                <TreeNode
                  key={node.relPath}
                  node={node}
                  depth={0}
                  selectedPath={selectedPath}
                  onSelect={(p) => void handleSelectFile(p)}
                />
              ))
            )}
          </div>

          <div className="flex flex-1 flex-col overflow-hidden bg-[var(--bg-code)]">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5">
              <span className="truncate font-mono text-[11px] text-[var(--text-secondary)]">
                {selectedPath || '点击上方文件查看只读内容'}
              </span>
              {selectedPath && (
                <button
                  type="button"
                  onClick={() => void handleCopyContent()}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  {copied ? (
                    <>
                      <Check className="h-3 w-3 text-[var(--status-success)]" />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      复制
                    </>
                  )}
                </button>
              )}
            </div>
            <pre className="flex-1 overflow-auto whitespace-pre-wrap p-3 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
              {loadingFile
                ? '读取中...'
                : selectedPath
                  ? fileContent || '（空文件）'
                  : '选择左侧/上方任意文件即可在此预览。'}
            </pre>
          </div>
        </div>
      ) : (
        /* Tab 2: Git Diff 视图 */
        <div className="flex flex-1 flex-col overflow-hidden">
          <div className="space-y-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                <GitBranch className="h-3.5 w-3.5 text-[var(--status-info)]" />
                <span className="font-mono font-medium text-[var(--text-primary)]">
                  {gitDiff?.isGitRepo ? gitDiff.branch || 'HEAD' : '非 Git 仓库'}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void onRefreshGitDiff()}
                  className="inline-flex items-center gap-1 rounded border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <RefreshCw className="h-3 w-3" />
                  刷新
                </button>
                <button
                  type="button"
                  disabled={!gitDiff?.isGitRepo || snapshotting}
                  onClick={() => void handleSnapshot()}
                  className="inline-flex items-center gap-1 rounded bg-[var(--accent-primary)] px-2 py-1 text-[11px] font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
                >
                  <Camera className="h-3 w-3" />
                  {snapshotting ? '快照中' : '手动快照'}
                </button>
              </div>
            </div>

            {gitDiff?.isGitRepo && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-2 font-mono">
                  <span className="text-[var(--diff-add-text)]">
                    +{diffTotals.additions}
                  </span>
                  <span className="text-[var(--diff-del-text)]">
                    -{diffTotals.deletions}
                  </span>
                  <span className="text-[var(--text-muted)]">
                    ({gitDiff.files.length} 个文件)
                  </span>
                </div>
                {gitDiff.lastSnapshot && (
                  <span className="text-[10px] text-[var(--text-muted)]">
                    快照：{formatDateTime(gitDiff.lastSnapshot)}
                  </span>
                )}
              </div>
            )}
          </div>

          {gitDiff?.files && gitDiff.files.length > 0 && (
            <div className="max-h-36 shrink-0 space-y-1 overflow-y-auto border-b border-[var(--border-subtle)] p-2">
              {gitDiff.files.map((f) => (
                <div
                  key={f.path}
                  className="flex items-center justify-between gap-2 rounded px-2 py-1 text-[11px] hover:bg-[var(--bg-hover)]"
                >
                  <span className="flex min-w-0 items-center gap-1.5 font-mono text-[var(--text-secondary)]">
                    <span className="rounded bg-[var(--bg-active)] px-1 text-[10px] text-[var(--text-primary)]">
                      {f.status}
                    </span>
                    <span className="truncate" title={f.path}>
                      {f.path}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-[10px]">
                    <span className="text-[var(--diff-add-text)]">+{f.additions}</span>{' '}
                    <span className="text-[var(--diff-del-text)]">-{f.deletions}</span>
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* 红绿高亮 Diff 代码块 */}
          <div className="flex-1 overflow-auto bg-[var(--bg-code)] p-2.5 font-mono text-[11px] leading-5">
            {!gitDiff?.isGitRepo ? (
              <div className="py-10 text-center text-xs text-[var(--text-muted)]">
                当前工作区未初始化 Git 仓库
              </div>
            ) : !gitDiff.rawDiff?.trim() ? (
              <div className="py-10 text-center text-xs text-[var(--text-muted)]">
                工作区干净，暂无未提交变更
              </div>
            ) : (
              gitDiff.rawDiff.split(/\r?\n/).map((line, idx) => {
                let cls = 'text-[var(--text-secondary)]';
                let bg = '';
                if (line.startsWith('+') && !line.startsWith('+++')) {
                  cls = 'text-[var(--diff-add-text)]';
                  bg = 'bg-[var(--diff-add-bg)]';
                } else if (line.startsWith('-') && !line.startsWith('---')) {
                  cls = 'text-[var(--diff-del-text)]';
                  bg = 'bg-[var(--diff-del-bg)]';
                } else if (line.startsWith('@@')) {
                  cls = 'text-[var(--diff-hunk-text)]';
                  bg = 'bg-[var(--diff-hunk-bg)]';
                } else if (line.startsWith('diff --git') || line.startsWith('index ')) {
                  cls = 'font-semibold text-[var(--text-primary)]';
                }
                return (
                  <div key={idx} className={`whitespace-pre px-1.5 ${cls} ${bg}`}>
                    {line || ' '}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </aside>
  );
};

const TreeNode: React.FC<{
  node: HubFileNode;
  depth: number;
  selectedPath: string | null;
  onSelect: (relPath: string) => void;
}> = ({ node, depth, selectedPath, onSelect }) => {
  const [expanded, setExpanded] = useState(depth < 2);

  if (node.isDir) {
    return (
      <div>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{ paddingLeft: `${depth * 12 + 6}px` }}
          className="flex w-full items-center gap-1.5 rounded py-1 pr-2 text-left text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          {expanded ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          )}
          <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
          <span className="truncate font-mono text-[11px]">{node.name}</span>
        </button>
        {expanded &&
          node.children?.map((child) => (
            <TreeNode
              key={child.relPath}
              node={child}
              depth={depth + 1}
              selectedPath={selectedPath}
              onSelect={onSelect}
            />
          ))}
      </div>
    );
  }

  const isSelected = selectedPath === node.relPath;
  return (
    <button
      type="button"
      onClick={() => onSelect(node.relPath)}
      style={{ paddingLeft: `${depth * 12 + 22}px` }}
      className={`flex w-full items-center justify-between rounded py-1 pr-2 text-left text-xs transition ${
        isSelected
          ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
      }`}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <File className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
        <span className="truncate font-mono text-[11px]">{node.name}</span>
      </span>
      {typeof node.size === 'number' && (
        <span className="ml-2 shrink-0 font-mono text-[10px] text-[var(--text-disabled)]">
          {node.size}B
        </span>
      )}
    </button>
  );
};
