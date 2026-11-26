import { realpathSync } from 'node:fs';
import type { AgentId } from '@agent-relay/shared';

export class GuardrailError extends Error {
  public readonly code: 'COOLDOWN_ABORTED' | 'MAX_HOPS_EXCEEDED' | 'MAX_TURNS_EXCEEDED' | 'ABORTED';

  constructor(
    code: GuardrailError['code'],
    message: string,
  ) {
    super(message);
    this.name = 'GuardrailError';
    this.code = code;
  }
}

export async function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  if (signal?.aborted) {
    throw new GuardrailError('ABORTED', '任务已取消或中止');
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new GuardrailError('ABORTED', '任务在等待冷却期间被中止'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Serial execution lock per workspace path: guarantees only one writer mutates
 * a workspace at any moment.
 */
export class WorkspaceLockManager {
  private readonly chains = new Map<string, Promise<void>>();

  public async withLock<T>(
    workspacePath: string,
    fn: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) {
      throw new GuardrailError('ABORTED', '任务已中止，未获取工作区锁');
    }

    const resolved = realpathSync.native(workspacePath);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    const prev = this.chains.get(key) ?? Promise.resolve();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const nextChain = prev.then(() => gate, () => gate);
    this.chains.set(key, nextChain);

    let onAbort: (() => void) | undefined;
    try {
      const cancelled = new Promise<never>((_, reject) => {
        onAbort = () => reject(new GuardrailError('ABORTED', '任务在排队等待工作区锁期间被中止'));
        signal?.addEventListener('abort', onAbort, { once: true });
      });
      await Promise.race([prev, cancelled]);
      if (signal?.aborted) {
        throw new GuardrailError('ABORTED', '任务在排队等待工作区锁期间被中止');
      }
      return await fn();
    } finally {
      if (onAbort) signal?.removeEventListener('abort', onAbort);
      release();
      void nextChain.then(() => {
        if (this.chains.get(key) === nextChain) this.chains.delete(key);
      });
    }
  }
}

/**
 * Per-agent cooldown tracker to prevent rapid consecutive CLI/API hits.
 */
export class CooldownManager {
  private readonly lastInvokedAt = new Map<string, number>();

  public async waitIfNeeded(
    agentId: AgentId,
    cooldownMs: number,
    signal?: AbortSignal,
    onWait?: (waitMs: number) => void,
  ): Promise<number> {
    if (cooldownMs <= 0) return 0;
    const last = this.lastInvokedAt.get(agentId);
    if (!last) return 0;

    const elapsed = Date.now() - last;
    const remaining = cooldownMs - elapsed;
    if (remaining > 0) {
      onWait?.(remaining);
      await sleepWithSignal(remaining, signal);
      return remaining;
    }
    return 0;
  }

  public markInvoked(agentId: AgentId): void {
    this.lastInvokedAt.set(agentId, Date.now());
  }
}

export class CircuitBreaker {
  public readonly maxHops: number;
  public readonly maxTurns: number;
  private hopsUsed = 0;
  private turnsUsed = 0;

  constructor(options?: { maxHops?: number; maxTurns?: number }) {
    this.maxHops = options?.maxHops ?? 12;
    this.maxTurns = options?.maxTurns ?? 20;
  }

  public recordHop(): number {
    this.hopsUsed += 1;
    if (this.hopsUsed > this.maxHops) {
      throw new GuardrailError(
        'MAX_HOPS_EXCEEDED',
        `触发跳数熔断：已执行 ${this.hopsUsed} 次交棒，超过上限 maxHops=${this.maxHops}`,
      );
    }
    return this.hopsUsed;
  }

  public recordTurn(): number {
    this.turnsUsed += 1;
    if (this.turnsUsed > this.maxTurns) {
      throw new GuardrailError(
        'MAX_TURNS_EXCEEDED',
        `触发轮次熔断：已执行 ${this.turnsUsed} 轮对话，超过上限 maxTurns=${this.maxTurns}`,
      );
    }
    return this.turnsUsed;
  }

  public getHopsUsed(): number {
    return this.hopsUsed;
  }

  public getTurnsUsed(): number {
    return this.turnsUsed;
  }
}
