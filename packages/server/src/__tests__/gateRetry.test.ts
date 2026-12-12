import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { CreateRunRequest, PipelineStepDef } from '@agent-relay/shared';
import { AdapterRegistry } from '../adapters/registry.js';
import { ConfigStore } from '../config/store.js';
import { Orchestrator } from '../engine/orchestrator.js';
import { GitManager } from '../hub/gitManager.js';
import { HubManager } from '../hub/hubManager.js';

function setup(t: TestContext, gateSource: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-relay-gate-retry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(workspace);
  const store = new ConfigStore({ dataDir: path.join(root, 'data'), repoRoot: workspace });
  store.setCurrentWorkspace(workspace);
  const hubManager = new HubManager();
  const registry = new AdapterRegistry(hubManager);
  const orchestrator = new Orchestrator({
    store, hubManager, gitManager: new GitManager(), registry, simCooldownMs: 0,
  });
  fs.writeFileSync(path.join(workspace, 'gate.cjs'), gateSource);
  const implement: PipelineStepDef = {
    id: 'implement', name: '实现', kind: 'handoff', agentId: 'claude', instruction: '实现并补充测试',
  };
  const review: PipelineStepDef = {
    id: 'review', name: '审查并实测', kind: 'review', agentId: 'codex', instruction: '确认实现',
    gateCommand: `"${process.execPath}" gate.cjs`,
    retryOnGateFailure: true, rejectTargetStepId: 'implement',
  };
  const request: CreateRunRequest = {
    mode: 'pipeline', workspacePath: workspace, simulationMode: true, prompt: '完成修复', autoApprove: true,
    customSteps: [implement, review],
  };
  return { workspace, store, registry, orchestrator, implement, review, request };
}

test('必测门禁首轮通过，流水线直接完成', async (t) => {
  const { registry, orchestrator, request } = setup(t, 'process.exit(0);');
  const calls: string[] = [];
  registry.execute = async (ctx) => {
    calls.push(ctx.agent.id);
    return { output: ctx.agent.id === 'codex' ? '[LGTM]' : '[DONE]', exitCode: 0 };
  };
  const started = await orchestrator.startRun(request);
  const done = await orchestrator.waitForRunCompletion(started.id);
  assert.equal(done?.status, 'completed');
  assert.deepEqual(calls, ['claude', 'codex']);
  assert.equal(done?.steps[1].latestGateExitCode, 0);
  assert.ok(done?.steps[1].gateLogFilePath, '静默命令也保存门禁回执');
});

test('必测门禁失败自动把真实证据交给实现步并复验', async (t) => {
  const gateSource = [
    "const fs = require('node:fs');",
    "if (fs.existsSync('fixed.txt')) process.exit(0);",
    "console.error('AssertionError: FIXTURE_REGRESSION'); process.exit(2);",
  ].join('\n');
  const { workspace, registry, orchestrator, request, review } = setup(t, gateSource);
  const calls: string[] = [];
  registry.execute = async (ctx) => {
    calls.push(ctx.agent.id);
    if (ctx.agent.id === 'claude' && calls.length === 3) {
      assert.ok(ctx.prompt.includes(review.gateCommand!));
      assert.match(ctx.prompt, /退出码\s*[:：]\s*2/);
      assert.match(ctx.prompt, /FIXTURE_REGRESSION/);
      assert.match(ctx.prompt, /\.agent-hub\/runs\/[^/]+\/gates\/[^\s]+\.log/);
      fs.writeFileSync(path.join(workspace, 'fixed.txt'), 'fixed');
    }
    return { output: ctx.agent.id === 'codex' ? 'REVIEW_ORIGINAL\n[LGTM]' : '[DONE]', exitCode: 0 };
  };
  const preview = await orchestrator.preflightRun(request);
  assert.equal(preview.canLaunch, true);
  assert.deepEqual(preview.steps[1].gate?.retry, {
    targetStepId: 'implement', targetStepName: '实现', maxRounds: 2, enabled: true,
  });
  const started = await orchestrator.startRun({ ...request, preflightFingerprint: preview.configFingerprint });
  const done = await orchestrator.waitForRunCompletion(started.id);
  assert.equal(done?.status, 'completed');
  assert.deepEqual(calls, ['claude', 'codex', 'claude', 'codex']);
  assert.deepEqual(done?.preflightSnapshot?.stepDecisions[1].gate, preview.steps[1].gate);
  assert.equal(done?.customSteps?.[1].retryOnGateFailure, true);
  const evidence = done?.steps[1].evidences ?? [];
  assert.deepEqual(evidence.filter((item) => item.source === 'gate_command').map((item) =>
    [item.round, item.verdict, item.exitCode]), [[1, 'failed', 2], [2, 'passed', 0]]);
  assert.ok(evidence.every((item) => item.source !== 'human_approval'));
  const failed = evidence.find((item) => item.source === 'gate_command' && item.round === 1)!;
  assert.match(fs.readFileSync(path.join(workspace, '.agent-hub', failed.logFilePath!), 'utf8'), /FIXTURE_REGRESSION/);
  assert.match(fs.readFileSync(path.join(workspace, '.agent-hub', failed.handoffFilePath!), 'utf8'), /REVIEW_ORIGINAL/);
});

test('审查打回和门禁失败共用轮次预算，纯批准不能跳过失败门禁', async (t) => {
  const { workspace, registry, orchestrator, store, request } = setup(t, [
    "const fs = require('node:fs');",
    "if (fs.existsSync('verified.txt')) process.exit(0);",
    "process.exit(2);",
  ].join('\n'));
  const calls: string[] = [];
  registry.execute = async (ctx) => {
    calls.push(ctx.agent.id);
    if (ctx.agent.id === 'claude') return { output: '[DONE]', exitCode: 0 };
    return { output: calls.length === 2 ? '[CHANGES_REQUESTED]' : '[LGTM]', exitCode: 0 };
  };
  const started = await orchestrator.startRun(request);
  const paused = await orchestrator.waitForRunCompletion(started.id);
  assert.equal(paused?.status, 'waiting_human');
  assert.deepEqual(calls, ['claude', 'codex', 'claude', 'codex']);
  assert.match(paused?.humanPrompt ?? '', /自动返工预算已用完/);
  assert.match(paused?.steps[1].approvalBlockedReason ?? '', /必测门禁未通过/);
  await assert.rejects(orchestrator.resumeRun(started.id, { action: 'approve' }), /必测门禁未通过/);
  assert.equal(store.getRun(started.id)?.steps[1].acceptanceStatus, 'unsatisfied');
  fs.writeFileSync(path.join(workspace, 'verified.txt'), 'fixed');
  await orchestrator.resumeRun(started.id, { action: 'inject' });
  const done = await orchestrator.waitForRunCompletion(started.id);
  assert.equal(done?.status, 'completed');
  assert.equal(done?.steps[1].latestGateExitCode, 0);
  assert.equal(done?.steps[1].approvalBlockedReason, undefined);
});

test('门禁超时或命令无法启动时暂停，未自动返工', async (t) => {
  for (const { source, status } of [
    { source: 'setTimeout(() => {}, 10_000);', status: 'timeout' },
    { source: 'process.exit(127);', status: 'failed' },
  ]) {
    const { registry, orchestrator, request, implement, review } = setup(t, source);
    const calls: string[] = [];
    registry.execute = async (ctx) => {
      calls.push(ctx.agent.id);
      return { output: ctx.agent.id === 'codex' ? '[LGTM]' : '[DONE]', exitCode: 0 };
    };
    const started = await orchestrator.startRun({
      ...request, customSteps: [implement, { ...review, gateTimeoutMs: status === 'timeout' ? 500 : 60_000 }],
    });
    const paused = await orchestrator.waitForRunCompletion(started.id);
    assert.equal(paused?.status, 'waiting_human');
    assert.equal(paused?.steps[1].latestGateStatus, status);
    assert.deepEqual(calls, ['claude', 'codex']);
  }
});

test('预检和发车拒绝无效返工计划，确认后门禁改动会使预检过期', async (t) => {
  const { registry, orchestrator, store, request, implement, review } = setup(t, 'process.exit(0);');
  registry.execute = async () => assert.fail('无效预检不应启动 Agent');
  for (const invalid of [
    { ...request, customSteps: [implement, { ...review, gateCommand: '' }] },
    { ...request, customSteps: [implement, { ...review, acceptance: { requireGatePass: false } }] },
    { ...request, customSteps: [implement, { ...review, rejectTargetStepId: 'review' }] },
    { ...request, customSteps: [implement, { ...review, maxRounds: 3 }] },
    {
      ...request,
      customSteps: [{ ...implement, optional: true }, review],
      preflightResolutions: [{ stepId: implement.id, action: 'skip' as const }],
    },
  ]) {
    const preview = await orchestrator.preflightRun(invalid);
    assert.equal(preview.canLaunch, false);
    assert.ok(preview.steps[1].gateConfigurationErrors?.length);
    await assert.rejects(orchestrator.startRun(invalid), /无法启动/);
  }
  store.savePipeline({ id: 'gate-template', name: '门禁模板', description: '门禁自动返工测试模板', steps: [implement, review] });
  const fromTemplate = { ...request, pipelineId: 'gate-template', customSteps: undefined };
  const reviewed = await orchestrator.preflightRun(fromTemplate);
  store.savePipeline({
    id: 'gate-template', name: '门禁模板', description: '门禁自动返工测试模板', steps: [implement, { ...review, gateCommand: review.gateCommand + ' --changed' }],
  });
  await assert.rejects(orchestrator.startRun({
    ...fromTemplate, preflightFingerprint: reviewed.configFingerprint,
  }), /STALE_PREFLIGHT.*门禁计划/);
  assert.equal(store.getRuns().length, 0);
});
