import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StepSessionBinding } from '@agent-relay/shared';
import { extractCodexTurnUsage } from '../adapters/codex.js';
import { sessionUsage } from '../engine/sessionUsage.js';
import { evaluateSessionWaterline } from '../engine/promptBuilder.js';

const counter = (input_tokens: number, output_tokens: number, cached_input_tokens: number) =>
  extractCodexTurnUsage({ input_tokens, output_tokens, cached_input_tokens })!;

test('Codex 累计回执按会话差分，缓存和输出独立计数，水位不再使用累计输入', () => {
  const a = sessionUsage(counter(21158,12,0), false);
  const b = sessionUsage(counter(43224,30,20992), true, a.totals);
  const c = sessionUsage(counter(65333,50,42752), true, b.totals);
  assert.deepEqual([a,b,c].map(t => t.usage?.inputTokens), [21158,22066,22109]);
  assert.equal(c.usage?.outputTokens,20);
  assert.equal(c.usage?.cachedInputTokens,21760);
  assert.equal(c.usage?.totalTokens,22129);
  assert.equal(c.totals?.inputTokens,65333);
  const binding = { latestInputTokens:c.usage?.inputTokens, accumulatedPromptChars:5626 } as StepSessionBinding;
  assert.equal(evaluateSessionWaterline({binding,maxSessionInputTokens:50000})?.shouldRotate,false);
  assert.equal(evaluateSessionWaterline({binding,maxSessionInputTokens:20000})?.shouldRotate,true);
});

test('新会话和计数器重置重新起算，缺少基线标未知，其他驱动不被差分', () => {
  const prev = counter(100,8,60);
  const next = counter(150,10,90);
  const reset = counter(45,2,12);
  assert.equal(sessionUsage(next,false,prev).usage,next);
  assert.equal(sessionUsage(reset,true,prev).usage,reset);
  assert.equal(sessionUsage(undefined,true,prev).usage,undefined);
  assert.equal(sessionUsage(next,true).usage,undefined);
  assert.equal(sessionUsage(counter(150,10,12),true,prev).usage?.cachedInputTokens,undefined);
  const other = {...next,source:'claude'};
  assert.equal(sessionUsage(other,true,prev).usage,other);
});
