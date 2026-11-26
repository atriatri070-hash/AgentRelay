import React, { useEffect } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Info,
  X,
  XCircle,
} from 'lucide-react';
import type { RelayNotification } from '@agent-relay/shared';
import { formatTime } from '../utils/agentStyle';

interface ToastContainerProps {
  toasts: RelayNotification[];
  onDismiss: (id: string) => void;
  onJumpToRun?: (runId: string) => void;
}

const LEVEL_STYLES: Record<
  RelayNotification['level'],
  { color: string; softBg: string; icon: React.ReactNode }
> = {
  info: {
    color: 'var(--status-info)',
    softBg: 'var(--status-info-soft)',
    icon: <Info className="h-4 w-4" />,
  },
  success: {
    color: 'var(--status-success)',
    softBg: 'var(--status-success-soft)',
    icon: <CheckCircle2 className="h-4 w-4" />,
  },
  warning: {
    color: 'var(--status-warning)',
    softBg: 'var(--status-warning-soft)',
    icon: <AlertTriangle className="h-4 w-4" />,
  },
  error: {
    color: 'var(--status-danger)',
    softBg: 'var(--status-danger-soft)',
    icon: <XCircle className="h-4 w-4" />,
  },
};

export const ToastContainer: React.FC<ToastContainerProps> = ({
  toasts,
  onDismiss,
  onJumpToRun,
}) => {
  useEffect(() => {
    const timers = toasts.map((t) => {
      const duration = t.level === 'warning' || t.level === 'error' ? 10000 : 5500;
      return window.setTimeout(() => onDismiss(t.id), duration);
    });
    return () => {
      timers.forEach((id) => window.clearTimeout(id));
    };
  }, [toasts, onDismiss]);

  if (toasts.length === 0) return null;

  return (
    <div className="pointer-events-none fixed top-4 right-4 z-50 flex w-84 max-w-[calc(100vw-2rem)] flex-col gap-2">
      {toasts.map((toast) => {
        const style = LEVEL_STYLES[toast.level] ?? LEVEL_STYLES.info;
        return (
          <div
            key={toast.id}
            className="pointer-events-auto rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-elevated)] p-3.5 shadow-[var(--shadow-toast)] backdrop-blur-md"
            style={{ borderLeftWidth: '3px', borderLeftColor: style.color }}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <span style={{ color: style.color }}>{style.icon}</span>
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  {toast.title}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onDismiss(toast.id)}
                className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
              {toast.message}
            </p>

            <div className="mt-2 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
              <span className="font-mono">{formatTime(toast.timestamp)}</span>
              {toast.runId && onJumpToRun && (
                <button
                  type="button"
                  onClick={() => {
                    onJumpToRun(toast.runId!);
                    onDismiss(toast.id);
                  }}
                  className="inline-flex items-center gap-1 font-medium text-[var(--accent-primary)] hover:underline"
                >
                  查看任务
                  <ExternalLink className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};
