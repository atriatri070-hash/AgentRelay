import path from 'node:path';
import type { HandoffClaim, HandoffTask, StandbyWorkerInfo } from '@agent-relay/shared';
import { HandoffConflict, type HubManager } from '../hub/hubManager.js';

type PollingWorker = Pick<StandbyWorkerInfo, 'workerId' | 'agentId' | 'modelTag' | 'workspacePath'>;

function sameWorkspace(left: string, right: string): boolean {
  return path.relative(left, right) === '';
}

export class StandbyBroker {
  private readonly workers = new Map<string, StandbyWorkerInfo>();
  private readonly listeners = new Set<() => void>();
  private readonly shutdown = new AbortController();
  public onWorkersChanged?: (workers: StandbyWorkerInfo[]) => void;

  constructor(private readonly hub: HubManager) {}

  public close(): void {
    this.shutdown.abort();
  }

  public listWorkers(): StandbyWorkerInfo[] {
    for (const [id, worker] of this.workers) {
      if (!worker.currentTaskId) continue;
      try {
        const task = this.hub.getHandoff(worker.workspacePath, worker.currentTaskId);
        if (task?.status === 'claimed' && task.claimedBy === id) continue;
      } catch {
        // The workspace may have been moved since the worker registered.
      }
      this.workers.delete(id);
    }
    return [...this.workers.values()].map((worker) => ({ ...worker }));
  }

  public notify(workspacePath: string, task?: HandoffTask): void {
    this.releaseWorker(workspacePath, task);
    for (const check of this.listeners) check();
  }

  private releaseWorker(workspacePath: string, task?: HandoffTask): void {
    if (task && task.status !== 'claimed') {
      for (const [id, worker] of this.workers) {
        if (worker.currentTaskId === task.id && sameWorkspace(worker.workspacePath, workspacePath)) {
          this.workers.delete(id);
          this.onWorkersChanged?.(this.listWorkers());
        }
      }
    }
  }

  public async wait(worker: PollingWorker, timeoutMs: number, signal: AbortSignal): Promise<HandoffClaim | undefined> {
    if (signal.aborted) return undefined;
    this.listWorkers();
    if (this.workers.has(worker.workerId)) throw new HandoffConflict('此待命端已有连接或已领取任务');
    if (this.workers.size >= 64) throw new HandoffConflict('待命连接数已达上限');
    const entry: StandbyWorkerInfo = { ...worker, status: 'waiting' };
    this.workers.set(worker.workerId, entry);
    this.onWorkersChanged?.(this.listWorkers());
    const timeout = AbortSignal.timeout(timeoutMs);
    const stop = AbortSignal.any([signal, timeout, this.shutdown.signal]);
    try {
      return await this.watch(() => {
        if (stop.aborted) return undefined;
        const pending = this.hub.peekHandoffs(worker.workspacePath, worker.agentId)
          .filter((task) => task.status === 'pending');
        const matching = pending.find((task) => task.requestedModel && task.requestedModel === worker.modelTag) ??
          pending.find((task) => !task.requestedModel || (
            task.modelFallbackPolicy === 'fallback_same_agent' && !this.hasExactWorker(worker, task.requestedModel)
          ));
        if (!matching) return null;

        const claim = this.hub.claimHandoff(worker.workspacePath, matching.id, worker.agentId, worker.workerId, worker.modelTag);
        entry.status = 'busy';
        entry.currentTaskId = claim.task.id;
        this.onWorkersChanged?.(this.listWorkers());
        return claim;
      }, stop);
    } finally {
      if (entry.status === 'waiting' && this.workers.get(worker.workerId) === entry) {
        this.workers.delete(worker.workerId);
        this.onWorkersChanged?.(this.listWorkers());
      }
    }
  }

  private hasExactWorker(worker: PollingWorker, model: string): boolean {
    return [...this.workers.values()].some((entry) =>
      entry.status === 'waiting' && entry.agentId === worker.agentId && entry.modelTag === model &&
      sameWorkspace(entry.workspacePath, worker.workspacePath),
    );
  }

  public waitForResult(
    task: HandoffTask,
    onChange: (task: HandoffTask) => void,
    signal?: AbortSignal,
  ): Promise<HandoffTask> {
    let lastStatus = task.status;
    const stop = signal ? AbortSignal.any([signal, this.shutdown.signal]) : this.shutdown.signal;
    return this.watch(() => {
      this.shutdown.signal.throwIfAborted();
      let latest = this.hub.getHandoff(task.workspacePath, task.id);
      if (!latest) throw new HandoffConflict('交棒任务记录已丢失');
      if (signal?.aborted && latest.status === 'pending') {
        this.hub.cancelPendingHandoff(task.workspacePath, task.id);
        latest = this.hub.getHandoff(task.workspacePath, task.id) ?? latest;
      }
      if (lastStatus !== latest.status) {
        lastStatus = latest.status;
        onChange(latest);
      }
      if (latest.status === 'acked' || latest.status === 'failed') {
        this.releaseWorker(task.workspacePath, latest);
        return latest;
      }
      return null;
    }, stop);
  }

  private watch<T>(read: () => T | null, signal?: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const close = () => {
        settled = true;
        clearInterval(timer);
        this.listeners.delete(check);
        signal?.removeEventListener('abort', check);
      };
      const check = () => {
        if (settled) return;
        try {
          const value = read();
          if (value !== null) {
            close();
            resolve(value);
          }
        } catch (err) {
          close();
          reject(err);
        }
      };
      const timer = setInterval(check, 1_000);
      this.listeners.add(check);
      signal?.addEventListener('abort', check);
      check();
    });
  }
}
