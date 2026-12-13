import type { TokenUsage, StepSessionBinding, AgentConfig } from '@agent-relay/shared';

// Codex exec emits a session counter. Preserve it separately from billable-turn
// accounting. A turn can include multiple requests; it is not live context size.
export function sessionUsage(raw: TokenUsage | undefined, resumed: boolean, previous?: TokenUsage) {
  if (!raw || raw.source !== 'codex:turn.completed') return { usage: raw, totals: undefined };
  const totals = { ...raw };
  if (!resumed) return { usage: raw, totals };
  // A missing counter cannot be reconstructed from the previous delta.
  if (!previous) return { usage: undefined, totals };
  const inputTokens = raw.inputTokens - previous.inputTokens;
  const outputTokens = raw.outputTokens - previous.outputTokens;
  if (inputTokens < 0 || outputTokens < 0) return { usage: raw, totals };
  const cached = raw.cachedInputTokens !== undefined && previous.cachedInputTokens !== undefined
    ? raw.cachedInputTokens - previous.cachedInputTokens : undefined;
  return { totals, usage: {
    ...raw, inputTokens, outputTokens, totalTokens: inputTokens + outputTokens,
    cachedInputTokens: cached !== undefined && cached >= 0 && cached <= inputTokens ? cached : undefined,
    source: 'codex:session-delta',
  } };
}

export function canResumeAgent(agent: AgentConfig) {
  return agent.mode === 'simulate' || ['codex-cli', 'claude-cli', 'antigravity-cli'].includes(agent.driver);
}

export function advanceUsage(binding: StepSessionBinding, usage: TokenUsage | undefined, totals: TokenUsage | undefined) {
  binding.codexTotals = totals;
  binding.latestInputTokens = usage?.inputTokens;
}
