import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  Maximize2,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  WrapText,
} from 'lucide-react';
import type { GitDiffResponse, HubFileNode } from '@agent-relay/shared';
import { apiClient } from '../api/client';
import { formatDateTime } from '../utils/agentStyle';

const WIDTH_STORAGE_KEY = 'agent-relay:inspector-width';
const WRAP_STORAGE_KEY = 'agent-relay:diff-wrap';
const DEFAULT_WIDTH = 400;
const MIN_WIDTH = 320;
const SIDEBAR_WIDTH = 256;
const MIN_MAIN_WIDTH = 320;
const WIDE_RATIO = 0.58;

function getMaxWidth(): number {
  if (typeof window === 'undefined') return 960;
  const available = window.innerWidth - SIDEBAR_WIDTH - MIN_MAIN_WIDTH;
  return Math.max(MIN_WIDTH, Math.min(Math.floor(window.innerWidth * 0.72), available));
}

function clampWidth(w: number): number {
  return Math.max(MIN_WIDTH, Math.min(Math.round(w), getMaxWidth()));
}

function loadSavedWidth(): number {
  if (typeof window === 'undefined') return DEFAULT_WIDTH;
  try {
    const raw = window.localStorage.getItem(WIDTH_STORAGE_KEY);
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed >= MIN_WIDTH) {
        return clampWidth(parsed);
      }
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_WIDTH;
}

function loadSavedWrap(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(WRAP_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

interface RightInspectorProps {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  files: HubFileNode[];
  gitDiff: GitDiffResponse | null;
  onRefreshHub: () => Promise<void>;
  onRefreshGitDiff: () => Promise<void>;
  onCreateSnapshot: () => Promise<void>;
}

export const RightInspector: React.FC<RightInspectorProps> = ({
  open,
  onOpen,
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
  const [width, setWidth] = useState<number>(loadSavedWidth);
  const [isDragging, setIsDragging] = useState(false);
  const [isWide, setIsWide] = useState<boolean>(
    () => typeof window !== 'undefined' && loadSavedWidth() >= Math.floor(window.innerWidth * 0.55),
  );
  const [wrapDiff, setWrapDiff] = useState<boolean>(loadSavedWrap);
  const previousWidthRef = useRef<number>(
    typeof window !== 'undefined' && width >= Math.floor(window.innerWidth * 0.55)
      ? DEFAULT_WIDTH
      : width,
  );
  const diffContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onResize = () => {
      setWidth((prev) => clampWidth(prev));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!isDragging) {
      try {
        window.localStorage.setItem(WIDTH_STORAGE_KEY, String(width));
      } catch {
        // ignore storage errors
      }
    }
  }, [width, isDragging]);

  useEffect(() => {
    try {
      window.localStorage.setItem(WRAP_STORAGE_KEY, wrapDiff ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }, [wrapDiff]);

  const handleToggleWide = () => {
    if (isWide) {
      const restored = clampWidth(previousWidthRef.current || DEFAULT_WIDTH);
      setWidth(restored);
      setIsWide(false);
    } else {
      previousWidthRef.current = width;
      const targetWide = clampWidth(Math.floor(window.innerWidth * WIDE_RATIO));
      setWidth(targetWide);
      setIsWide(true);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    const nextWidth = clampWidth(window.innerWidth - e.clientX);
    setWidth(nextWidth);
    const wideThreshold = Math.floor(window.innerWidth * 0.55);
    setIsWide(nextWidth >= wideThreshold);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setIsDragging(false);
  };

  const handleResetWidth = () => {
    setWidth(DEFAULT_WIDTH);
    setIsWide(false);
  };

  const handleScrollToDiffFile = (filePath: string) => {
    const container = diffContainerRef.current;
    if (!container) return;
    const normalized = filePath.replace(/\\/g, '/');
    const target = container.querySelector<HTMLElement>(
      `[data-diff-file="${CSS.escape(normalized)}"]`,
    );
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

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

  if (!open) {
    const changedCount = gitDiff?.files.length ?? 0;
    return (
      <aside className="flex h-full w-10 shrink-0 flex-col items-center gap-2 border-l border-[var(--border-subtle)] bg-[var(--bg-sidebar)] py-3 select-none">
        <button
          type="button"
          onClick={onOpen}
          title="展开右侧检查器"
          aria-label="展开右侧检查器"
          className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <PanelRightOpen className="h-4 w-4" />
        </button>

        <div className="my-0.5 h-px w-5 bg-[var(--border-subtle)]" />

        <button
          type="button"
          onClick={() => {
            setTab('hub');
            onOpen();
          }}
          title="查看 .agent-hub 文件树"
          aria-label="查看 .agent-hub 文件树"
          className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <FolderOpen className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={() => {
            setTab('diff');
            onOpen();
          }}
          title={changedCount > 0 ? `查看 Git 变更 (${changedCount} 个文件)` : '查看 Git 变更'}
          aria-label="查看 Git 变更"
          className="relative flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <GitCompare className="h-3.5 w-3.5" />
          {changedCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[var(--accent-primary)] px-0.5 font-mono text-[9px] font-semibold text-white">
              {changedCount > 9 ? '9+' : changedCount}
            </span>
          )}
        </button>
      </aside>
    );
  }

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
    <aside
      style={{ width: `${width}px` }}
      className={`relative flex h-full shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-sidebar)] ${
        isDragging ? 'select-none' : 'transition-[width] duration-150 ease-out'
      }`}
    >
      {/* 左侧拖拽调宽手柄（支持鼠标与触控拖拽，双击恢复默认宽度） */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="拖拽调节检查器宽度"
        title="拖拽调节宽度（双击恢复默认）"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleResetWidth}
        className="group absolute inset-y-0 -left-1.5 z-20 flex w-3 cursor-col-resize touch-none items-center justify-center"
      >
        <div
          className={`h-full w-0.5 transition-colors ${
            isDragging
              ? 'bg-[var(--accent-primary)]'
              : 'bg-transparent group-hover:bg-[var(--accent-primary)]/70'
          }`}
        />
      </div>

      {/* Tab 栏与宽屏/收起按钮 */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-1 rounded-[var(--radius-sm)] bg-[var(--bg-input)] p-0.5">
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

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={handleToggleWide}
            title={isWide ? '恢复常规宽度' : '加宽面板（方便查看 Diff）'}
            aria-label={isWide ? '恢复常规宽度' : '加宽面板'}
            className={`rounded p-1 transition ${
              isWide
                ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            {isWide ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            title="收起检查器"
            aria-label="收起检查器"
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <PanelRightClose className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Tab 1: .agent-hub 文件树与只读预览 */}
      {tab === 'hub' ? (
        <div className="flex flex-1 flex-col overflow-hidden">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2 text-[11px] text-[var(--text-muted)]">
            <span>工作区文件</span>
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
                  onClick={() => setWrapDiff((v) => !v)}
                  title={wrapDiff ? '关闭自动换行（横向滚动）' : '开启自动换行（免左右滑动）'}
                  className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] transition ${
                    wrapDiff
                      ? 'border-[var(--accent-primary)]/50 bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                      : 'border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <WrapText className="h-3 w-3" />
                  换行
                </button>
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
                <button
                  key={f.path}
                  type="button"
                  onClick={() => handleScrollToDiffFile(f.path)}
                  className="flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-[11px] transition hover:bg-[var(--bg-hover)]"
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
                </button>
              ))}
            </div>
          )}

          {/* 红绿高亮 Diff 代码块 */}
          <div
            ref={diffContainerRef}
            className="flex-1 overflow-auto bg-[var(--bg-code)] p-2.5 font-mono text-[11px] leading-5"
          >
            {!gitDiff?.isGitRepo ? (
              <div className="py-10 text-center text-xs text-[var(--text-muted)]">
                当前工作区未初始化 Git 仓库
              </div>
            ) : !gitDiff.rawDiff?.trim() ? (
              <div className="py-10 text-center text-xs text-[var(--text-muted)]">
                工作区干净，暂无未提交变更
              </div>
            ) : (
              <div className={wrapDiff ? 'w-full' : 'w-max min-w-full'}>
                {gitDiff.rawDiff.split(/\r?\n/).map((line, idx) => {
                  let cls = 'text-[var(--text-secondary)]';
                  let bg = '';
                  let diffFileAttr: string | undefined;
                  if (line.startsWith('+') && !line.startsWith('+++')) {
                    cls = 'text-[var(--diff-add-text)]';
                    bg = 'bg-[var(--diff-add-bg)]';
                  } else if (line.startsWith('-') && !line.startsWith('---')) {
                    cls = 'text-[var(--diff-del-text)]';
                    bg = 'bg-[var(--diff-del-bg)]';
                  } else if (line.startsWith('@@')) {
                    cls = 'text-[var(--diff-hunk-text)]';
                    bg = 'bg-[var(--diff-hunk-bg)]';
                  } else if (line.startsWith('diff --git ')) {
                    cls = 'mt-2 font-semibold text-[var(--text-primary)]';
                    const match = line.match(/^diff --git a\/.+ b\/(.+)$/);
                    if (match) {
                      diffFileAttr = match[1].replace(/^"|"$/g, '');
                    }
                  } else if (line.startsWith('index ')) {
                    cls = 'font-semibold text-[var(--text-primary)]';
                  }
                  return (
                    <div
                      key={idx}
                      data-diff-file={diffFileAttr}
                      className={`${
                        wrapDiff ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'
                      } px-1.5 ${cls} ${bg}`}
                    >
                      {line || ' '}
                    </div>
                  );
                })}
              </div>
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
