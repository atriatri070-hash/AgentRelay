import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import {
  computeRunTelemetrySummary,
  normalizeTokenUsage,
  supportsModelSelection,
  type RolePreset,
  type RunRecord,
  type WsEnvelope,
} from '@agent-relay/shared';
import { parseAntigravityCliLine } from '../adapters/antigravity.js';
import { parseCodexCliLine } from '../adapters/codex.js';
import { buildCliArgs, extractSessionIdFromLine, isSessionResumeError, parseSafeCliJsonOrTextLine, spawnCliProcess } from '../adapters/base.js';
import { AdapterRegistry } from '../adapters/registry.js';
import { ConfigStore } from '../config/store.js';
import { Orchestrator } from '../engine/orchestrator.js';
import { detectGenericSafetyFluff, parseProtocolTags } from '../engine/protocol.js';
import { GitManager } from '../hub/gitManager.js';
import { HubManager } from '../hub/hubManager.js';
import { createServerApp } from '../index.js';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('HubManager: .agent-hub 轻索引与增量游标', () => {
  it('初始化目录、幂等写入 .gitignore、严格控制 INDEX.md <= 30 行并支持安全文件读取', () => {
    const ws = createTempDir('agent-relay-hub-');
    const hub = new HubManager();

    hub.initHub(ws);
    hub.initHub(ws); // idempotent

    const hubDir = hub.getHubDir(ws);
    assert.ok(fs.existsSync(path.join(hubDir, 'INDEX.md')));
    assert.ok(fs.existsSync(path.join(hubDir, 'state.json')));
    assert.ok(fs.existsSync(path.join(hubDir, 'public', 'rules.md')));
    assert.ok(fs.existsSync(path.join(hubDir, 'public', 'plan.md')));
    assert.ok(fs.existsSync(path.join(hubDir, 'public', 'feed.jsonl')));
    assert.ok(fs.existsSync(path.join(hubDir, 'direct')));

    const gitignore = fs.readFileSync(path.join(ws, '.gitignore'), 'utf8');
    const matches = gitignore.match(/\.agent-hub\//g) ?? [];
    assert.equal(matches.length, 1, '.gitignore 应幂等仅包含一次 .agent-hub/');

    // Add many direct channels, extra artifacts, and pinned messages to stress INDEX.md line limit
    for (let i = 0; i < 12; i++) {
      hub.appendPublicMessage(ws, {
        authorId: 'antigravity',
        authorName: 'Antigravity',
        kind: 'report',
        content: `战报 #${i}: 完成模块拆分`,
        pinned: i >= 8,
      });
      hub.appendDirectMessage(ws, {
        channelId: `ch_${i}`,
        fromAgentId: 'antigravity',
        toAgentId: 'codex',
        content: `对线消息 ${i}`,
      });
      hub.writePublicArtifact(ws, `artifact-${i}.md`, `# Artifact ${i}`);
    }

    const indexLines = hub.getIndexContent(ws).trimEnd().split(/\r?\n/);
    assert.ok(indexLines.length <= 30, `INDEX.md 行数(${indexLines.length}) 必须 <= 30`);

    // Path traversal protection
    assert.throws(() => hub.readHubFile(ws, '../../package.json'), /路径穿越/);
    assert.throws(() => hub.readHubFile(ws, 'C:\\Windows\\win.ini'), /绝对路径/);
    const rulesText = hub.readHubFile(ws, 'public/rules.md');
    assert.ok(rulesText.includes('全局共识'));
    assert.ok(rulesText.includes('[INTENT:'));
    assert.ok(rulesText.includes('[DID:'));
  });

  it('按 Agent 独立维护 watermarks 并只返回未读增量消息', () => {
    const ws = createTempDir('agent-relay-watermark-');
    const hub = new HubManager();
    hub.initHub(ws);

    const m1 = hub.appendPublicMessage(ws, {
      authorId: 'human',
      authorName: '人类指挥官',
      kind: 'broadcast',
      content: '第一条需求广播',
    });
    const m2 = hub.appendPublicMessage(ws, {
      authorId: 'antigravity',
      authorName: 'Antigravity',
      kind: 'report',
      content: '第二条计划完成通知',
    });

    assert.equal(m1.seq, 1);
    assert.equal(m2.seq, 2);

    assert.equal(hub.getUnreadPublicDelta(ws, 'claude').length, 2);
    assert.equal(hub.getUnreadPublicDelta(ws, 'codex').length, 2);

    hub.markPublicRead(ws, 'claude', 2);
    assert.equal(hub.getUnreadPublicDelta(ws, 'claude').length, 0);
    assert.equal(hub.getUnreadPublicDelta(ws, 'codex').length, 2);

    const m3 = hub.appendPublicMessage(ws, {
      authorId: 'deepseek',
      authorName: 'DeepSeek',
      kind: 'report',
      content: '第三条测试结果',
    });
    const claudeDelta = hub.getUnreadPublicDelta(ws, 'claude');
    assert.equal(claudeDelta.length, 1);
    assert.equal(claudeDelta[0].seq, m3.seq);
  });
});

describe('Protocol 解析与安全空话检测', () => {
  it('正确解析所有结构化协议标签（含 INTENT 与 DID）', () => {
    const sample = [
      '[INTENT: 读取索引并规划 API 模块边界]',
      '[DID: 更新了 .agent-hub/public/plan.md，拆分出 3 个接口文件]',
      '架构分析已完成，具体变更见 plan.md。',
      '[PUBLIC_NOTE: 已完成任务拆分]',
      '[HANDOFF @claude: 请按 plan.md 实现 API 路由]',
      '[DONE]',
    ].join('\n');

    const parsed = parseProtocolTags(sample);
    assert.equal(parsed.done, true);
    assert.equal(parsed.lgtm, false);
    assert.equal(parsed.changesRequested, false);
    assert.equal(parsed.intent, '读取索引并规划 API 模块边界');
    assert.equal(parsed.didWhat, '更新了 .agent-hub/public/plan.md，拆分出 3 个接口文件');
    assert.deepEqual(parsed.handoff, {
      targetAgentId: 'claude',
      reason: '请按 plan.md 实现 API 路由',
    });
    assert.deepEqual(parsed.publicNotes, ['已完成任务拆分']);

    const reviewSample = '第 23 行缺少空值校验 [CHANGES_REQUESTED] [NEED_HUMAN：请确认默认端口]';
    const reviewParsed = parseProtocolTags(reviewSample);
    assert.equal(reviewParsed.changesRequested, true);
    assert.equal(reviewParsed.needHuman, '请确认默认端口');
  });

  it('Adapter 行解析器严格丢弃上游 thinking / reasoning / thought 块', () => {
    assert.equal(parseSafeCliJsonOrTextLine('{"type":"thinking","thinking":"secret cot"}'), null);
    assert.equal(parseSafeCliJsonOrTextLine('{"type":"reasoning","reasoning":"internal"}'), null);
    assert.equal(parseSafeCliJsonOrTextLine('{"type":"thought","thought":"hidden"}'), null);
    assert.equal(parseSafeCliJsonOrTextLine('{"reasoning_content":"deepseek r1 cot"}'), null);
    assert.equal(
      parseSafeCliJsonOrTextLine('{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"abc"}}'),
      null,
    );

    const textRes = parseSafeCliJsonOrTextLine('{"type":"result","result":"[DID: 完成修复] [DONE]"}');
    assert.deepEqual(textRes, { type: 'message', text: '[DID: 完成修复] [DONE]', isFinalChunk: true });
  });

  it('准确识别泛泛安全空话并放行具体可执行意见', () => {
    const fluff = detectGenericSafetyFluff(
      '为了确保系统安全，建议加强输入校验、遵循安全最佳实践并请注意潜在安全风险，具体请结合实际业务场景评估。',
    );
    assert.equal(fluff.isFluff, true);
    assert.ok(fluff.matchedPhrases.length >= 2);

    const actionable = detectGenericSafetyFluff(
      '请注意潜在安全风险：在 `src/hub/hubManager.ts` 第 215 行调用 `resolveSafePath(hubDir, relPath)` 阻断 `..` 穿越。',
    );
    assert.equal(actionable.isFluff, false);
    assert.equal(actionable.hasActionableDetails, true);
  });
});

describe('Orchestrator 演练模式全自动流转与熔断', () => {
  function setupEngine() {
    const dataDir = createTempDir('agent-relay-data-');
    const workspace = createTempDir('agent-relay-ws-');
    const store = new ConfigStore({ dataDir, repoRoot: workspace });
    store.setCurrentWorkspace(workspace);
    const hubManager = new HubManager();
    const gitManager = new GitManager();
    const registry = new AdapterRegistry(hubManager, { simDelayMs: 5 });
    const orchestrator = new Orchestrator({
      store,
      hubManager,
      gitManager,
      registry,
      simCooldownMs: 5,
    });
    return { store, hubManager, orchestrator, registry, workspace };
  }

  it('计划和代码示例中的标记都不能自动完成普通步骤', async () => {
    const { orchestrator, registry } = setupEngine();
    registry.execute = async () => ({ output: '这是计划。\n```text\n[DONE]\n```', exitCode: 0 });
    const run = await orchestrator.startRun({ mode: 'pipeline', prompt: '验证完成协议', simulationMode: true });
    const waiting = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(waiting?.status, 'waiting_human', waiting?.humanPrompt);
    assert.match(waiting?.humanPrompt ?? '', /\[DONE\]/);
    assert.equal(waiting?.steps[1].status, 'pending');
  });

  it('执行期间的新广播仍保留为未读，关闭自动批准时等待确认', async () => {
    const { hubManager, orchestrator, registry, workspace } = setupEngine();
    registry.execute = async (ctx) => {
      hubManager.appendPublicMessage(workspace, {
        authorId: 'human', authorName: '人类指挥官', kind: 'broadcast', content: '执行期间发布',
      });
      assert.doesNotMatch(ctx.prompt, /执行期间发布/);
      return { output: '[DONE]', exitCode: 0 };
    };
    const run = await orchestrator.startRun({
      mode: 'dynamic', entryAgentId: 'codex', prompt: '验证广播与审批', autoApprove: false,
    });
    const waiting = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(waiting?.status, 'waiting_human');
    assert.ok(hubManager.getUnreadPublicDelta(workspace, 'codex').some((item) => item.content === '执行期间发布'));
    const attempts = await Promise.allSettled([
      orchestrator.resumeRun(run.id, { action: 'approve' }),
      orchestrator.resumeRun(run.id, { action: 'approve' }),
    ]);
    assert.equal(attempts.filter((attempt) => attempt.status === 'fulfilled').length, 1);
    assert.equal((await orchestrator.waitForRunCompletion(run.id))?.status, 'completed');
  });

  it('门禁运行中取消会等进程退出，下一棒和门禁后续写入均停止', async () => {
    const { store, orchestrator, registry, workspace } = setupEngine();
    let agentCalls = 0;
    registry.execute = async () => {
      agentCalls += 1;
      return { output: '[DONE]', exitCode: 0 };
    };
    fs.writeFileSync(path.join(workspace, 'gate.cjs'), [
      "const fs = require('node:fs');",
      "fs.writeFileSync('gate-started', '');",
      "setTimeout(() => fs.writeFileSync('gate-finished', ''), 3000);",
    ].join('\n'));
    const template = store.savePipeline({
      id: 'gate-test', name: 'Gate test', description: '',
      steps: [
        { id: 'gate', name: 'Gate', kind: 'handoff', agentId: 'codex', instruction: '完成当前步骤', gateCommand: `"${process.execPath}" --preserve-symlinks-main gate.cjs` },
        { id: 'next', name: 'Next', kind: 'handoff', agentId: 'codex', instruction: '继续执行' },
      ],
    });
    const run = await orchestrator.startRun({ mode: 'pipeline', pipelineId: template.id, prompt: '验证取消' });
    try {
      const marker = path.join(workspace, 'gate-started');
      const deadline = Date.now() + 2500;
      while (!fs.existsSync(marker) && Date.now() < deadline) await delay(20);
      const current = store.getRun(run.id);
      assert.ok(fs.existsSync(marker), current?.humanPrompt || current?.steps[0].gateOutput || 'gate did not start');
      const cancelled = await orchestrator.cancelRun(run.id);
      assert.equal(cancelled.status, 'cancelled');
      assert.equal(cancelled.steps[1].status, 'pending');
      assert.equal(agentCalls, 1);
      assert.ok(!fs.existsSync(path.join(workspace, 'gate-finished')));
    } finally {
      await orchestrator.cancelRun(run.id);
    }
  });

  it('桌面端只领取匹配模型的任务，确认后继续下一步并记录不同的步骤模型', async () => {
    const { store, orchestrator, registry, hubManager, workspace } = setupEngine();
    store.updateAgent('antigravity', { driver: 'standby-bridge', cooldownMs: 0 });
    const execute = registry.execute.bind(registry);
    const modelOverrides: Array<string | undefined> = [];
    registry.execute = (ctx, simulated) => {
      if (ctx.agent.id === 'antigravity') return execute(ctx, simulated);
      modelOverrides.push(ctx.modelOverride);
      return Promise.resolve({ output: '[DONE]', exitCode: 0 });
    };
    const template = store.savePipeline({
      id: 'desktop-routing', name: 'Desktop routing', description: '',
      steps: [
        { id: 'desktop', name: 'Desktop', kind: 'handoff', agentId: 'antigravity', instruction: '验证模型' },
        { id: 'local', name: 'Local', kind: 'handoff', agentId: 'codex', instruction: '执行下一步' },
      ],
    });
    const run = await orchestrator.startRun({
      mode: 'pipeline', pipelineId: template.id, prompt: 'Run model-routing smoke test',
      stepModelOverrides: { desktop: 'desktop-neon', local: 'gpt-6.2-astra' },
    });
    try {
      const worker = { agentId: 'antigravity', workspacePath: workspace };
      const wrong = await registry.standby.wait({ ...worker, workerId: 'wrong-model', modelTag: 'desktop-hydrogen' }, 150, new AbortController().signal);
      assert.equal(wrong, undefined);
      assert.equal(store.getRun(run.id)?.status, 'waiting_worker');
      const claim = await registry.standby.wait({ ...worker, workerId: 'exact-model', modelTag: 'desktop-neon' }, 2_000, new AbortController().signal);
      assert.ok(claim);
      assert.equal(claim.task.requestedModel, 'desktop-neon');
      const result = { outcome: 'done' as const, summary: 'Desktop finished', actualModel: 'desktop-neon' };
      assert.throws(() => hubManager.settleHandoff(workspace, claim.task.id, 'antigravity', claim.claimToken,
        { result: { ...result, actualModel: 'desktop-hydrogen' } }), /desktop-neon/);
      const settled = hubManager.settleHandoff(workspace, claim.task.id, 'antigravity', claim.claimToken, { result });
      registry.standby.notify(workspace, settled.task);
      const completed = await orchestrator.waitForRunCompletion(run.id);
      assert.equal(completed?.status, 'completed', completed?.humanPrompt);
      assert.equal(completed?.steps[0].actualModel, 'desktop-neon');
      assert.equal(completed?.steps[1].requestedModel, 'gpt-6.2-astra');
      assert.deepEqual(modelOverrides, ['gpt-6.2-astra']);
      assert.deepEqual(registry.standby.listWorkers(), []);
    } finally {
      await orchestrator.cancelRun(run.id);
    }
  });

  it('MCP 交棒保留旧记录，租约过期后可再次领取，旧令牌不能确认', async () => {
    const { hubManager, workspace, registry } = setupEngine();
    hubManager.initHub(workspace);
    const statePath = path.join(workspace, '.agent-hub', 'state.json');
    const timestamp = new Date().toISOString();
    fs.writeFileSync(statePath, JSON.stringify({
      watermarks: {}, lastSeq: 0, updatedAt: timestamp,
      pendingHandoffs: { codex: [{ id: 'legacy', fromAgentId: 'claude', toAgentId: 'codex', summary: 'Legacy task', timestamp }] },
    }));
    const first = hubManager.claimHandoff(workspace, 'legacy', 'codex', 'first-worker');
    assert.equal(first.task.status, 'claimed');
    assert.throws(() => hubManager.claimHandoff(workspace, 'legacy', 'codex', 'second-worker'), /已被领取/);
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    state.handoffTasks[0].leaseExpiresAt = new Date(Date.now() - 10_000).toISOString();
    fs.writeFileSync(statePath, JSON.stringify(state));
    const second = hubManager.claimHandoff(workspace, 'legacy', 'codex', 'second-worker');
    assert.equal(second.task.attempts, 2);
    const result = { outcome: 'done' as const, summary: 'Done' };
    assert.throws(() => hubManager.settleHandoff(workspace, 'legacy', 'codex', first.claimToken, { result }), /凭据无效/);
    assert.ok(hubManager.settleHandoff(workspace, 'legacy', 'codex', second.claimToken, { result }).changed);
    assert.equal(hubManager.settleHandoff(workspace, 'legacy', 'codex', second.claimToken, { result }).changed, false);
    assert.deepEqual(hubManager.peekHandoffs(workspace, 'codex'), []);

    const fallback = hubManager.enqueueHandoff(workspace, {
      fromAgentId: 'claude', toAgentId: 'codex', summary: 'Fallback', requestedModel: 'astra',
      modelFallbackPolicy: 'fallback_same_agent', idempotencyKey: 'retry-key',
    });
    const duplicate = hubManager.enqueueHandoff(workspace, {
      fromAgentId: 'claude', toAgentId: 'codex', summary: 'Fallback', requestedModel: 'astra',
      modelFallbackPolicy: 'fallback_same_agent', idempotencyKey: 'retry-key',
    });
    assert.equal(duplicate.created, false);
    assert.equal(duplicate.task.id, fallback.task.id);
    const claim = await registry.standby.wait({
      workspacePath: workspace, agentId: 'codex', workerId: 'fallback-worker', modelTag: 'sol',
    }, 1_000, new AbortController().signal);
    assert.equal(claim?.task.claimedModel, 'sol');
  });

  it('桌面接棒确认跨服务端重启保留，并从原任务继续', async () => {
    const { store, orchestrator, hubManager, workspace } = setupEngine();
    store.updateAgent('antigravity', { driver: 'standby-bridge', cooldownMs: 0 });
    const run = await orchestrator.startRun({ mode: 'dynamic', entryAgentId: 'antigravity', prompt: '验证恢复' });
    try {
      const deadline = Date.now() + 2_000;
      while (store.getRun(run.id)?.status !== 'waiting_worker' && Date.now() < deadline) await delay(20);
      assert.equal(store.getRun(run.id)?.status, 'waiting_worker');
    } finally {
      await orchestrator.close();
    }
    const pending = hubManager.peekHandoffs(workspace, 'antigravity');
    assert.equal(pending.length, 1);
    const claim = hubManager.claimHandoff(workspace, pending[0].id, 'antigravity', 'desktop');
    hubManager.settleHandoff(workspace, claim.task.id, 'antigravity', claim.claimToken, {
      result: { outcome: 'done', summary: '已完成收到的任务' },
    });
    const reloadedStore = new ConfigStore({ dataDir: store.dataDir, repoRoot: workspace });
    const resumed = new Orchestrator({
      store: reloadedStore, hubManager, gitManager: new GitManager(), registry: new AdapterRegistry(hubManager),
    });
    assert.equal(reloadedStore.getRun(run.id)?.status, 'paused');
    await resumed.resumeRun(run.id, { action: 'approve' });
    const completed = await resumed.waitForRunCompletion(run.id);
    assert.equal(completed?.status, 'completed', completed?.humanPrompt);
    assert.equal(hubManager.readState(workspace).handoffTasks.length, 1);
  });

  it('运行事件按字节游标分页并在进程重启后恢复', async () => {
    const { store, orchestrator, registry, workspace } = setupEngine();
    registry.execute = async (ctx) => {
      for (let i = 0; i < 175; i += 1) {
        ctx.onEvent({ runId: ctx.runId, stepId: ctx.stepId, agentId: ctx.agent.id, type: 'message', content: `消息 ${i} ${'文'.repeat(402)}` });
      }
      return { output: '[DONE]', exitCode: 0 };
    };
    const run = await orchestrator.startRun({ mode: 'dynamic', entryAgentId: 'codex', prompt: '验证日志分页' });
    await orchestrator.waitForRunCompletion(run.id);
    const reloaded = new ConfigStore({ dataDir: store.dataDir, repoRoot: workspace });
    const saved = reloaded.getRun(run.id);
    assert.equal(saved?.events.length, 80);
    assert.equal(saved?.hasEarlierEvents, true);
    const latest = reloaded.getRunEventPage(run.id, 80);
    assert.ok(latest?.before);
    const earlier = reloaded.getRunEventPage(run.id, 120, latest.before);
    const allEvents = [...(earlier?.events ?? []), ...latest.events];
    assert.equal(new Set(allEvents.map((e) => e.id)).size, 176);
    assert.match(allEvents[0].content, /^消息 0 /);
    assert.match(allEvents.at(-2)?.content ?? '', /^消息 174 /);
  });

  it('std-dev 流水线：自动唤醒全流程并触发 Review 第1轮打回 -> 第2轮 LGTM', async () => {
    const { orchestrator, hubManager, workspace } = setupEngine();

    const started = await orchestrator.startRun({
      mode: 'pipeline',
      pipelineId: 'std-dev',
      prompt: '实现用户认证与会话校验模块',
      workspacePath: workspace,
      simulationMode: true,
    });

    const finished = await orchestrator.waitForRunCompletion(started.id);
    assert.ok(finished);
    assert.equal(finished.status, 'completed');
    assert.equal(finished.steps.length, 4);
    assert.ok(finished.steps.every((s) => s.status === 'completed'));

    // Implement step should have run twice (initial + bounce back from review round 1)
    assert.equal(finished.steps[1].round, 2);
    assert.equal(finished.steps[2].round, 2);

    // Must never emit thinking events; must emit transparent activity (intent / done) events & populate step briefs
    assert.equal(
      finished.events.some((ev) => ev.type === 'thinking'),
      false,
      '严禁产生任何 thinking (CoT) 事件',
    );
    const intentEvents = finished.events.filter(
      (ev) => ev.type === 'activity' && ev.meta?.phase === 'intent',
    );
    const doneEvents = finished.events.filter(
      (ev) => ev.type === 'activity' && ev.meta?.phase === 'done',
    );
    assert.ok(intentEvents.length >= 4, '每个步骤都应产生 phase=intent 的 activity 事件');
    assert.ok(doneEvents.length >= 4, '每个步骤都应产生 phase=done 的 activity 事件');
    assert.ok(finished.steps.every((s) => Boolean(s.intent) && Boolean(s.didWhat)));
    assert.ok(finished.steps.every((s) => Boolean(s.roleId) && Boolean(s.roleName) && Boolean(s.roleIcon)));

    const publicMsgs = hubManager.getPublicMessages(workspace);
    assert.ok(
      publicMsgs.some((m) => m.content.includes('[行动简报')),
      '应自动将行动简报沉淀到公共区消息流',
    );

    const planText = hubManager.readHubFile(workspace, 'public/plan.md');
    assert.ok(planText.includes('标准开发技术计划'));
  });

  it('支持 stepRoleOverrides / stepAgentOverrides / entryRoleId 动态合成 Prompt 并写入 StepExecution', async () => {
    const dataDir = createTempDir('agent-relay-role-data-');
    const workspace = createTempDir('agent-relay-role-ws-');
    const store = new ConfigStore({ dataDir, repoRoot: workspace });
    store.setCurrentWorkspace(workspace);
    const hubManager = new HubManager();
    const gitManager = new GitManager();
    const registry = new AdapterRegistry(hubManager, { simDelayMs: 5 });

    const capturedPrompts: Array<{ stepId: string; agentId: string; prompt: string }> = [];
    const origExecute = registry.execute.bind(registry);
    registry.execute = async (ctx, simulationMode) => {
      capturedPrompts.push({
        stepId: ctx.stepId,
        agentId: ctx.agent.id,
        prompt: ctx.prompt,
      });
      return origExecute(ctx, simulationMode);
    };

    const orchestrator = new Orchestrator({
      store,
      hubManager,
      gitManager,
      registry,
      simCooldownMs: 5,
    });

    const run = await orchestrator.startRun({
      mode: 'pipeline',
      pipelineId: 'std-dev',
      prompt: '核查文件上传接口并加固',
      workspacePath: workspace,
      simulationMode: true,
      stepAgentOverrides: {
        plan: 'claude',
        review: 'deepseek',
      },
      stepRoleOverrides: {
        plan: 'translator',
        review: 'security-auditor',
      },
    });

    const finished = await orchestrator.waitForRunCompletion(run.id);
    assert.ok(finished);
    assert.equal(finished.status, 'completed');

    // Step 0 ('plan'): overridden agent=claude, role=translator
    assert.equal(finished.steps[0].agentId, 'claude');
    assert.equal(finished.steps[0].roleId, 'translator');
    assert.equal(finished.steps[0].roleName, '中译中翻译官 / 统筹');
    assert.equal(finished.steps[0].roleIcon, '🗣️');

    // Step 2 ('review'): overridden agent=deepseek, role=security-auditor
    assert.equal(finished.steps[2].agentId, 'deepseek');
    assert.equal(finished.steps[2].roleId, 'security-auditor');
    assert.equal(finished.steps[2].roleName, '严格安全审计师');
    assert.equal(finished.steps[2].roleIcon, '🛡️');

    // Verify dynamic prompt composition contains Agent base prompt + Role prompt + rules.md + previous didWhat
    const step0Prompt = capturedPrompts.find((p) => p.stepId === finished.steps[0].id);
    assert.ok(step0Prompt);
    assert.ok(step0Prompt.prompt.includes('Claude Code'));
    assert.ok(step0Prompt.prompt.includes('中译中翻译官 / 统筹'));
    assert.ok(step0Prompt.prompt.includes('[INTENT:'));
    assert.ok(step0Prompt.prompt.includes('[DID:'));

    const step1Prompt = capturedPrompts.find((p) => p.stepId === finished.steps[1].id);
    assert.ok(step1Prompt);
    assert.ok(
      step1Prompt.prompt.includes('【上一棒实际改动】') ||
        step1Prompt.prompt.includes('行动简报'),
      '后续步骤的动态 Prompt 应包含上一棒实际改动简报',
    );

    const step2Prompt = capturedPrompts.find((p) => p.stepId === finished.steps[2].id);
    assert.ok(step2Prompt);
    assert.ok(step2Prompt.prompt.includes('DeepSeek Harness'));
    assert.ok(step2Prompt.prompt.includes('严格安全审计师'));

    // Dynamic mode with entryRoleId
    const dynRun = await orchestrator.startRun({
      mode: 'dynamic',
      entryAgentId: 'antigravity',
      entryRoleId: 'security-auditor',
      prompt: '安全审查入口节点',
      workspacePath: workspace,
      simulationMode: true,
    });
    const dynFinished = await orchestrator.waitForRunCompletion(dynRun.id);
    assert.ok(dynFinished);
    assert.equal(dynFinished.steps[0].roleId, 'security-auditor');
    assert.equal(dynFinished.steps[0].roleIcon, '🛡️');
  });

  it('diplomat-codex 外交官对线流：拦截第1轮安全空话 (redirected: true) 并逼出第2轮逐行方案', async () => {
    const { orchestrator, hubManager, workspace } = setupEngine();

    const started = await orchestrator.startRun({
      mode: 'pipeline',
      pipelineId: 'diplomat-codex',
      prompt: '加固文件下载接口路径校验',
      workspacePath: workspace,
      simulationMode: true,
    });

    const finished = await orchestrator.waitForRunCompletion(started.id);
    assert.ok(finished);
    assert.equal(finished.status, 'completed');

    const directMsgs = hubManager.getDirectMessages(workspace, 'antigravity__codex');
    assert.ok(directMsgs.length >= 4);
    assert.ok(
      directMsgs.some((m) => m.redirected === true && m.fromAgentId === 'antigravity'),
      '应记录 Antigravity 对安全空话的自动拦截纠偏 (redirected: true)',
    );
    assert.ok(
      directMsgs.some((m) => m.content.includes('```diff') && m.content.includes('[LGTM]')),
      '第 2 轮应逼出带 diff 的可执行方案并达成 [LGTM]',
    );
  });

  it('动态交棒模式：antigravity -> claude -> codex 自动路由并在超出 maxHops 时熔断', async () => {
    const { orchestrator, workspace } = setupEngine();

    const okRun = await orchestrator.startRun({
      mode: 'dynamic',
      entryAgentId: 'antigravity',
      prompt: '重构事件总线并补充验收',
      workspacePath: workspace,
      simulationMode: true,
      maxHops: 5,
    });
    const completed = await orchestrator.waitForRunCompletion(okRun.id);
    assert.ok(completed);
    assert.equal(completed.status, 'completed');
    assert.deepEqual(
      completed.steps.map((s) => s.agentId),
      ['antigravity', 'claude', 'codex'],
    );
    assert.equal(completed.hopsUsed, 2);

    // Circuit breaker test with maxHops: 1 (2nd handoff trips breaker)
    const trippedRun = await orchestrator.startRun({
      mode: 'dynamic',
      entryAgentId: 'antigravity',
      prompt: '触发跳数熔断测试',
      workspacePath: workspace,
      simulationMode: true,
      maxHops: 1,
    });
    const failed = await orchestrator.waitForRunCompletion(trippedRun.id);
    assert.ok(failed);
    assert.equal(failed.status, 'failed');
    assert.ok(failed.humanPrompt?.includes('跳数熔断'));
  });

  it('异常人工介入 [NEED_HUMAN] 自动暂停并支持 approve 恢复完成', async () => {
    const { orchestrator, workspace } = setupEngine();

    const started = await orchestrator.startRun({
      mode: 'dynamic',
      entryAgentId: 'antigravity',
      prompt: '执行迁移 [SIM_NEED_HUMAN]',
      workspacePath: workspace,
      simulationMode: true,
    });

    const paused = await orchestrator.waitForRunCompletion(started.id);
    assert.ok(paused);
    assert.equal(paused.status, 'waiting_human');

    await orchestrator.resumeRun(paused.id, {
      action: 'approve',
      feedback: '批准执行迁移，请直接完成',
    });
    const resumed = await orchestrator.waitForRunCompletion(paused.id);
    assert.ok(resumed);
    assert.equal(resumed.status, 'completed');
  });
});

describe('REST API 与 WebSocket 契约集成测试', () => {
  it('保护控制台、WebSocket 与 MCP，并保留授权后的正常工作流程', async (t) => {
    const dataDir = createTempDir('agent-relay-api-data-');
    const workspace = createTempDir('agent-relay-api-ws-');
    const appInstance = createServerApp({
      dataDir,
      repoRoot: workspace,
      simCooldownMs: 5,
      simDelayMs: 5,
    });
    t.after(() => appInstance.close());

    await new Promise<void>((resolve) => {
      appInstance.server.listen(0, '127.0.0.1', () => resolve());
    });

    const addr = appInstance.server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const wsUrl = `ws://127.0.0.1:${addr.port}/ws`;

    const deniedRun = await fetch(`${baseUrl}/api/runs`, { method: 'POST' });
    assert.equal(deniedRun.status, 401);
    assert.equal((await fetch(`${baseUrl}/api/agents/antigravity`, { method: 'PUT' })).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/mcp/read-hub`, { method: 'POST' })).status, 401);
    const sessionHeaders = { 'Sec-Fetch-Site': 'same-origin', 'X-AgentRelay-Session': '1' };
    const deniedSession = await fetch(`${baseUrl}/api/session`, {
      method: 'POST',
      headers: { ...sessionHeaders, Origin: 'http://example.invalid' },
    });
    assert.equal(deniedSession.status, 403);
    const session = await fetch(`${baseUrl}/api/session`, {
      method: 'POST',
      headers: { ...sessionHeaders, Origin: baseUrl },
    });
    assert.equal(session.status, 204);
    const cookie = session.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie);
    const token = fs.readFileSync(path.join(dataDir, 'mcp-token'), 'utf8').trim();
    const mcpCannotStartRun = await fetch(`${baseUrl}/api/runs`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(mcpCannotStartRun.status, 401);
    const consoleFetch = (url: string, options?: RequestInit) => {
      const headers = new Headers(options?.headers);
      if (options?.method === 'POST' && new URL(url).pathname.startsWith('/api/mcp/')) {
        headers.set('Authorization', `Bearer ${token}`);
      } else {
        headers.set('Cookie', cookie);
      }
      return fetch(url, { ...options, headers });
    };

    for (const headers of [{ Origin: 'http://example.invalid', Cookie: cookie }, { Origin: baseUrl }]) {
      const deniedWs = new WebSocket(wsUrl, { headers });
      await new Promise<void>((resolve, reject) => {
        deniedWs.once('open', () => reject(new Error('WebSocket accepted an unauthorized request')));
        deniedWs.once('error', () => resolve());
      });
    }
    const ws = new WebSocket(wsUrl, { headers: { Origin: baseUrl, Cookie: cookie } });
    const receivedTypes: string[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve());
      ws.on('error', reject);
    });
    ws.on('message', (raw) => {
      const parsed = JSON.parse(raw.toString()) as WsEnvelope;
      receivedTypes.push(parsed.type);
    });

    try {
      const healthRes = await consoleFetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = (await healthRes.json()) as { ok: boolean };
      assert.equal(healthJson.ok, true);

      // Builtin agent deletion must be forbidden
      const delBuiltin = await consoleFetch(`${baseUrl}/api/agents/antigravity`, { method: 'DELETE' });
      assert.equal(delBuiltin.status, 403);

      // Create & delete custom agent
      const createRes = await consoleFetch(`${baseUrl}/api/agents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Local Llama',
          role: '本地大模型',
          description: 'OpenAI 兼容接口测试',
          driver: 'openai-compat',
          apiBaseUrl: 'http://127.0.0.1:11434/v1',
          model: 'llama3',
          cooldownMs: 500,
          timeoutMs: 30000,
          systemPrompt: '你是本地助手',
          mode: 'simulate',
        }),
      });
      assert.equal(createRes.status, 201);
      const createdAgent = (await createRes.json()) as { id: string };
      const literalKey = await consoleFetch(`${baseUrl}/api/agents/${createdAgent.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKeyEnv: 'sk-test-literal' }),
      });
      assert.equal(literalKey.status, 400);

      const delCustom = await consoleFetch(`${baseUrl}/api/agents/${createdAgent.id}`, {
        method: 'DELETE',
      });
      assert.equal(delCustom.status, 200);

      // Doctor report
      const docRes = await consoleFetch(`${baseUrl}/api/doctor`);
      assert.equal(docRes.status, 200);
      const docJson = (await docRes.json()) as { checks: unknown[] };
      assert.ok(docJson.checks.length >= 4);

      // Roles CRUD (/api/roles)
      const rolesRes = await consoleFetch(`${baseUrl}/api/roles`);
      assert.equal(rolesRes.status, 200);
      const rolesList = (await rolesRes.json()) as RolePreset[];
      assert.equal(rolesList.length, 8);
      assert.ok(rolesList.every((r) => r.builtin === true));

      const delBuiltinRole = await consoleFetch(`${baseUrl}/api/roles/translator`, { method: 'DELETE' });
      assert.equal(delBuiltinRole.status, 403);

      const createRoleRes = await consoleFetch(`${baseUrl}/api/roles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'perf-tuner',
          name: '性能调优师',
          icon: '⚡',
          summary: '聚焦延迟与内存占用分析',
          prompt: '【角色：⚡ 性能调优师】只分析真实瓶颈并给出基准测试建议。',
          tags: ['性能', '剖析'],
        }),
      });
      assert.equal(createRoleRes.status, 201);
      const createdRole = (await createRoleRes.json()) as RolePreset;
      assert.equal(createdRole.id, 'perf-tuner');
      assert.equal(createdRole.builtin, false);

      const updateRoleRes = await consoleFetch(`${baseUrl}/api/roles/perf-tuner`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ summary: '聚焦 P99 延迟与内存占用分析' }),
      });
      assert.equal(updateRoleRes.status, 200);
      const updatedRole = (await updateRoleRes.json()) as RolePreset;
      assert.equal(updatedRole.summary, '聚焦 P99 延迟与内存占用分析');

      const delCustomRole = await consoleFetch(`${baseUrl}/api/roles/perf-tuner`, { method: 'DELETE' });
      assert.equal(delCustomRole.status, 200);

      // Broadcast public message -> triggers WS hub:public_message
      const bcastRes = await consoleFetch(`${baseUrl}/api/hub/broadcast`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: '测试全局广播通知', pin: true }),
      });
      assert.equal(bcastRes.status, 201);

      await new Promise((r) => setTimeout(r, 80));
      assert.ok(receivedTypes.includes('hub:public_message'));
      assert.ok(receivedTypes.includes('hub:index_updated'));

      // MCP Bridge endpoints (/api/mcp/*)
      const mcpConfigRes = await consoleFetch(`${baseUrl}/api/mcp/config`);
      assert.equal(mcpConfigRes.status, 200);
      const mcpConfig = (await mcpConfigRes.json()) as {
        mcpEntryPath: string;
        tools: Array<{ name: string }>;
        clients: Array<{ agentId: string; mcpConfigJson: string }>;
        roles: RolePreset[];
      };
      assert.ok(mcpConfig.mcpEntryPath.endsWith(path.join('packages', 'mcp', 'dist', 'index.js')));
      assert.equal(mcpConfig.tools.length, 10);
      assert.equal(mcpConfig.clients.length, 4);
      assert.equal(mcpConfig.roles.length, 8);
      assert.ok(mcpConfig.clients[0].mcpConfigJson.includes('--token-file'));
      const unknownWorkspace = createTempDir('agent-relay-unregistered-');
      const offWorkspace = await consoleFetch(`${baseUrl}/api/mcp/read-hub`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: 'antigravity', workspacePath: unknownWorkspace }),
      });
      assert.equal(offWorkspace.status, 403);
      assert.ok(!fs.existsSync(path.join(unknownWorkspace, '.agent-hub')));

      const writeRes = await consoleFetch(`${baseUrl}/api/mcp/write-artifact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId: 'antigravity',
          relPath: 'mcp-plan.md',
          content: '# MCP Plan\n由 Antigravity 桌面端写入',
        }),
      });
      assert.equal(writeRes.status, 200, await writeRes.clone().text());

      const badWriteRes = await consoleFetch(`${baseUrl}/api/mcp/write-artifact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId: 'antigravity',
          relPath: '../../evil.txt',
          content: 'nope',
        }),
      });
      assert.equal(badWriteRes.status, 400);

      const handoffRes = await consoleFetch(`${baseUrl}/api/mcp/handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fromAgentId: 'antigravity',
          toAgentId: 'claude',
          summary: '请按 mcp-plan.md 实现模块',
          artifactPath: '.agent-hub/public/mcp-plan.md',
        }),
      });
      assert.equal(handoffRes.status, 201);

      const readHub1 = await consoleFetch(`${baseUrl}/api/mcp/read-hub`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: 'claude' }),
      });
      assert.equal(readHub1.status, 200);
      const hubData1 = (await readHub1.json()) as {
        unreadMessages: unknown[];
        pendingHandoffs: Array<{ fromAgentId: string; toAgentId: string }>;
        watermark: number;
        collaborationGuide: string;
      };
      assert.ok(hubData1.unreadMessages.length >= 1);
      assert.equal(hubData1.pendingHandoffs.length, 1);
      assert.equal(hubData1.pendingHandoffs[0].fromAgentId, 'antigravity');
      assert.ok(hubData1.collaborationGuide.includes('rules.md'));
      assert.ok(hubData1.collaborationGuide.includes('[INTENT:'));
      assert.ok(hubData1.collaborationGuide.includes('[DID:'));

      // Reading does not consume the task.
      const readHub2 = await consoleFetch(`${baseUrl}/api/mcp/read-hub`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: 'claude' }),
      });
      const hubData2 = (await readHub2.json()) as {
        unreadMessages: unknown[];
        pendingHandoffs: unknown[];
      };
      assert.equal(hubData2.unreadMessages.length, 0);
      assert.equal(hubData2.pendingHandoffs.length, 1);
      const [pendingTask] = hubData2.pendingHandoffs as Array<{ id: string; claimToken?: string }>;
      assert.equal(pendingTask.claimToken, undefined);
      const postHandoffAction = (action: string, params: Record<string, unknown> = {}) =>
        consoleFetch(`${baseUrl}/api/mcp/${action}-handoff`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ taskId: pendingTask.id, agentId: 'claude', ...params }),
        });
      const claims = await Promise.all([postHandoffAction('claim'), postHandoffAction('claim')]);
      assert.deepEqual(claims.map((claim) => claim.status).sort(), [200, 409]);
      const receipt = await claims.find((claim) => claim.ok)!.json() as { claimToken: string };
      assert.equal((await postHandoffAction('ack', { claimToken: 'wrong', resultSummary: 'done' })).status, 409);
      assert.equal((await postHandoffAction('ack', { ...receipt, resultSummary: 'done' })).status, 200);
      assert.equal((await postHandoffAction('ack', { ...receipt, resultSummary: 'done' })).status, 200);
    } finally {
      ws.close();
    }
  });
});

describe('运行交接决策记录与同步骤会话续接策略', () => {
  it('buildCliArgs 为 Codex 与 Claude 正确构造显式 sessionId 续接参数', () => {
    const store = new ConfigStore({ dataDir: createTempDir('relay-data-args-') });
    const codex = store.getAgent('codex')!;
    const claude = store.getAgent('claude')!;

    const codexResume = buildCliArgs(codex, '继续修复', 'E:\\proj', 'gpt-6.2-sol', 'thread-uuid-123');
    assert.deepEqual(codexResume.args, ['exec', 'resume', '--json', '-m', 'gpt-6.2-sol', 'thread-uuid-123', '继续修复']);
    assert.equal(codexResume.passPromptViaStdin, false);

    const claudeResume = buildCliArgs(claude, '继续修改', 'E:\\proj', 'sonnet', 'sess-abc-999');
    assert.equal(claudeResume.args[0], '--resume');
    assert.equal(claudeResume.args[1], 'sess-abc-999');
    assert.ok(claudeResume.args.includes('--model'));
    assert.ok(claudeResume.args.includes('sonnet'));
  });

  it('按运行生成 .agent-hub/runs/<runId>.md 记录决策、排除方案与人类限制，并验证续接失败双策略', async () => {
    const ws = createTempDir('relay-ws-resume-');
    const dataDir = createTempDir('relay-data-resume-');
    const store = new ConfigStore({ dataDir });
    const hub = new HubManager();
    const git = new GitManager();
    const registry = new AdapterRegistry(hub, { simDelayMs: 5 });

    const orchestrator = new Orchestrator({
      store,
      hubManager: hub,
      gitManager: git,
      registry,
      simCooldownMs: 0,
    });

    // 1. 重要任务默认策略 (pause_on_fail)：审查打回重跑 Claude 触发续接失败时，必须暂停等人类决定
    const strictRun = await orchestrator.startRun({
      mode: 'pipeline',
      pipelineId: 'std-dev',
      prompt: '重要重构 [SIM_RESUME_FAIL]',
      workspacePath: ws,
      simulationMode: true,
      autoApprove: true,
      resumeFallbackPolicy: 'pause_on_fail',
    });
    const strictStopped = await orchestrator.waitForRunCompletion(strictRun.id);
    assert.ok(strictStopped);
    assert.equal(strictStopped.status, 'waiting_human');
    assert.ok(strictStopped.humanPrompt?.includes('续接失败'));
    assert.ok(strictStopped.handoffRecordPath?.startsWith('runs/'));
    const strictMd = hub.getRunRecordMarkdown(ws, strictRun.id);
    assert.ok(strictMd.includes('运行交接与决策记录'));
    assert.ok(strictMd.includes('已确认决定与原因'));

    // 人工确认后允许 code 步携带交接记录新开会话继续；随后 review 步第 2 轮续接同样被 pause_on_fail 严格拦截
    await orchestrator.resumeRun(strictRun.id, {
      action: 'inject',
      feedback: '不得改动原有数据库表结构',
    });
    const strictStoppedAtReview = await orchestrator.waitForRunCompletion(strictRun.id);
    assert.equal(strictStoppedAtReview?.status, 'waiting_human');
    assert.ok(strictStoppedAtReview?.humanPrompt?.includes('续接失败'));

    // 再次人工确认允许 review 步新开会话继续，最终完成全流程
    await orchestrator.resumeRun(strictRun.id, {
      action: 'inject',
      feedback: '审查重点核对数据库表结构未变更',
    });
    const strictFinished = await orchestrator.waitForRunCompletion(strictRun.id);
    assert.equal(strictFinished?.status, 'completed');
    const strictMdAfter = hub.getRunRecordMarkdown(ws, strictRun.id);
    assert.ok(strictMdAfter.includes('不得改动原有数据库表结构'));
    assert.ok(strictMdAfter.includes('审查重点核对数据库表结构未变更'));

    // 2. 轻量任务策略 (fallback_fresh)：同场景触发续接失败时，自动携带交接记录新开会话跑完
    const lightRun = await orchestrator.startRun({
      mode: 'pipeline',
      pipelineId: 'std-dev',
      prompt: '轻量小修 [SIM_RESUME_FAIL]',
      workspacePath: ws,
      simulationMode: true,
      autoApprove: true,
      resumeFallbackPolicy: 'fallback_fresh',
    });
    const lightFinished = await orchestrator.waitForRunCompletion(lightRun.id);
    assert.ok(lightFinished);
    assert.equal(lightFinished.status, 'completed');
    assert.ok(
      lightFinished.events.some((e) => e.type === 'status' && e.content.includes('轻量自动兜底')),
      '轻量自动兜底应留下透明状态事件',
    );
  });

  it('P1-1: 续接失败暂停后，点击纯 approve（无 feedback）不会跳过当前步骤，而是以新会话重新执行本步', async () => {
    const ws = createTempDir('relay-ws-p1-skip-');
    const dataDir = createTempDir('relay-data-p1-skip-');
    const store = new ConfigStore({ dataDir });
    const hub = new HubManager();
    const git = new GitManager();
    const registry = new AdapterRegistry(hub, { simDelayMs: 5 });

    const executedStepRounds: Array<{ stepDefId: string; round: number; resumed: boolean }> = [];
    const origExec = registry.execute.bind(registry);
    registry.execute = async (ctx, forceSim) => {
      const step = store.getRun(ctx.runId)?.steps.find((s) => s.id === ctx.stepId);
      executedStepRounds.push({
        stepDefId: step?.stepDefId ?? ctx.stepId,
        round: ctx.round ?? 0,
        resumed: Boolean(ctx.resumeSessionId),
      });
      return origExec(ctx, forceSim);
    };

    const orchestrator = new Orchestrator({
      store,
      hubManager: hub,
      gitManager: git,
      registry,
      simCooldownMs: 0,
    });

    const run = await orchestrator.startRun({
      mode: 'pipeline',
      pipelineId: 'std-dev',
      prompt: '复现纯 approve 跳步缺陷 [SIM_RESUME_FAIL]',
      workspacePath: ws,
      simulationMode: true,
      autoApprove: true,
      resumeFallbackPolicy: 'pause_on_fail',
    });

    const stoppedAtCode = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(stoppedAtCode?.status, 'waiting_human');
    assert.equal(stoppedAtCode?.steps[stoppedAtCode.currentStepIndex]?.stepDefId, 'implement');
    assert.equal(stoppedAtCode?.steps[stoppedAtCode.currentStepIndex]?.awaitingFreshRetry, true);

    // 点击纯 approve（不填 feedback）：绝不能跳过 implement，必须重新用新会话执行 implement！
    await orchestrator.resumeRun(run.id, { action: 'approve' });
    const stoppedAtReview = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(stoppedAtReview?.status, 'waiting_human');
    assert.equal(stoppedAtReview?.steps[stoppedAtReview.currentStepIndex]?.stepDefId, 'review');

    // 验证 implement 步在续接失败后确实以新会话重新执行了一次
    const codeFreshRetries = executedStepRounds.filter((r) => r.stepDefId === 'implement' && !r.resumed);
    assert.equal(codeFreshRetries.length, 2, 'implement 步应执行首轮 + 续接失败后新会话重跑，绝不能被跳过');

    // review 步续接失败后再点纯 approve，也必须重新执行 review 并最终完成
    await orchestrator.resumeRun(run.id, { action: 'approve' });
    const done = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(done?.status, 'completed');
    const reviewFreshRetries = executedStepRounds.filter((r) => r.stepDefId === 'review' && !r.resumed);
    assert.equal(reviewFreshRetries.length, 2, 'review 步也不应被跳过');
  });

  it('P1-2/3/4: CLI 实时捕获会话 ID（中途取消不丢）、有副作用失败不标记 resumeFailed、纯思维链输出绝不回退泄露', async () => {
    const ws = createTempDir('relay-ws-p1-cli-');
    const store = new ConfigStore({ dataDir: createTempDir('relay-data-p1-cli-') });
    const baseCodex = store.getAgent('codex')!;

    // 1. P1-4: 仅输出被过滤的 thinking/reasoning JSON 时，output 必须为空字符串，严禁回退到原始 stdoutLines
    const filteredOnlyAgent = {
      ...baseCodex,
      command: process.execPath,
      argsTemplate: [
        '-e',
        'console.log(JSON.stringify({type:"thinking",thinking:"SECRET_COT_MUST_NOT_LEAK"}));',
      ],
    };
    const filteredRes = await spawnCliProcess({
      ctx: {
        runId: 'r1',
        stepId: 's1',
        workspacePath: ws,
        prompt: 'p',
        agent: filteredOnlyAgent,
        onEvent: () => undefined,
      },
      parseStdoutLine: parseSafeCliJsonOrTextLine,
    });
    assert.equal(filteredRes.exitCode, 0);
    assert.equal(filteredRes.output, '', '过滤掉 thinking 后没有公开正文时必须返回空字符串');

    // 2. P1-2: 首轮中途被 abort 时，仍必须通过 onSessionId 及时保存已输出的 thread_id
    const seenSessions: string[] = [];
    const abortCtrl = new AbortController();
    const slowSessionAgent = {
      ...baseCodex,
      command: process.execPath,
      argsTemplate: [
        '-e',
        'console.log(JSON.stringify({type:"thread.started",thread_id:"tid-early-777"})); setTimeout(() => {}, 10000);',
      ],
    };
    const abortedRes = await spawnCliProcess({
      ctx: {
        runId: 'r2',
        stepId: 's2',
        workspacePath: ws,
        prompt: 'p',
        agent: slowSessionAgent,
        signal: abortCtrl.signal,
        onSessionId: (sid) => {
          seenSessions.push(sid);
          abortCtrl.abort();
        },
        onEvent: () => undefined,
      },
      parseStdoutLine: parseSafeCliJsonOrTextLine,
    });
    assert.deepEqual(seenSessions, ['tid-early-777']);
    assert.equal(abortedRes.sessionId, 'tid-early-777');

    // 3. P1-3: 续接后已产生工具调用/输出再报错退出，resumeFailed 必须为 false（防自动兜底重复执行副作用）
    const sideEffectFailAgent = {
      ...baseCodex,
      driver: 'custom-cli' as const,
      command: process.execPath,
      argsTemplate: [
        '-e',
        'console.log(JSON.stringify({type:"message",content:"已修改关键文件"})); process.exit(1);',
      ],
    };
    const sideEffectRes = await spawnCliProcess({
      ctx: {
        runId: 'r3',
        stepId: 's3',
        workspacePath: ws,
        prompt: 'p',
        agent: sideEffectFailAgent,
        resumeSessionId: 'old-sess-1',
        onEvent: () => undefined,
      },
      parseStdoutLine: parseSafeCliJsonOrTextLine,
    });
    assert.equal(sideEffectRes.resumeFailed, false, '已产生副作用/输出后失败不得标记为可自动重跑的 resumeFailed');
  });

  it('P1-5: 运行交接记录严格受 .agent-hub 路径与防符号链接校验保护', () => {
    const ws = createTempDir('relay-ws-p1-hub-');
    const outsideDir = createTempDir('relay-outside-');
    const hub = new HubManager();
    hub.initHub(ws);

    const runsLink = path.join(hub.getHubDir(ws), 'runs');
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outsideDir, runsLink, 'junction');
      symlinkCreated = true;
    } catch {
      // Some restricted Windows environments disallow symlink creation; skip symlink part gracefully
    }
    if (symlinkCreated) {
      assert.throws(
        () => hub.initRunRecord(ws, 'run_escape', 'test', 'goal'),
        /符号链接/,
      );
    }
  });

  it('长交接原文完整落盘 .agent-hub/runs/<runId>/handoffs/，开头关键限制不截断，界面与公共区仍只展示简报', async () => {
    const ws = createTempDir('relay-ws-verbatim-');
    const dataDir = createTempDir('relay-data-verbatim-');
    const store = new ConfigStore({ dataDir });
    const hub = new HubManager();
    const git = new GitManager();
    const registry = new AdapterRegistry(hub, { simDelayMs: 5 });

    const CRITICAL_HEAD_RULE = '关键限制：必须保留旧接口 /api/v1/users 的返回字段，并修复 src/auth.ts 第 42 行空值处理。';
    const LONG_FILLER = '背景分析与模块说明细节。'.repeat(180); // ~2160 chars (> 500 char old truncation limit)
    const VERY_LONG_FILLER = '详细实现变更日志与排查过程记录。'.repeat(280); // ~4480 chars (> 4000 inline limit)
    const SECOND_HEAD_RULE = '实现核心限制：绝不能修改既有数据库迁移脚本 001_init.sql。';

    const capturedPrompts: Record<string, string> = {};
    registry.execute = async (ctx) => {
      const step = store.getRun(ctx.runId)?.steps.find((s) => s.id === ctx.stepId);
      const stepKey = step?.stepDefId ?? ctx.stepId;
      capturedPrompts[stepKey] = ctx.prompt;

      if (stepKey === 'plan') {
        return {
          output: [
            CRITICAL_HEAD_RULE,
            LONG_FILLER,
            '[INTENT: 输出完整架构方案与接口限制]',
            '[DID: 已输出方案并明确第 42 行空值修复要求]',
            '[DONE]',
          ].join('\n'),
          summary: '计划完成',
          exitCode: 0,
        };
      }
      if (stepKey === 'implement') {
        return {
          output: [
            SECOND_HEAD_RULE,
            VERY_LONG_FILLER,
            '[INTENT: 按方案修复第 42 行空值处理]',
            '[DID: 已保留旧接口并修复 auth.ts:42 空值判断，单测全过]',
            '[DONE]',
          ].join('\n'),
          summary: '实现完成',
          exitCode: 0,
        };
      }
      if (stepKey === 'review') {
        return {
          output: '[INTENT: 核对原句限制与实现改动]\n[DID: 确认旧接口保留且第 42 行已修复]\n[LGTM]',
          summary: '审查通过',
          exitCode: 0,
        };
      }
      return {
        output: '[INTENT: 运行回归验证]\n[DID: 回归验证全部通过]\n[DONE]',
        summary: '验证通过',
        exitCode: 0,
      };
    };

    const orchestrator = new Orchestrator({
      store,
      hubManager: hub,
      gitManager: git,
      registry,
      simCooldownMs: 0,
    });

    const run = await orchestrator.startRun({
      mode: 'pipeline',
      pipelineId: 'std-dev',
      prompt: '验证长交接不截断开头限制',
      workspacePath: ws,
      simulationMode: false,
      autoApprove: true,
    });

    const completed = await orchestrator.waitForRunCompletion(run.id);
    assert.ok(completed);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.handoffRecordPath, `runs/${run.id}/decisions.md`);

    // 1. 中等长度 (>500 且 <=4000)：implement 步直接收到 plan 开头的完整关键原句，并附带原句引用要求与交接文件路径
    assert.ok(capturedPrompts.implement.includes(CRITICAL_HEAD_RULE), '下一棒必须完整收到开头关键限制原句');
    assert.ok(capturedPrompts.implement.includes('逐条引用原句回执'), '提示词应要求下一棒引用关键原句');
    const implStep = completed.steps.find((s) => s.stepDefId === 'implement')!;
    assert.ok(implStep.handoffFilePath?.startsWith(`runs/${run.id}/handoffs/01-plan.md`));
    const handoff1Content = hub.readHubFile(ws, implStep.handoffFilePath!);
    assert.ok(handoff1Content.includes(CRITICAL_HEAD_RULE));
    assert.ok(handoff1Content.includes(LONG_FILLER));

    // 2. 超长原文 (>4000)：review 步既收到开头关键限制原句，也收到必读完整文件路径，且磁盘文件 100% 完整无删减
    assert.ok(capturedPrompts.review.includes(SECOND_HEAD_RULE), '超长交接也必须保留开头关键原句');
    assert.ok(capturedPrompts.review.includes('动手前必须先读取完整文件'), '超长交接应提示必读完整交接文件');
    const reviewStep = completed.steps.find((s) => s.stepDefId === 'review')!;
    assert.ok(reviewStep.handoffFilePath?.startsWith(`runs/${run.id}/handoffs/02-implement.md`));
    const handoff2Content = hub.readHubFile(ws, reviewStep.handoffFilePath!);
    assert.ok(handoff2Content.includes(VERY_LONG_FILLER), '落盘文件必须保存 100% 完整原文');

    // 3. 界面看简报（step.summary 与公共区消息不包含大段刷屏原文）
    const planStep = completed.steps.find((s) => s.stepDefId === 'plan')!;
    assert.ok((planStep.summary ?? '').length <= 200);
    assert.ok(!(planStep.summary ?? '').includes(LONG_FILLER));
    const publicMsgs = hub.getPublicMessages(ws);
    assert.ok(publicMsgs.every((m) => !m.content.includes(LONG_FILLER) && !m.content.includes(VERY_LONG_FILLER)));
  });

  it('黄金验收：Standby 原文交棒(含方括号) + >4500字正中间关键限制 -> CLI读文件 & API(openai-compat)直拿全文', async (t) => {
    const dataDir = createTempDir('agent-relay-golden-data-');
    const ws = createTempDir('agent-relay-golden-ws-');
    const appInstance = createServerApp({
      dataDir,
      repoRoot: ws,
      simCooldownMs: 0,
      simDelayMs: 5,
    });
    t.after(() => appInstance.close());

    await new Promise<void>((resolve) => {
      appInstance.server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = appInstance.server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const mcpToken = fs.readFileSync(path.join(dataDir, 'mcp-token'), 'utf8').trim();

    const { store, hubManager, orchestrator, registry } = appInstance;
    store.updateAgent('antigravity', { driver: 'standby-bridge', cooldownMs: 0 });
    store.updateAgent('claude', { driver: 'claude-cli', cooldownMs: 0 });
    store.updateAgent('deepseek', {
      driver: 'openai-compat',
      apiBaseUrl: 'http://127.0.0.1:19999/v1',
      model: 'deepseek-chat',
      cooldownMs: 0,
    });

    const HEAD_FILLER = '前段上下文铺垫。'.repeat(260); // > 2000 chars
    const TAIL_FILLER = '后段收尾检查项。'.repeat(260); // > 2000 chars
    const MIDDLE_STANDBY_RULE = '正中间关键限制-A：必须校验 arr[0] !== undefined，且禁止修改 [LEGACY_TABLE] 字段！';
    const MIDDLE_API_RULE = '正中间关键限制-B：API 审核必须核对 config.routes[0].auth === true 且保留旧响应格式。';

    const STANDBY_VERBATIM = [
      HEAD_FILLER,
      MIDDLE_STANDBY_RULE,
      '```ts\nconst item = arr[0];\n```',
      TAIL_FILLER,
    ].join('\n');
    const STANDBY_BRIEF = '已完成接口边界设计（仅简报展示）';

    const CLI_LONG_OUTPUT = [
      HEAD_FILLER,
      MIDDLE_API_RULE,
      TAIL_FILLER,
      '[INTENT: 按设计完成实现]',
      '[DID: 已修复 arr[0] 边界校验并补充路由配置]',
      '[DONE]',
    ].join('\n');

    const capturedPrompts: Record<string, string> = {};
    const origExecute = registry.execute.bind(registry);
    registry.execute = async (ctx, simulated) => {
      const step = store.getRun(ctx.runId)?.steps.find((s) => s.id === ctx.stepId);
      const stepKey = step?.stepDefId ?? ctx.stepId;
      capturedPrompts[stepKey] = ctx.prompt;

      if (ctx.agent.driver === 'standby-bridge') {
        return origExecute(ctx, simulated);
      }
      if (stepKey === 'cli-impl') {
        return { output: CLI_LONG_OUTPUT, summary: 'CLI 实现完成', exitCode: 0 };
      }
      if (stepKey === 'api-review') {
        return {
          output: '[INTENT: 审核全部限制]\n[DID: 已确认 API 限制全部满足]\n[LGTM]',
          summary: 'API 审查通过',
          exitCode: 0,
        };
      }
      return { output: '[DONE]', exitCode: 0 };
    };

    const template = store.savePipeline({
      id: 'golden-handoff-flow',
      name: 'Golden Handoff Flow',
      description: '',
      steps: [
        { id: 'desktop-plan', name: 'Desktop Plan', kind: 'handoff', agentId: 'antigravity', instruction: '输出完整设计' },
        { id: 'cli-impl', name: 'CLI Implement', kind: 'handoff', agentId: 'claude', instruction: '按设计实现' },
        { id: 'api-review', name: 'API Review', kind: 'review', agentId: 'deepseek', partnerAgentId: 'claude', instruction: '严格核查实现' },
      ],
    });

    const run = await orchestrator.startRun({
      mode: 'pipeline',
      pipelineId: template.id,
      prompt: '执行黄金长交接验收',
      workspacePath: ws,
      simulationMode: false,
      autoApprove: true,
    });

    try {
      const waitClaimRes = await fetch(`${baseUrl}/api/mcp/wait-handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mcpToken}` },
        body: JSON.stringify({
          workspacePath: ws,
          agentId: 'antigravity',
          workerId: 'golden-desktop',
          timeoutMs: 3000,
        }),
      });
      assert.equal(waitClaimRes.status, 200);
      const claimPayload = (await waitClaimRes.json()) as {
        wake: boolean;
        task?: { id: string };
        claimToken?: string;
      };
      assert.equal(claimPayload.wake, true);
      assert.ok(claimPayload.task?.id && claimPayload.claimToken);

      const ackRes = await fetch(`${baseUrl}/api/mcp/ack-handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mcpToken}` },
        body: JSON.stringify({
          workspacePath: ws,
          agentId: 'antigravity',
          taskId: claimPayload.task.id,
          claimToken: claimPayload.claimToken,
          outcome: 'done',
          resultSummary: STANDBY_BRIEF,
          verbatimContent: STANDBY_VERBATIM,
          artifactPath: '.agent-hub/public/design.md',
        }),
      });
      assert.equal(ackRes.status, 200, await ackRes.clone().text());

      const completed = await orchestrator.waitForRunCompletion(run.id);
      assert.ok(completed);
      assert.equal(completed.status, 'completed', completed.humanPrompt);

      // 1. Standby 界面简报仅展示 resultSummary，不混入长原文或转义损坏
      const desktopStep = completed.steps.find((s) => s.stepDefId === 'desktop-plan')!;
      assert.equal(desktopStep.summary, STANDBY_BRIEF);
      assert.ok(!desktopStep.summary?.includes(HEAD_FILLER));

      // 2. CLI 接收方从落盘交接文件中 100% 完整读到正中间原句与原始方括号 arr[0] / [LEGACY_TABLE]
      const cliStep = completed.steps.find((s) => s.stepDefId === 'cli-impl')!;
      assert.ok(cliStep.handoffFilePath?.startsWith(`runs/${run.id}/handoffs/`));
      const diskHandoff1 = hubManager.readHubFile(ws, cliStep.handoffFilePath!);
      assert.ok(diskHandoff1.includes(MIDDLE_STANDBY_RULE), '落盘文件必须 100% 保留正中间原句与原始方括号');
      assert.ok(diskHandoff1.includes('const item = arr[0];'), '代码方括号绝不能被转义成全角');
      assert.ok(!diskHandoff1.includes('［LEGACY_TABLE］'), 'verbatimContent 严禁被方括号转义');
      assert.ok(diskHandoff1.includes('.agent-hub/public/design.md'), '关联产物路径应记录在交接文件中');
      assert.ok(capturedPrompts['cli-impl'].includes('动手前必须先读取完整文件'), 'CLI 接收方保持分层内联+必读文件提示');

      // 3. API (openai-compat) 接收方直接在最终 prompt 中完整拿到 >4500 字交接的正中间关键限制
      const apiPrompt = capturedPrompts['api-review'];
      assert.ok(apiPrompt.includes(MIDDLE_API_RULE), 'openai-compat 接收方必须在 Prompt 中直接完整拿到正中间关键限制');
      assert.ok(apiPrompt.includes('config.routes[0].auth === true'), 'Prompt 中正中间代码方括号必须完整保留');
      assert.ok(apiPrompt.includes(HEAD_FILLER) && apiPrompt.includes(TAIL_FILLER), 'API Prompt 不得省略中间段');
      assert.ok(!apiPrompt.includes('中间省略'), 'openai-compat Prompt 绝不能出现中间省略提示');
    } finally {
      await orchestrator.cancelRun(run.id);
    }
  });

  it('P1-2: 兼容读取旧版单文件 runs/<oldId>.json 并平滑迁移至 runs/<oldId>/decisions.{json,md}', () => {
    const ws = createTempDir('agent-relay-legacy-run-');
    const hub = new HubManager();
    hub.initHub(ws);

    const oldId = 'run_legacy_001';
    const runsDir = path.join(hub.getHubDir(ws), 'runs');
    fs.mkdirSync(runsDir, { recursive: true });
    const legacyRecord = {
      runId: oldId,
      pipelineName: '标准开发流',
      goal: '修复鉴权回归',
      decisions: ['保留 /api/v1/login 兼容响应'],
      rejected: ['禁止重写 session 表结构'],
      humanConstraints: ['不改动数据库迁移文件'],
      verifications: ['旧单测 12/12 通过'],
      nextStep: '继续执行代码审查',
      updatedAt: '2026-11-20T08:00:00.000Z',
    };
    fs.writeFileSync(path.join(runsDir, `${oldId}.json`), JSON.stringify(legacyRecord, null, 2), 'utf8');

    const loaded = hub.getRunRecord(ws, oldId);
    assert.ok(loaded);
    assert.deepEqual(loaded.decisions, ['保留 /api/v1/login 兼容响应']);
    assert.deepEqual(loaded.rejected, ['禁止重写 session 表结构']);

    const loadedMd = hub.getRunRecordMarkdown(ws, oldId);
    assert.ok(loadedMd.includes('保留 /api/v1/login 兼容响应'));
    assert.ok(loadedMd.includes('禁止重写 session 表结构'));
    assert.ok(loadedMd.includes('不改动数据库迁移文件'));

    const updated = hub.updateRunRecord(ws, oldId, {
      decisions: ['新增决定：补充 token 过期校验'],
      verifications: ['回归测试全部通过'],
    });
    assert.deepEqual(updated.decisions, [
      '保留 /api/v1/login 兼容响应',
      '新增决定：补充 token 过期校验',
    ]);
    assert.deepEqual(updated.rejected, ['禁止重写 session 表结构']);
    assert.deepEqual(updated.humanConstraints, ['不改动数据库迁移文件']);
    assert.deepEqual(updated.verifications, ['旧单测 12/12 通过', '回归测试全部通过']);

    const newJsonPath = path.join(runsDir, oldId, 'decisions.json');
    const newMdPath = path.join(runsDir, oldId, 'decisions.md');
    assert.ok(fs.existsSync(newJsonPath), '更新后应平滑写入新版 decisions.json');
    assert.ok(fs.existsSync(newMdPath), '更新后应平滑写入新版 decisions.md');

    const migratedMd = hub.getRunRecordMarkdown(ws, oldId);
    assert.ok(migratedMd.includes('保留 /api/v1/login 兼容响应'));
    assert.ok(migratedMd.includes('新增决定：补充 token 过期校验'));
  });

  it('P1-3: isSessionResumeError 与 spawnCliProcess 不把普通 CLI 错误误判为 resumeFailed', async () => {
    assert.equal(isSessionResumeError('401 Unauthorized'), false);
    assert.equal(isSessionResumeError('rate limit exceeded'), false);
    assert.equal(isSessionResumeError('network error: ECONNRESET'), false);
    assert.equal(isSessionResumeError("error: unknown option '--resume'"), false);
    assert.equal(isSessionResumeError("error: invalid model 'gpt-unknown'"), false);

    assert.equal(isSessionResumeError('Error: session not found'), true);
    assert.equal(isSessionResumeError('No conversation found with session ID: sess_123'), true);
    assert.equal(isSessionResumeError('Thread tid-99 does not exist'), true);
    assert.equal(isSessionResumeError('原会话已失效，无法恢复'), true);

    const ws = createTempDir('agent-relay-resume-err-');
    const store = new ConfigStore({ dataDir: createTempDir('agent-relay-resume-err-data-') });
    const baseCodex = store.getAgent('codex')!;

    const runWithStderr = async (stderrLine: string) =>
      spawnCliProcess({
        ctx: {
          runId: 'r_err',
          stepId: 's_err',
          workspacePath: ws,
          prompt: 'p',
          resumeSessionId: 'sess-existing-1',
          agent: {
            ...baseCodex,
            driver: 'custom-cli',
            command: process.execPath,
            argsTemplate: ['-e', `console.error(${JSON.stringify(stderrLine)}); process.exit(1);`],
          },
          onEvent: () => undefined,
        },
        parseStdoutLine: parseSafeCliJsonOrTextLine,
      });

    const authFail = await runWithStderr('401 Unauthorized: invalid API key');
    assert.equal(authFail.exitCode, 1);
    assert.equal(authFail.resumeFailed, false, '401 Unauthorized 不得误判为 resumeFailed');

    const modelFail = await runWithStderr("error: invalid model 'bad-model'");
    assert.equal(modelFail.exitCode, 1);
    assert.equal(modelFail.resumeFailed, false, 'invalid model 不得误判为 resumeFailed');

    const optionFail = await runWithStderr("error: unknown option '--resume'");
    assert.equal(optionFail.exitCode, 1);
    assert.equal(optionFail.resumeFailed, false, 'unknown option 不得误判为 resumeFailed');

    const sessionNotFound = await runWithStderr('Error: session not found');
    assert.equal(sessionNotFound.exitCode, 1);
    assert.equal(sessionNotFound.resumeFailed, true, '明确 session not found 应标记 resumeFailed=true');
  });
});

describe('可视化流水线编辑器 customSteps 与模板删除', () => {
  function setupCustomPipelineEngine() {
    const dataDir = createTempDir('agent-relay-custom-steps-data-');
    const workspace = createTempDir('agent-relay-custom-steps-ws-');
    const store = new ConfigStore({ dataDir, repoRoot: workspace });
    store.setCurrentWorkspace(workspace);
    const hubManager = new HubManager();
    const gitManager = new GitManager();
    const registry = new AdapterRegistry(hubManager, { simDelayMs: 5 });
    const orchestrator = new Orchestrator({
      store,
      hubManager,
      gitManager,
      registry,
      simCooldownMs: 5,
    });
    return { store, hubManager, orchestrator, registry, workspace };
  }

  it('传入 customSteps（删减为 2 步、自定义步骤名、不同模型与帽子）全自动跑通并反映自定义名', async () => {
    const { orchestrator, registry, workspace } = setupCustomPipelineEngine();
    const capturedExecutions: Array<{
      stepId: string;
      agentId: string;
      modelOverride?: string;
      roleId?: string;
    }> = [];
    const origExecute = registry.execute.bind(registry);
    registry.execute = async (ctx, simulated) => {
      capturedExecutions.push({
        stepId: ctx.stepId,
        agentId: ctx.agent.id,
        modelOverride: ctx.modelOverride,
        roleId: ctx.roleId,
      });
      return origExecute(ctx, simulated);
    };

    const started = await orchestrator.startRun({
      mode: 'pipeline',
      pipelineId: 'std-dev',
      prompt: '使用精简定制流水线完成后端接口与复审',
      workspacePath: workspace,
      simulationMode: true,
      customSteps: [
        {
          id: 'custom-impl',
          name: '后端实现',
          kind: 'handoff',
          agentId: 'claude',
          defaultRoleId: 'fullstack-coder',
          defaultModel: 'claude-sonnet-4-5',
          instruction: '实现后端接口并补齐基础校验',
        },
        {
          id: 'custom-review',
          name: '精简复审',
          kind: 'review',
          agentId: 'codex',
          partnerAgentId: 'claude',
          defaultRoleId: 'security-auditor',
          defaultModel: 'gpt-6.2-astra',
          maxRounds: 2,
          rejectTargetStepId: 'custom-impl',
          instruction: '严格复审后端实现安全性',
        },
      ],
    });

    const finished = await orchestrator.waitForRunCompletion(started.id);
    assert.ok(finished);
    assert.equal(finished.status, 'completed', finished.humanPrompt);
    assert.equal(finished.steps.length, 2);
    assert.equal(finished.steps[0].name, '后端实现');
    assert.equal(finished.steps[0].roleId, 'fullstack-coder');
    assert.equal(finished.steps[0].requestedModel, 'claude-sonnet-4-5');
    assert.equal(finished.steps[1].name, '精简复审');
    assert.equal(finished.steps[1].roleId, 'security-auditor');
    assert.equal(finished.steps[1].requestedModel, 'gpt-6.2-astra');
    assert.equal(finished.steps[0].round, 2);
    assert.equal(finished.steps[1].round, 2);

    assert.ok(
      capturedExecutions.some(
        (c) => c.agentId === 'claude' && c.modelOverride === 'claude-sonnet-4-5' && c.roleId === 'fullstack-coder',
      ),
    );
    assert.ok(
      capturedExecutions.some(
        (c) => c.agentId === 'codex' && c.modelOverride === 'gpt-6.2-astra' && c.roleId === 'security-auditor',
      ),
    );
  });

  it('删除 review 步骤原 rejectTargetStepId 目标步时自动安全回退打回上一棒不崩溃', async () => {
    const { orchestrator, workspace } = setupCustomPipelineEngine();

    const started = await orchestrator.startRun({
      mode: 'pipeline',
      pipelineId: 'std-dev',
      prompt: '验证删除打回目标步后的安全回退',
      workspacePath: workspace,
      simulationMode: true,
      customSteps: [
        {
          id: 'prep-work',
          name: '前置准备',
          kind: 'handoff',
          agentId: 'claude',
          instruction: '完成前置代码修改',
        },
        {
          id: 'review-step',
          name: '代码复审',
          kind: 'review',
          agentId: 'codex',
          partnerAgentId: 'claude',
          maxRounds: 2,
          rejectTargetStepId: 'deleted-implement-step',
          instruction: '审查代码修改',
        },
      ],
    });

    const finished = await orchestrator.waitForRunCompletion(started.id);
    assert.ok(finished);
    assert.equal(finished.status, 'completed', finished.humanPrompt);
    assert.equal(finished.steps.length, 2);
    // Round 1 review requests changes and safely bounces back to step 0 (prep-work), then round 2 passes
    assert.equal(finished.steps[0].round, 2);
    assert.equal(finished.steps[1].round, 2);
  });

  it('customSteps 为空数组时抛出清晰中文错误', async () => {
    const { orchestrator, workspace } = setupCustomPipelineEngine();

    await assert.rejects(
      () =>
        orchestrator.startRun({
          mode: 'pipeline',
          pipelineId: 'std-dev',
          prompt: '空步骤测试',
          workspacePath: workspace,
          simulationMode: true,
          customSteps: [],
        }),
      /步骤数量必须在 1 到 12 之间/,
    );
  });

  it('DELETE /api/pipelines/:id 仅允许删除自定义模板并拒绝删除内置模板', async (t) => {
    const dataDir = createTempDir('agent-relay-del-tpl-data-');
    const workspace = createTempDir('agent-relay-del-tpl-ws-');
    const appInstance = createServerApp({ dataDir, repoRoot: workspace });
    t.after(() => appInstance.close());

    await new Promise<void>((resolve) => {
      appInstance.server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = appInstance.server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const sessionRes = await fetch(`${baseUrl}/api/session`, {
      method: 'POST',
      headers: {
        'Sec-Fetch-Site': 'same-origin',
        'X-AgentRelay-Session': '1',
        Origin: baseUrl,
      },
    });
    assert.equal(sessionRes.status, 204);
    const cookie = sessionRes.headers.get('set-cookie')?.split(';')[0] ?? '';
    assert.ok(cookie);

    const createRes = await fetch(`${baseUrl}/api/pipelines`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        id: 'my-custom-tpl',
        name: '我的精简模板',
        description: '仅 1 步快跑',
        steps: [{ id: 's1', name: '快速执行', kind: 'handoff', agentId: 'claude', instruction: '' }],
      }),
    });
    assert.equal(createRes.status, 201);

    const delBuiltinRes = await fetch(`${baseUrl}/api/pipelines/std-dev`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    assert.equal(delBuiltinRes.status, 403);

    const delCustomRes = await fetch(`${baseUrl}/api/pipelines/my-custom-tpl`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    assert.equal(delCustomRes.status, 200);

    const listRes = await fetch(`${baseUrl}/api/pipelines`, { headers: { Cookie: cookie } });
    const list = (await listRes.json()) as Array<{ id: string }>;
    assert.equal(list.some((p) => p.id === 'my-custom-tpl'), false);
  });

  it('P1 回归：保存带真实 gateCommand 的模板并开跑暂停后删除模板，跨重启恢复仍真实执行门禁不跳过', async () => {
    const dataDir = createTempDir('agent-relay-p1-gate-data-');
    const workspace = createTempDir('agent-relay-p1-gate-ws-');
    const store1 = new ConfigStore({ dataDir, repoRoot: workspace });
    store1.setCurrentWorkspace(workspace);
    const hubManager = new HubManager();
    const gitManager = new GitManager();
    const registry1 = new AdapterRegistry(hubManager, { simDelayMs: 5 });

    let enterStep2!: () => void;
    const enteredStep2 = new Promise<void>((resolve) => {
      enterStep2 = resolve;
    });

    registry1.execute = async (ctx) => {
      const run = store1.getRun(ctx.runId);
      const curStep = run?.steps.find((s) => s.id === ctx.stepId);
      if (curStep?.stepDefId === 'step-gate') {
        enterStep2();
        await new Promise<void>((resolve) => {
          if (ctx.signal?.aborted) {
            resolve();
            return;
          }
          ctx.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
        return { output: '', exitCode: 1 };
      }
      return { output: '[INTENT: 完成前置准备]\n[DID: 已完成前置准备]\n[DONE]', exitCode: 0 };
    };

    const orchestrator1 = new Orchestrator({
      store: store1,
      hubManager,
      gitManager,
      registry: registry1,
      simCooldownMs: 0,
    });

    const failingGateCmd = `"${process.execPath}" -e "process.exit(1)"`;
    const template = store1.savePipeline({
      id: 'tpl-with-failing-gate',
      name: '带真实失败门禁的模板',
      description: '验证删除模板跨重启恢复后门禁仍执行',
      steps: [
        { id: 'step-prep', name: '前置准备', kind: 'handoff', agentId: 'claude', instruction: '完成前置工作' },
        {
          id: 'step-gate',
          name: '门禁验收',
          kind: 'handoff',
          agentId: 'codex',
          instruction: '完成代码并触发门禁',
          gateCommand: failingGateCmd,
        },
      ],
    });

    const started = await orchestrator1.startRun({
      mode: 'pipeline',
      pipelineId: template.id,
      prompt: '验证删除模板跨重启恢复门禁',
      workspacePath: workspace,
      simulationMode: false,
      autoApprove: true,
    });
    assert.equal(started.customSteps?.length, 2);
    assert.equal(started.customSteps?.[1].gateCommand, failingGateCmd);

    await enteredStep2;
    const paused = await orchestrator1.pauseRun(started.id);
    assert.equal(paused.status, 'paused');
    assert.equal(paused.currentStepIndex, 1);

    // 删除该模板，然后重建 ConfigStore 与 Orchestrator 模拟跨重启
    store1.deletePipeline(template.id);
    assert.equal(store1.getPipeline(template.id), undefined);

    const store2 = new ConfigStore({ dataDir, repoRoot: workspace });
    assert.equal(store2.getPipeline(template.id), undefined);
    const registry2 = new AdapterRegistry(hubManager, { simDelayMs: 5 });
    registry2.execute = async () => ({
      output: '[INTENT: 完成实现]\n[DID: 已完成实现并提交门禁]\n[DONE]',
      exitCode: 0,
    });
    const orchestrator2 = new Orchestrator({
      store: store2,
      hubManager,
      gitManager,
      registry: registry2,
      simCooldownMs: 0,
    });

    await orchestrator2.resumeRun(started.id, { action: 'approve' });
    const afterGate = await orchestrator2.waitForRunCompletion(started.id);
    assert.ok(afterGate);
    assert.equal(afterGate.status, 'waiting_human', '门禁失败必须停在 waiting_human，绝不能因模板已删而跳过门禁');
    assert.equal(afterGate.steps[1].status, 'waiting_human');
    assert.match(afterGate.humanPrompt ?? '', /门禁命令.*失败/);
  });
});

describe('Antigravity 桌面待命启动', () => {
  it('验证控制台会话、工作区和模型标签，优先复用已登记的桌面端', async (t) => {
    const workspace = createTempDir('agent-relay-standby-launch-ws-');
    const otherWorkspace = createTempDir('agent-relay-standby-launch-other-');
    const dataDir = createTempDir('agent-relay-standby-launch-data-');
    const instance = createServerApp({ repoRoot: workspace, dataDir });
    t.after(() => instance.close());
    await new Promise<void>((resolve) => instance.server.listen(0, '127.0.0.1', resolve));
    const address = instance.server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = 'http://127.0.0.1:' + address.port;
    const route = baseUrl + '/api/agents/antigravity/desktop-standby';

    assert.equal((await fetch(route, { method: 'POST' })).status, 401);
    const session = await fetch(baseUrl + '/api/session', {
      method: 'POST',
      headers: { 'Sec-Fetch-Site': 'same-origin', 'X-AgentRelay-Session': '1', Origin: baseUrl },
    });
    const cookie = session.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie);
    const prepare = (body: object) => fetch(route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(body),
    });
    assert.equal((await prepare({ workspacePath: otherWorkspace })).status, 403);
    assert.equal((await prepare({ workspacePath: workspace, modelTag: 'bad tag' })).status, 400);

    instance.store.updateAgent('antigravity', { enabled: false });
    assert.equal((await prepare({ workspacePath: workspace })).status, 409);
    instance.store.updateAgent('antigravity', { enabled: true, mode: 'real', driver: 'standby-bridge' });

    const registeredWorkspace = fs.realpathSync.native(workspace);
    const stopWorker = new AbortController();
    const waiting = instance.registry.standby.wait({
      workerId: 'desktop-standby-launch-test',
      agentId: 'antigravity',
      workspacePath: registeredWorkspace,
      modelTag: 'neon',
    }, 20_000, stopWorker.signal);
    try {
      const result = await prepare({ workspacePath: workspace, modelTag: 'neon' });
      assert.equal(result.status, 200);
      assert.deepEqual(await result.json(), { status: 'online', workspacePath: registeredWorkspace, modelTag: 'neon' });
    } finally {
      stopWorker.abort();
      await waiting;
    }
  });
});

describe('智能随窗关机与一键关闭服务', () => {
  async function startTestServer(options: {
    autoExitOnClose?: boolean;
    idleExitGraceMs?: number;
    initialConnectGraceMs?: number;
    consoleHeartbeatMs?: number;
    onShutdownRequested?: () => void;
    simDelayMs?: number;
    simCooldownMs?: number;
  }) {
    const dataDir = createTempDir('agent-relay-shutdown-data-');
    const workspace = createTempDir('agent-relay-shutdown-ws-');
    const appInstance = createServerApp({
      dataDir,
      repoRoot: workspace,
      ...options,
    });
    await new Promise<void>((resolve) => {
      appInstance.server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = appInstance.server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const wsUrl = `ws://127.0.0.1:${addr.port}/ws`;
    return { appInstance, baseUrl, wsUrl, workspace };
  }

  async function obtainSessionCookie(baseUrl: string): Promise<string> {
    const res = await fetch(`${baseUrl}/api/session`, {
      method: 'POST',
      headers: {
        'Sec-Fetch-Site': 'same-origin',
        'X-AgentRelay-Session': '1',
        Origin: baseUrl,
      },
    });
    assert.equal(res.status, 204);
    const cookie = res.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie);
    return cookie;
  }

  async function connectWsClient(baseUrl: string, wsUrl: string, cookie: string, autoPong = true): Promise<WebSocket> {
    const ws = new WebSocket(wsUrl, { autoPong, headers: { Origin: baseUrl, Cookie: cookie } });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return ws;
  }

  it('清理失联页面并在最后一个正常页面关闭后释放端口', { timeout: 5000 }, async (t) => {
    const { appInstance, baseUrl, wsUrl } = await startTestServer({
      autoExitOnClose: true,
      consoleHeartbeatMs: 100,
      idleExitGraceMs: 40,
      initialConnectGraceMs: 1000,
    });
    t.after(() => appInstance.close());
    const cookie = await obtainSessionCookie(baseUrl);
    const healthy = await connectWsClient(baseUrl, wsUrl, cookie);
    const stale = await connectWsClient(baseUrl, wsUrl, cookie, false);
    const staleClosed = new Promise<void>((resolve) => stale.once('close', () => resolve()));
    const serverClosed = new Promise<void>((resolve) => appInstance.server.once('close', () => resolve()));
    const healthCheck = await fetch(baseUrl + '/api/health');
    assert.equal(healthCheck.headers.get('x-agentrelay-auto-exit'), '1');

    await staleClosed;
    assert.equal(healthy.readyState, WebSocket.OPEN);
    assert.equal(appInstance.server.listening, true);
    healthy.close();
    await serverClosed;
    assert.equal(appInstance.server.listening, false);
  });

  it('POST /api/shutdown 未授权返回 401，授权后返回 202 并触发 onShutdownRequested', async (t) => {
    let shutdownCalls = 0;
    let resolveShutdown!: () => void;
    const shutdownPromise = new Promise<void>((resolve) => {
      resolveShutdown = resolve;
    });

    const { appInstance, baseUrl } = await startTestServer({
      onShutdownRequested: () => {
        shutdownCalls += 1;
        resolveShutdown();
      },
    });
    t.after(() => appInstance.close());

    const unauthorized = await fetch(`${baseUrl}/api/shutdown`, { method: 'POST' });
    assert.equal(unauthorized.status, 401);
    assert.equal(shutdownCalls, 0);

    const cookie = await obtainSessionCookie(baseUrl);
    const authorized = await fetch(`${baseUrl}/api/shutdown`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    assert.equal(authorized.status, 202);
    const payload = (await authorized.json()) as {
      ok: boolean;
      shuttingDown: boolean;
      hadActiveRuns: boolean;
    };
    assert.equal(payload.ok, true);
    assert.equal(payload.shuttingDown, true);
    assert.equal(payload.hadActiveRuns, false);

    await shutdownPromise;
    assert.equal(shutdownCalls, 1);
  });

  it('autoExitOnClose: 无活跃任务时 WS 断开后触发关机', async (t) => {
    let shutdownCalls = 0;
    let resolveShutdown!: () => void;
    const shutdownPromise = new Promise<void>((resolve) => {
      resolveShutdown = resolve;
    });

    const { appInstance, baseUrl, wsUrl } = await startTestServer({
      autoExitOnClose: true,
      idleExitGraceMs: 80,
      initialConnectGraceMs: 5000,
      onShutdownRequested: () => {
        shutdownCalls += 1;
        resolveShutdown();
      },
    });
    t.after(() => appInstance.close());

    const cookie = await obtainSessionCookie(baseUrl);
    const ws = await connectWsClient(baseUrl, wsUrl, cookie);
    assert.equal(shutdownCalls, 0);

    await new Promise<void>((resolve) => {
      ws.once('close', () => resolve());
      ws.close();
    });

    await shutdownPromise;
    assert.equal(shutdownCalls, 1);
  });

  it('autoExitOnClose: 宽限期内重新连接 WS（模拟 F5 刷新）取消关机不误杀', async (t) => {
    let shutdownCalls = 0;
    let resolveShutdown!: () => void;
    const shutdownPromise = new Promise<void>((resolve) => {
      resolveShutdown = resolve;
    });

    const { appInstance, baseUrl, wsUrl } = await startTestServer({
      autoExitOnClose: true,
      idleExitGraceMs: 140,
      initialConnectGraceMs: 5000,
      onShutdownRequested: () => {
        shutdownCalls += 1;
        resolveShutdown();
      },
    });
    t.after(() => appInstance.close());

    const cookie = await obtainSessionCookie(baseUrl);
    const ws1 = await connectWsClient(baseUrl, wsUrl, cookie);

    await new Promise<void>((resolve) => {
      ws1.once('close', () => resolve());
      ws1.close();
    });

    await delay(30);
    const ws2 = await connectWsClient(baseUrl, wsUrl, cookie);
    await delay(220);
    assert.equal(shutdownCalls, 0, 'F5 重连后绝不能在宽限期到期时误杀服务');

    await new Promise<void>((resolve) => {
      ws2.once('close', () => resolve());
      ws2.close();
    });
    await shutdownPromise;
    assert.equal(shutdownCalls, 1);
  });

  it('autoExitOnClose: 有活跃运行中任务时 WS 断开不立即关机，任务结束后才触发关机', async (t) => {
    let shutdownCalls = 0;
    let resolveShutdown!: () => void;
    const shutdownPromise = new Promise<void>((resolve) => {
      resolveShutdown = resolve;
    });

    const { appInstance, baseUrl, wsUrl, workspace } = await startTestServer({
      autoExitOnClose: true,
      idleExitGraceMs: 80,
      initialConnectGraceMs: 5000,
      simCooldownMs: 0,
      simDelayMs: 5,
      onShutdownRequested: () => {
        shutdownCalls += 1;
        resolveShutdown();
      },
    });
    t.after(() => appInstance.close());

    let releaseTurn!: () => void;
    const turnGate = new Promise<void>((resolve) => {
      releaseTurn = resolve;
    });
    let enterTurn!: () => void;
    const enteredTurn = new Promise<void>((resolve) => {
      enterTurn = resolve;
    });

    appInstance.registry.execute = async () => {
      enterTurn();
      await turnGate;
      return { output: '[INTENT: 完成测试]\n[DID: 已完成]\n[DONE]', summary: '完成', exitCode: 0 };
    };

    const cookie = await obtainSessionCookie(baseUrl);
    const ws = await connectWsClient(baseUrl, wsUrl, cookie);

    const run = await appInstance.orchestrator.startRun({
      mode: 'pipeline',
      pipelineId: 'std-dev',
      prompt: '验证运行中任务不断线误杀',
      workspacePath: workspace,
      simulationMode: false,
      customSteps: [
        { id: 'only-step', name: '执行步骤', kind: 'handoff', agentId: 'claude', instruction: '执行' },
      ],
    });
    await enteredTurn;
    assert.equal(appInstance.orchestrator.hasActiveRuns(), true);

    await new Promise<void>((resolve) => {
      ws.once('close', () => resolve());
      ws.close();
    });

    await delay(240);
    assert.equal(shutdownCalls, 0, '存在活跃运行中任务时断开 WS 绝不能误杀服务');

    releaseTurn();
    const completed = await appInstance.orchestrator.waitForRunCompletion(run.id);
    assert.equal(completed?.status, 'completed');
    assert.equal(appInstance.orchestrator.hasActiveRuns(), false);

    await shutdownPromise;
    assert.equal(shutdownCalls, 1);
  });

  it('P2 回归：处于 waiting_human 的任务不阻塞随窗关机（hasActiveRuns === false）', async (t) => {
    let shutdownCalls = 0;
    let resolveShutdown!: () => void;
    const shutdownPromise = new Promise<void>((resolve) => {
      resolveShutdown = resolve;
    });

    const { appInstance, baseUrl, wsUrl, workspace } = await startTestServer({
      autoExitOnClose: true,
      idleExitGraceMs: 80,
      initialConnectGraceMs: 5000,
      simCooldownMs: 0,
      simDelayMs: 5,
      onShutdownRequested: () => {
        shutdownCalls += 1;
        resolveShutdown();
      },
    });
    t.after(() => appInstance.close());

    const cookie = await obtainSessionCookie(baseUrl);
    const ws = await connectWsClient(baseUrl, wsUrl, cookie);

    const run = await appInstance.orchestrator.startRun({
      mode: 'dynamic',
      entryAgentId: 'antigravity',
      prompt: '触发等待人工审批 [SIM_NEED_HUMAN]',
      workspacePath: workspace,
      simulationMode: true,
    });

    const waiting = await appInstance.orchestrator.waitForRunCompletion(run.id);
    assert.equal(waiting?.status, 'waiting_human');
    assert.equal(
      appInstance.orchestrator.hasActiveRuns(),
      false,
      'waiting_human 任务的执行循环已结束，不应被视作活跃任务阻塞随窗关机',
    );

    await new Promise<void>((resolve) => {
      ws.once('close', () => resolve());
      ws.close();
    });

    await shutdownPromise;
    assert.equal(shutdownCalls, 1);
  });
});

describe('Antigravity CLI (agy) 适配器与参数构建', () => {
  it('supportsModelSelection 支持 antigravity-cli，且 buildCliArgs 正确注入 --model 与 --conversation', () => {
    const baseAgent = {
      id: 'antigravity',
      name: 'Antigravity',
      role: '架构师',
      description: '',
      driver: 'antigravity-cli' as const,
      builtin: true,
      enabled: true,
      color: '#38bdf8',
      badge: 'AGY',
      command: 'agy',
      argsTemplate: ['-p', '{{prompt}}', '--output-format', 'stream-json', '--model', 'old-model', '--continue'],
      cooldownMs: 1000,
      timeoutMs: 60000,
      systemPrompt: '',
      mode: 'real' as const,
    };

    assert.equal(supportsModelSelection(baseAgent), true);

    const fresh = buildCliArgs(baseAgent, 'hello prompt', 'E:\\ws', 'gemini-4-hydrogen-high');
    assert.equal(fresh.passPromptViaStdin, false);
    assert.deepEqual(fresh.args, [
      '-p',
      'hello prompt',
      '--output-format',
      'stream-json',
      '--continue',
      '--model',
      'gemini-4-hydrogen-high',
    ]);

    const resumed = buildCliArgs(baseAgent, 'follow up', 'E:\\ws', 'gemini-4-neon-high', 'conv-uuid-123');
    assert.equal(resumed.passPromptViaStdin, false);
    assert.deepEqual(resumed.args, [
      '--conversation',
      'conv-uuid-123',
      '-p',
      'follow up',
      '--output-format',
      'stream-json',
      '--model',
      'gemini-4-neon-high',
    ]);
  });

  it('parseAntigravityCliLine 精准解析 stream-json / json，丢弃 thinking 且不重复输出 text_delta', () => {
    const initLine = JSON.stringify({
      event: 'init',
      conversation_id: '781fbf56-1038-429b-91e9-9f6923284d05',
      init: { cwd: 'E:\\ws', model: 'gemini-4-hydrogen-high', permission_mode: 'request-review' },
    });
    assert.equal(extractSessionIdFromLine(initLine), '781fbf56-1038-429b-91e9-9f6923284d05');
    assert.deepEqual(parseAntigravityCliLine(initLine), {
      type: 'status',
      text: 'Antigravity 会话已建立 (781fbf56-103…)',
      isFinalChunk: false,
      actualModel: 'gemini-4-hydrogen-high',
    });

    // Drop thinking / reasoning steps and incremental text_delta
    assert.equal(
      parseAntigravityCliLine(
        JSON.stringify({ event: 'step_update', step_update: { step_type: 'thinking', text_delta: 'secret' } }),
      ),
      null,
    );
    assert.equal(
      parseAntigravityCliLine(
        JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: 'HELLO' } }),
      ),
      null,
    );

    // Tool & file edit events
    assert.deepEqual(
      parseAntigravityCliLine(
        JSON.stringify({
          event: 'step_update',
          step_update: {
            state: 'DONE',
            step_type: 'tool',
            tool_name: 'write_to_file',
            tool_info: { parameters: { TargetFile: 'src/app.ts' } },
          },
        }),
      ),
      { type: 'file_changed', text: '修改文件: src/app.ts', isFinalChunk: false },
    );
    assert.deepEqual(
      parseAntigravityCliLine(
        JSON.stringify({
          event: 'step_update',
          step_update: {
            state: 'DONE',
            step_type: 'tool',
            tool_name: 'run_command',
            tool_info: { parameters: { CommandLine: 'npm test' } },
          },
        }),
      ),
      { type: 'tool_call', text: '执行命令: npm test', isFinalChunk: false },
    );

    // Terminal result (stream-json & json)
    const resultLine = JSON.stringify({
      event: 'result',
      result: {
        conversation_id: '781fbf56-1038-429b-91e9-9f6923284d05',
        status: 'SUCCESS',
        response: '[DID: 完成验证]\n[DONE]\n',
      },
    });
    assert.equal(extractSessionIdFromLine(resultLine), '781fbf56-1038-429b-91e9-9f6923284d05');
    assert.deepEqual(parseAntigravityCliLine(resultLine), {
      type: 'message',
      text: '[DID: 完成验证]\n[DONE]',
      isFinalChunk: true,
      usage: undefined,
      usageEventKey: 'agy:result:781fbf56-1038-429b-91e9-9f6923284d05:1',
      isTerminalReceipt: true,
    });

    const errorEnvelope = JSON.stringify({
      conversation_id: '',
      status: 'ERROR',
      response: '',
      error: 'invalid model selection',
    });
    assert.deepEqual(parseAntigravityCliLine(errorEnvelope), {
      type: 'error',
      text: 'invalid model selection',
      isFinalChunk: false,
      usage: undefined,
      usageEventKey: 'agy:result:single:1',
      isTerminalReceipt: true,
    });
  });
});

describe('Item 1: 运行调用回合、底层重连与任务级用量统计', () => {
  it('mock CLI 返回 hello 并产生 49+ 条日志与多次重连时，归属同 1 个 Agent 回合并可单独查看重连和日志', async () => {
    const dataDir = createTempDir('agent-relay-item1-data-');
    const workspace = createTempDir('agent-relay-item1-ws-');
    const mockScript = path.join(workspace, 'mock-codex-49.cjs');
    fs.writeFileSync(
      mockScript,
      [
        "console.log(JSON.stringify({ type: 'thread.started', thread_id: 'thr_item1_001', model: 'gpt-6.2-sol' }));",
        "for (let i = 1; i <= 45; i++) console.error('verbose diagnostic line #' + i);",
        "console.error('stream disconnected, reconnecting attempt 1/3');",
        "console.error('reconnecting attempt 2/3 succeeded');",
        "console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '[INTENT: 简单测试]\\n[DID: 返回 hello]\\nhello\\n[DONE]' } }));",
        // Emit duplicate turn.completed events to verify deduplication (counted only once!)
        "const doneEvt = { type: 'turn.completed', turn_id: 'turn_dup_1', usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 50 } };",
        "console.log(JSON.stringify(doneEvt));",
        "console.log(JSON.stringify(doneEvt));",
      ].join('\n'),
      'utf8',
    );

    const store = new ConfigStore({ dataDir, repoRoot: workspace });
    store.setCurrentWorkspace(workspace);
    store.updateAgent('codex', {
      driver: 'codex-cli',
      command: process.execPath,
      argsTemplate: [mockScript],
      cooldownMs: 0,
      mode: 'real',
    });
    const hubManager = new HubManager();
    const gitManager = new GitManager();
    const registry = new AdapterRegistry(hubManager, { simDelayMs: 5 });
    const orchestrator = new Orchestrator({ store, hubManager, gitManager, registry, simCooldownMs: 0 });

    const run = await orchestrator.startRun({
      mode: 'pipeline',
      prompt: '回复 hello',
      workspacePath: workspace,
      simulationMode: false,
      customSteps: [
        { id: 'hello-step', name: 'Hello 测试', kind: 'handoff', agentId: 'codex', instruction: 'reply hello' },
      ],
    });

    const completed = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(completed?.status, 'completed');
    assert.equal(completed?.telemetrySummary?.realTurnCount, 1, '49 条日志和 2 次重连必须归属同 1 个真实回合');
    assert.equal(completed?.telemetrySummary?.reconnectCount, 2, '应准确统计 2 次底层重连');
    assert.ok((completed?.telemetrySummary?.logEventCount ?? 0) >= 49, '原始日志数应 >= 49');
    assert.equal(completed?.turns?.length, 1);
    const turnId = completed?.turns?.[0].id;
    assert.ok(turnId);

    // Duplicate turn.completed must be counted ONCE, and cached_input_tokens (800) must NOT be double-counted into totalTokens!
    assert.equal(completed?.telemetrySummary?.usage.coverage, 'complete');
    assert.equal(completed?.telemetrySummary?.usage.inputTokens, 1000);
    assert.equal(completed?.telemetrySummary?.usage.cachedInputTokens, 800);
    assert.equal(completed?.telemetrySummary?.usage.outputTokens, 50);
    assert.equal(completed?.telemetrySummary?.usage.totalTokens, 1050);

    // All reconnect events in the event log carry the original turnId
    const page = store.getRunEventPage(run.id, 200);
    const reconnectEvts = (page?.events ?? []).filter((e) => e.type === 'reconnect');
    assert.equal(reconnectEvts.length, 2);
    assert.ok(reconnectEvts.every((e) => e.turnId === turnId));
  });

  it('用量汇总准确区分完整统计、部分统计、缺少数据、演练与历史记录，且缓存输入不重复累加', () => {
    const parsedCodex = parseCodexCliLine(
      JSON.stringify({
        type: 'turn.completed',
        turn_id: 't1',
        usage: { input_tokens: 24763, cached_input_tokens: 24448, output_tokens: 122 },
      }),
    );
    assert.equal(parsedCodex?.usage?.inputTokens, 24763);
    assert.equal(parsedCodex?.usage?.cachedInputTokens, 24448);
    assert.equal(parsedCodex?.usage?.outputTokens, 122);
    assert.equal(parsedCodex?.usage?.totalTokens, 24885, 'totalTokens = input + output，不能重复累加 cached_input_tokens');

    // Anthropic separate cache_read_input_tokens normalization
    const claudeNorm = normalizeTokenUsage({
      inputTokens: 200,
      cachedInputTokens: 800,
      outputTokens: 100,
      cachedInputSeparate: true,
    });
    assert.equal(claudeNorm?.inputTokens, 1000);
    assert.equal(claudeNorm?.cachedInputTokens, 800);
    assert.equal(claudeNorm?.totalTokens, 1100);

    // Partial coverage (1 turn has usage, 1 turn missing usage)
    const partialSummary = computeRunTelemetrySummary({
      simulationMode: false,
      events: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: 'completed',
      turns: [
        {
          id: 't1', runId: 'r1', stepId: 's1', stepDefId: 's1', round: 1, agentId: 'codex', role: 'primary',
          driver: 'codex-cli', status: 'completed', startedAt: '', reconnectCount: 0, logEventCount: 5, durationMs: 1200,
          usage: { inputTokens: 500, cachedInputTokens: 300, outputTokens: 100, totalTokens: 600, cachedInputSemantics: 'included_in_input' },
        },
        {
          id: 't2', runId: 'r1', stepId: 's2', stepDefId: 's2', round: 1, agentId: 'deepseek', role: 'primary',
          driver: 'deepseek-cli', status: 'completed', startedAt: '', reconnectCount: 1, logEventCount: 3, durationMs: 800,
        },
      ],
    });
    assert.equal(partialSummary.usage.coverage, 'partial');
    assert.equal(partialSummary.usage.turnsWithUsage, 1);
    assert.equal(partialSummary.usage.totalTurns, 2);
    assert.equal(partialSummary.usage.totalTokens, 600);
    assert.equal(partialSummary.totalDurationMs, 2000);

    // Historical pre-upgrade record (no turns array)
    const historicalSummary = computeRunTelemetrySummary({
      simulationMode: false,
      events: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:01:00.000Z',
      status: 'completed',
    });
    assert.equal(historicalSummary.usage.coverage, 'historical');
  });

  it('断线且缺少终态回执时保留「结果未知」与已有日志，并沿用人工恢复规则', async () => {
    const dataDir = createTempDir('agent-relay-disconnect-data-');
    const workspace = createTempDir('agent-relay-disconnect-ws-');
    const mockScript = path.join(workspace, 'mock-disconnect.cjs');
    fs.writeFileSync(
      mockScript,
      [
        "console.log(JSON.stringify({ type: 'thread.started', thread_id: 'thr_drop_1' }));",
        "console.error('reconnecting attempt 1...');",
        "console.error('stream disconnected unexpectedly: ECONNRESET');",
        'process.exit(1);',
      ].join('\n'),
      'utf8',
    );

    const store = new ConfigStore({ dataDir, repoRoot: workspace });
    store.setCurrentWorkspace(workspace);
    store.updateAgent('codex', {
      driver: 'codex-cli',
      command: process.execPath,
      argsTemplate: [mockScript],
      cooldownMs: 0,
      mode: 'real',
    });
    const hubManager = new HubManager();
    const gitManager = new GitManager();
    const registry = new AdapterRegistry(hubManager, { simDelayMs: 5 });
    const orchestrator = new Orchestrator({ store, hubManager, gitManager, registry, simCooldownMs: 0 });

    const run = await orchestrator.startRun({
      mode: 'pipeline',
      prompt: '测试断线无回执',
      workspacePath: workspace,
      simulationMode: false,
      customSteps: [
        { id: 'drop-step', name: '断线步骤', kind: 'handoff', agentId: 'codex', instruction: 'do work' },
      ],
    });
    const paused = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(paused?.status, 'waiting_human');
    assert.equal(paused?.steps[0].outcomeUnknown, true);
    assert.equal(paused?.turns?.[0].status, 'unknown');
    assert.equal(paused?.turns?.[0].missingTerminalReceipt, true);
    assert.ok((paused?.turns?.[0].reconnectCount ?? 0) >= 1);
    assert.match(paused?.humanPrompt ?? '', /结果未知/);
  });
});

describe('Item 2: 审查与门禁可追溯验收证据', () => {
  it('模型自述「测试通过」但门禁返回非零时阻塞下游；修复后新轮次门禁通过再交棒，且保留前轮失败证据与完整原文', async () => {
    const dataDir = createTempDir('agent-relay-item2-data-');
    const workspace = createTempDir('agent-relay-item2-ws-');
    const flagFile = path.join(workspace, 'gate-pass.flag');
    const gateScript = path.join(workspace, 'check-gate.cjs');
    fs.writeFileSync(
      gateScript,
      [
        "const fs = require('node:fs');",
        `if (fs.existsSync(${JSON.stringify(flagFile)})) { console.log('ALL_OK'); process.exit(0); }`,
        "console.error('ASSERTION_FAILED in test suite');",
        'process.exit(2);',
      ].join('\n'),
      'utf8',
    );

    const store = new ConfigStore({ dataDir, repoRoot: workspace });
    store.setCurrentWorkspace(workspace);
    const hubManager = new HubManager();
    const gitManager = new GitManager();
    const registry = new AdapterRegistry(hubManager, { simDelayMs: 5 });
    const orchestrator = new Orchestrator({ store, hubManager, gitManager, registry, simCooldownMs: 0 });

    let step1Calls = 0;
    let step2SawHandoff = '';
    registry.execute = async (ctx) => {
      if (ctx.stepId === ctx.runId) {
        return { output: '[DONE]', exitCode: 0 };
      }
      if (ctx.agent.id === 'claude') {
        step1Calls += 1;
        ctx.onEvent({
          runId: ctx.runId,
          stepId: ctx.stepId,
          agentId: ctx.agent.id,
          type: 'file_changed',
          content: '修改文件: src/feature.ts',
          meta: { filePath: 'src/feature.ts' },
        });
        if (step1Calls === 1) {
          return {
            output: '[INTENT: 完成功能]\n[DID: 修改 src/feature.ts，全部测试通过]\n本地测试通过，可直接交付。ROUND1_SECRET_MARKER\n[DONE]',
            exitCode: 0,
          };
        }
        return {
          output: '[INTENT: 修复失败单测]\n[DID: 修复 src/feature.ts 断言]\n已修复单测问题。ROUND2_FINAL_MARKER\n[DONE]',
          exitCode: 0,
        };
      }
      step2SawHandoff = ctx.prompt;
      return { output: '[INTENT: 下游验收]\n[DID: 已收到完整交接]\n[DONE]', exitCode: 0 };
    };

    const run = await orchestrator.startRun({
      mode: 'pipeline',
      prompt: '验证门禁证据与返工闭环',
      workspacePath: workspace,
      simulationMode: false,
      customSteps: [
        {
          id: 'impl',
          name: '编码与门禁',
          kind: 'handoff',
          agentId: 'claude',
          instruction: '实现功能',
          gateCommand: `"${process.execPath}" "${gateScript}"`,
          acceptance: { requireGatePass: true },
        },
        {
          id: 'downstream',
          name: '下游步骤',
          kind: 'handoff',
          agentId: 'codex',
          instruction: '继续处理',
        },
      ],
    });

    const waiting = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(waiting?.status, 'waiting_human');
    const step1Fail = waiting?.steps[0];
    const step2Wait = waiting?.steps[1];
    assert.equal(step2Wait?.status, 'pending', '门禁失败时下游必须保持等待');
    assert.equal(step1Fail?.latestGateStatus, 'failed');
    assert.equal(step1Fail?.latestGateExitCode, 2);
    assert.equal(step1Fail?.acceptanceStatus, 'unsatisfied');

    const r1SelfReports = (step1Fail?.evidences ?? []).filter((e) => e.round === 1 && e.source === 'model_self_report');
    const r1GateEvs = (step1Fail?.evidences ?? []).filter((e) => e.round === 1 && e.source === 'gate_command');
    assert.ok(r1SelfReports.length >= 1, '模型回复中的“测试通过”必须显式标为模型自述');
    assert.equal(r1SelfReports[0].verdict, 'claimed');
    assert.equal(r1GateEvs.length, 1);
    assert.equal(r1GateEvs[0].verdict, 'failed');
    assert.equal(r1GateEvs[0].exitCode, 2);
    assert.ok(r1GateEvs[0].changedFiles?.includes('src/feature.ts'));
    assert.ok(r1GateEvs[0].handoffFilePath, '失败轮次也必须保留完整交接原文链接');
    const r1Verbatim = hubManager.readHubFile(workspace, r1GateEvs[0].handoffFilePath!);
    assert.match(r1Verbatim, /ROUND1_SECRET_MARKER/);

    // Fix test and re-run step 1 -> Round 2 gate passes and auto-hands off to step 2
    fs.writeFileSync(flagFile, 'ok', 'utf8');
    await orchestrator.resumeRun(run.id, { action: 'inject', feedback: '已修复测试，请复跑门禁' });
    const completed = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(completed?.status, 'completed');
    assert.equal(completed?.steps[0].status, 'completed');
    assert.equal(completed?.steps[1].status, 'completed');
    assert.equal(completed?.steps[0].latestGateStatus, 'passed');
    assert.equal(completed?.steps[0].latestGateExitCode, 0);
    assert.equal(completed?.steps[0].acceptanceStatus, 'satisfied');

    const allEvs = completed?.steps[0].evidences ?? [];
    assert.ok(allEvs.some((e) => e.round === 1 && e.source === 'gate_command' && e.verdict === 'failed' && e.exitCode === 2), '必须可追溯前一次失败证据');
    assert.ok(allEvs.some((e) => e.round === 2 && e.source === 'gate_command' && e.verdict === 'passed' && e.exitCode === 0), '新轮次通过证据必须关联到 Round 2');
    assert.match(step2SawHandoff, /ROUND2_FINAL_MARKER/);
  });

  it('门禁超时、测试未运行分别准确展示，且单 Agent 轻任务无需门禁即可跑通', async () => {
    const dataDir = createTempDir('agent-relay-item2-states-data-');
    const workspace = createTempDir('agent-relay-item2-states-ws-');
    const slowGate = path.join(workspace, 'slow-gate.cjs');
    fs.writeFileSync(slowGate, 'setTimeout(() => {}, 5000);', 'utf8');

    const store = new ConfigStore({ dataDir, repoRoot: workspace });
    store.setCurrentWorkspace(workspace);
    const hubManager = new HubManager();
    const gitManager = new GitManager();
    const registry = new AdapterRegistry(hubManager, { simDelayMs: 5 });
    const orchestrator = new Orchestrator({ store, hubManager, gitManager, registry, simCooldownMs: 0 });

    // 1. Timeout gate
    registry.execute = async () => ({ output: '[DONE]', exitCode: 0 });
    const timeoutRun = await orchestrator.startRun({
      mode: 'pipeline',
      prompt: '验证门禁超时',
      workspacePath: workspace,
      simulationMode: false,
      customSteps: [
        {
          id: 't-step',
          name: '超时门禁步',
          kind: 'handoff',
          agentId: 'codex',
          instruction: 'run',
          gateCommand: `"${process.execPath}" "${slowGate}"`,
          gateTimeoutMs: 200,
        },
      ],
    });
    const timeoutPaused = await orchestrator.waitForRunCompletion(timeoutRun.id);
    assert.equal(timeoutPaused?.status, 'waiting_human');
    assert.equal(timeoutPaused?.steps[0].latestGateStatus, 'timeout');
    assert.ok(timeoutPaused?.steps[0].evidences?.some((e) => e.source === 'gate_command' && e.verdict === 'timeout'));

    // 2. Gate not_run when model omits [DONE]
    registry.execute = async () => ({ output: '尚未完成，忘记加标签', exitCode: 0 });
    const notRun = await orchestrator.startRun({
      mode: 'pipeline',
      prompt: '验证测试未运行',
      workspacePath: workspace,
      simulationMode: false,
      customSteps: [
        {
          id: 'nr-step',
          name: '未运行门禁步',
          kind: 'handoff',
          agentId: 'codex',
          instruction: 'run',
          gateCommand: 'echo ok',
        },
      ],
    });
    const notRunPaused = await orchestrator.waitForRunCompletion(notRun.id);
    assert.equal(notRunPaused?.status, 'waiting_human');
    assert.equal(notRunPaused?.steps[0].latestGateStatus, 'not_run');
    assert.ok(notRunPaused?.steps[0].evidences?.some((e) => e.source === 'gate_command' && e.verdict === 'not_run'));

    // 3. Single-agent light task without gate completes cleanly
    registry.execute = async () => ({ output: '轻任务回答 hello [DONE]', exitCode: 0 });
    const lightRun = await orchestrator.startRun({
      mode: 'pipeline',
      prompt: '轻任务验收输出',
      workspacePath: workspace,
      simulationMode: false,
      customSteps: [
        { id: 'light', name: '单步轻任务', kind: 'handoff', agentId: 'codex', instruction: 'reply' },
      ],
    });
    const lightDone = await orchestrator.waitForRunCompletion(lightRun.id);
    assert.equal(lightDone?.status, 'completed');
    assert.equal(lightDone?.steps[0].acceptanceStatus, 'not_configured');
  });
});

describe('Item 3: 发车前预检与三态就绪校验', () => {
  it('停用两个 Agent 后，仅依赖剩余 Agent 的流水线可跑，依赖停用 Agent 的必需步骤在发车前阻塞', async () => {
    const dataDir = createTempDir('agent-relay-item3-disable-data-');
    const workspace = createTempDir('agent-relay-item3-disable-ws-');
    const okCli = path.join(workspace, 'mock-ok-cli.cjs');
    fs.writeFileSync(
      okCli,
      [
        "if (process.argv.includes('--version')) { console.log('mock-cli 1.0.0'); process.exit(0); }",
        "console.log('[DID: 已完成] [DONE]');",
      ].join('\n'),
      'utf8',
    );
    // Wrapper .cmd on Windows or node script: use process.execPath directly so resolveCommandPath finds it!
    const store = new ConfigStore({ dataDir, repoRoot: workspace });
    store.setCurrentWorkspace(workspace);
    store.updateAgent('antigravity', { enabled: true, command: process.execPath, argsTemplate: [okCli], cooldownMs: 0, mode: 'real' });
    store.updateAgent('codex', { enabled: true, command: process.execPath, argsTemplate: [okCli], cooldownMs: 0, mode: 'real' });
    store.updateAgent('claude', { enabled: false });
    store.updateAgent('deepseek', { enabled: false });

    const hubManager = new HubManager();
    const gitManager = new GitManager();
    const registry = new AdapterRegistry(hubManager, { simDelayMs: 5 });
    const orchestrator = new Orchestrator({ store, hubManager, gitManager, registry, simCooldownMs: 0 });

    // Pipeline relying only on enabled agents (antigravity + codex)
    const okPreflight = await orchestrator.preflightRun({
      mode: 'pipeline',
      prompt: '仅用剩余 Agent',
      workspacePath: workspace,
      simulationMode: false,
      customSteps: [
        { id: 's1', name: '规划', kind: 'handoff', agentId: 'antigravity', instruction: 'plan' },
        { id: 's2', name: '实现', kind: 'handoff', agentId: 'codex', instruction: 'code' },
      ],
    });
    assert.equal(okPreflight.canLaunch, true, okPreflight.blockingReasons.join('; '));

    const runOk = await orchestrator.startRun({
      mode: 'pipeline',
      prompt: '仅用剩余 Agent 实际执行',
      workspacePath: workspace,
      simulationMode: false,
      preflightFingerprint: okPreflight.configFingerprint,
      customSteps: [
        { id: 's1', name: '规划', kind: 'handoff', agentId: 'antigravity', instruction: 'plan' },
        { id: 's2', name: '实现', kind: 'handoff', agentId: 'codex', instruction: 'code' },
      ],
    });
    const doneOk = await orchestrator.waitForRunCompletion(runOk.id);
    assert.equal(doneOk?.status, 'completed');

    // Pipeline depending on disabled required agent (claude)
    const blockedPreflight = await orchestrator.preflightRun({
      mode: 'pipeline',
      prompt: '依赖停用 Agent',
      workspacePath: workspace,
      simulationMode: false,
      customSteps: [
        { id: 's1', name: '规划', kind: 'handoff', agentId: 'antigravity', instruction: 'plan' },
        { id: 's2', name: '核心编码', kind: 'handoff', agentId: 'claude', instruction: 'code' },
      ],
    });
    assert.equal(blockedPreflight.canLaunch, false);
    assert.equal(blockedPreflight.steps[1].status, 'blocked');
    assert.ok(blockedPreflight.steps[1].blockingReasons.some((r) => r.includes('已停用')));
    await assert.rejects(
      () =>
        orchestrator.startRun({
          mode: 'pipeline',
          prompt: '强制发车应被后端拦截',
          workspacePath: workspace,
          simulationMode: false,
          customSteps: [
            { id: 's1', name: '规划', kind: 'handoff', agentId: 'antigravity', instruction: 'plan' },
            { id: 's2', name: '核心编码', kind: 'handoff', agentId: 'claude', instruction: 'code' },
          ],
        }),
      /已停用/,
    );
  });

  it('CLI 版本检查通过但模型发现返回 404 时分别展示三态：安装成功、模型发现失败、账户执行未验证', async (t) => {
    const http = await import('node:http');
    const mockApi = http.createServer((req, res) => {
      if (req.url === '/v1/models') {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: 'Not Found' }));
        return;
      }
      res.statusCode = 200;
      res.end('{}');
    });
    await new Promise<void>((resolve) => mockApi.listen(0, '127.0.0.1', () => resolve()));
    t.after(() => new Promise<void>((resolve) => mockApi.close(() => resolve())));
    const addr = mockApi.address();
    assert.ok(addr && typeof addr === 'object');
    const apiBaseUrl = `http://127.0.0.1:${addr.port}/v1`;

    const dataDir = createTempDir('agent-relay-item3-404-data-');
    const workspace = createTempDir('agent-relay-item3-404-ws-');
    const appInstance = createServerApp({ dataDir, repoRoot: workspace, simCooldownMs: 0, simDelayMs: 5 });
    t.after(() => appInstance.close());

    // custom-cli with valid executable (node --version works) + apiBaseUrl returning 404 on /models
    const custom = appInstance.store.createAgent({
      id: 'custom-404',
      name: 'Mock404',
      driver: 'custom-cli',
      command: process.execPath,
      argsTemplate: ['-e', "console.log('OK')"],
      apiBaseUrl,
      mode: 'real',
    });

    const singleCheck = await appInstance.doctor.testSingleAgent(custom.id);
    assert.equal(singleCheck.readiness?.cliInstall.status, 'installed');
    assert.equal(singleCheck.readiness?.accountExecution.status, 'unverified', '只跑 --version 账户执行能力必须保持未验证');

    const disc = await appInstance.doctor.discoverModels(custom.id);
    assert.equal(disc.readiness?.cliInstall.status, 'installed', 'CLI 安装状态仍为已安装');
    assert.equal(disc.readiness?.modelDiscovery.status, 'failed', '模型发现必须显示失败');
    assert.match(disc.readiness?.modelDiscovery.error ?? '', /404/);
    assert.equal(disc.readiness?.accountExecution.status, 'unverified', '账户可执行状态仍为未验证');

    // Explicit user-triggered execution verification transitions accountExecution to verified
    const verified = await appInstance.doctor.verifyAgentExecution(custom.id);
    assert.equal(verified.ok, true);
    assert.equal(verified.status, 'verified');
    assert.equal(verified.readiness.accountExecution.status, 'verified');
  });

  it('严格指定模型不可用时即使其他模型在线也保持阻塞；允许替换/跳过按确认选择执行并检测配置变更失效(409)', async (t) => {
    const dataDir = createTempDir('agent-relay-item3-strict-data-');
    const workspace = createTempDir('agent-relay-item3-strict-ws-');
    const appInstance = createServerApp({ dataDir, repoRoot: workspace, simCooldownMs: 0, simDelayMs: 5 });
    t.after(() => appInstance.close());
    await new Promise<void>((resolve) => appInstance.server.listen(0, '127.0.0.1', () => resolve()));
    const addr = appInstance.server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Configure antigravity as standby-bridge with online worker on DIFFERENT model ('desktop-hydrogen')
    appInstance.store.updateAgent('antigravity', { driver: 'standby-bridge', enabled: true, cooldownMs: 0, mode: 'real' });
    appInstance.store.updateAgent('codex', {
      driver: 'codex-cli',
      enabled: true,
      command: process.execPath,
      argsTemplate: ['-e', "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'[DONE]'}}))"],
      cooldownMs: 0,
      mode: 'real',
    });
    appInstance.store.updateAgent('claude', { enabled: false });
    appInstance.store.updateAgent('deepseek', { enabled: false });

    const workerAbort = new AbortController();
    const waitPromise = appInstance.registry.standby.wait(
      { workerId: 'other-model-worker', agentId: 'antigravity', workspacePath: workspace, modelTag: 'desktop-hydrogen' },
      10_000,
      workerAbort.signal,
    );
    t.after(async () => {
      workerAbort.abort();
      await waitPromise;
    });

    // 1. Strict model 'desktop-neon' unavailable even though 'desktop-hydrogen' is online -> MUST BLOCK!
    const strictBlocked = await appInstance.orchestrator.preflightRun({
      mode: 'pipeline',
      prompt: '严格指定模型测试',
      workspacePath: workspace,
      simulationMode: false,
      modelFallbackPolicy: 'strict',
      customSteps: [
        {
          id: 'strict-step',
          name: '严格模型步',
          kind: 'handoff',
          agentId: 'antigravity',
          defaultModel: 'desktop-neon',
          strictModel: true,
          instruction: 'plan',
        },
      ],
    });
    assert.equal(strictBlocked.canLaunch, false);
    assert.equal(strictBlocked.steps[0].status, 'blocked');
    assert.ok(strictBlocked.steps[0].blockingReasons.some((r) => r.includes('desktop-neon')));

    // 2. Substitutable disabled step + optional disabled step -> confirmed resolutions run and record actual executor!
    const subSteps = [
      { id: 'opt-step', name: '可选补测', kind: 'handoff' as const, agentId: 'deepseek', optional: true, instruction: 'test' },
      { id: 'sub-step', name: '核心编码', kind: 'handoff' as const, agentId: 'claude', allowAgentSubstitution: true, instruction: 'code' },
    ];
    const resolvedPreview = await appInstance.orchestrator.preflightRun({
      mode: 'pipeline',
      prompt: '替换与跳过测试',
      workspacePath: workspace,
      simulationMode: false,
      customSteps: subSteps,
      preflightResolutions: [
        { stepId: 'opt-step', action: 'skip' },
        { stepId: 'sub-step', action: 'substitute', agentId: 'codex' },
      ],
    });
    assert.equal(resolvedPreview.canLaunch, true, resolvedPreview.blockingReasons.join('; '));
    assert.equal(resolvedPreview.steps[0].status, 'skipped');
    assert.equal(resolvedPreview.steps[1].effectiveAgentId, 'codex');

    const executedAgents: string[] = [];
    appInstance.registry.execute = async (ctx) => {
      executedAgents.push(ctx.agent.id);
      return { output: '[DID: 已执行] [DONE]', exitCode: 0 };
    };

    const run = await appInstance.orchestrator.startRun({
      mode: 'pipeline',
      prompt: '按预检确认执行',
      workspacePath: workspace,
      simulationMode: false,
      customSteps: subSteps,
      preflightFingerprint: resolvedPreview.configFingerprint,
      preflightResolutions: [
        { stepId: 'opt-step', action: 'skip' },
        { stepId: 'sub-step', action: 'substitute', agentId: 'codex' },
      ],
    });
    const completed = await appInstance.orchestrator.waitForRunCompletion(run.id);
    assert.equal(completed?.status, 'completed');
    assert.equal(completed?.steps[0].status, 'skipped');
    assert.equal(completed?.steps[1].status, 'completed');
    assert.equal(completed?.steps[1].agentId, 'codex');
    assert.equal(completed?.steps[1].substitutedFromAgentId, 'claude');
    assert.deepEqual(executedAgents, ['codex']);
    assert.equal(completed?.preflightSnapshot?.stepDecisions[1].effectiveAgentId, 'codex');

    // 3. Stale fingerprint after agent config changes -> HTTP 409 asking to refresh preview!
    appInstance.store.updateAgent('codex', { enabled: false });
    const sessRes = await fetch(`${baseUrl}/api/session`, {
      method: 'POST',
      headers: { 'Sec-Fetch-Site': 'same-origin', 'X-AgentRelay-Session': '1' },
    });
    const cookie = sessRes.headers.get('set-cookie')?.split(';')[0] ?? '';
    const staleRes = await fetch(`${baseUrl}/api/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        mode: 'pipeline',
        prompt: '使用过期预览启动',
        workspacePath: workspace,
        simulationMode: false,
        customSteps: subSteps,
        preflightFingerprint: resolvedPreview.configFingerprint,
        preflightResolutions: [
          { stepId: 'opt-step', action: 'skip' },
          { stepId: 'sub-step', action: 'substitute', agentId: 'codex' },
        ],
      }),
    });
    assert.equal(staleRes.status, 409);
    const staleBody = (await staleRes.json()) as { error?: string };
    assert.match(staleBody.error ?? '', /刷新发车预检/);
  });
});

describe('GPT 审查回归测试 (5 P1 + 3 P2)', () => {
  it('P1-1: [DONE] 不得自动判过自定义 acceptance.criteria，人工批准后才放行并保留交接原文', async () => {
    const dataDir = createTempDir('agent-relay-reg-p1-1-data-');
    const workspace = createTempDir('agent-relay-reg-p1-1-ws-');
    const store = new ConfigStore({ dataDir, repoRoot: workspace });
    store.setCurrentWorkspace(workspace);
    const hubManager = new HubManager();
    const gitManager = new GitManager();
    const registry = new AdapterRegistry(hubManager, { simDelayMs: 5 });
    const orchestrator = new Orchestrator({ store, hubManager, gitManager, registry, simCooldownMs: 0 });

    let downstreamPrompt = '';
    registry.execute = async (ctx) => {
      if (ctx.agent.id === 'claude') {
        return {
          output: '[INTENT: 完成功能]\n[DID: 实现完成]\nCUSTOM_CRITERIA_VERBATIM_PAYLOAD\n[DONE]',
          exitCode: 0,
        };
      }
      downstreamPrompt = ctx.prompt;
      return { output: '[DID: 下游完成]\n[DONE]', exitCode: 0 };
    };

    const run = await orchestrator.startRun({
      mode: 'pipeline',
      prompt: '验证自定义验收条件不被 [DONE] 自动判过',
      workspacePath: workspace,
      simulationMode: false,
      customSteps: [
        {
          id: 'custom-acc',
          name: '带自定义验收条件步骤',
          kind: 'handoff',
          agentId: 'claude',
          instruction: '实现并核对自定义条件',
          acceptance: {
            criteria: ['接口必须兼容 v1 响应体', '完成人工视觉走查'],
          },
        },
        {
          id: 'next-step',
          name: '下游步骤',
          kind: 'handoff',
          agentId: 'codex',
          instruction: '接手继续',
        },
      ],
    });

    const paused = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(paused?.status, 'waiting_human', '仅凭 [DONE] 不得自动判过自定义验收条件');
    assert.equal(paused?.steps[0].acceptanceStatus, 'unsatisfied');
    assert.equal(paused?.steps[1].status, 'pending', '自定义验收未满足时下游必须保持等待');
    assert.match(paused?.humanPrompt ?? '', /不能仅凭 \[DONE\]/);
    const protoEv = paused?.steps[0].evidences?.find((e) => e.source === 'output_protocol');
    assert.ok(protoEv);
    assert.equal(protoEv.verdict, 'claimed', 'output_protocol 只能记为 claimed，不能记为 passed');

    // After explicit human approval, step completes and downstream receives full verbatim handoff
    await orchestrator.resumeRun(run.id, { action: 'approve' });
    const completed = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(completed?.status, 'completed');
    assert.equal(completed?.steps[0].acceptanceStatus, 'satisfied');
    assert.ok(completed?.steps[0].evidences?.some((e) => e.source === 'human_approval' && e.verdict === 'approved'));
    assert.ok(completed?.steps[1].handoffFilePath, '人工放行后下游必须拿到交接文件路径');
    assert.match(downstreamPrompt, /CUSTOM_CRITERIA_VERBATIM_PAYLOAD/, '下游 Prompt 必须包含上一棒完整交接内容');
  });

  it('P1-2: 对线步骤 (negotiate) 配置必需门禁失败时阻塞下游，复跑通过后才交棒', async () => {
    const dataDir = createTempDir('agent-relay-reg-p1-2-data-');
    const workspace = createTempDir('agent-relay-reg-p1-2-ws-');
    const flagFile = path.join(workspace, 'neg-gate.ok');
    const gateScript = path.join(workspace, 'neg-gate.cjs');
    fs.writeFileSync(
      gateScript,
      [
        "const fs = require('node:fs');",
        `if (fs.existsSync(${JSON.stringify(flagFile)})) { console.log('NEG_GATE_PASS'); process.exit(0); }`,
        "console.error('NEG_GATE_FAIL');",
        'process.exit(3);',
      ].join('\n'),
      'utf8',
    );

    const store = new ConfigStore({ dataDir, repoRoot: workspace });
    store.setCurrentWorkspace(workspace);
    const hubManager = new HubManager();
    const gitManager = new GitManager();
    const registry = new AdapterRegistry(hubManager, { simDelayMs: 5 });
    const orchestrator = new Orchestrator({ store, hubManager, gitManager, registry, simCooldownMs: 0 });

    let downstreamPrompt = '';
    registry.execute = async (ctx) => {
      if (ctx.role === 'diplomat') {
        return {
          output: '[INTENT: 对线敲定方案]\n[DID: 已定稿方案]\nNEGOTIATE_FINAL_PLAN_MARKER\n[LGTM]',
          exitCode: 0,
        };
      }
      if (ctx.role === 'counterpart') {
        return {
          output: '具体修改 packages/server/src/app.ts:42，同意方案。\n[LGTM]',
          exitCode: 0,
        };
      }
      downstreamPrompt = ctx.prompt;
      return { output: '[DID: 下游执行完成]\n[DONE]', exitCode: 0 };
    };

    const run = await orchestrator.startRun({
      mode: 'pipeline',
      prompt: '验证 negotiate 门禁拦截',
      workspacePath: workspace,
      simulationMode: false,
      customSteps: [
        {
          id: 'neg',
          name: '对线敲定方案',
          kind: 'negotiate',
          agentId: 'antigravity',
          partnerAgentId: 'codex',
          maxRounds: 4,
          instruction: '对线出具体方案',
          gateCommand: `"${process.execPath}" "${gateScript}"`,
          acceptance: { requireGatePass: true },
        },
        {
          id: 'impl',
          name: '下游落地',
          kind: 'handoff',
          agentId: 'claude',
          instruction: '落地实现',
        },
      ],
    });

    const paused = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(paused?.status, 'waiting_human', '对线步骤门禁失败必须暂停，不得直接放行');
    assert.equal(paused?.steps[0].latestGateStatus, 'failed');
    assert.equal(paused?.steps[0].latestGateExitCode, 3);
    assert.equal(paused?.steps[0].acceptanceStatus, 'unsatisfied');
    assert.equal(paused?.steps[1].status, 'pending', '对线门禁失败时下游必须保持等待');
    assert.ok(paused?.steps[0].evidences?.some((e) => e.source === 'gate_command' && e.verdict === 'failed' && e.exitCode === 3));

    // Fix gate and re-run negotiate step -> passes and hands off verbatim output to downstream
    fs.writeFileSync(flagFile, 'ok', 'utf8');
    await orchestrator.resumeRun(run.id, { action: 'inject', feedback: '门禁已修好，请重新确认并过门禁' });
    const completed = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(completed?.status, 'completed', completed?.humanPrompt);
    assert.equal(completed?.steps[0].latestGateStatus, 'passed');
    assert.equal(completed?.steps[0].latestGateExitCode, 0);
    assert.equal(completed?.steps[0].acceptanceStatus, 'satisfied');
    assert.equal(completed?.steps[1].status, 'completed');
    assert.ok(completed?.steps[1].handoffFilePath, '下游必须收到对线交接原文路径');
    assert.match(downstreamPrompt, /NEGOTIATE_FINAL_PLAN_MARKER/, '下游必须收到对线完整交接原文');
  });

  it('P1-3: 跳过中间可选步骤后，下游仍能收到上游完整交接原文与交接文件路径', async () => {
    const dataDir = createTempDir('agent-relay-reg-p1-3-data-');
    const workspace = createTempDir('agent-relay-reg-p1-3-ws-');
    const store = new ConfigStore({ dataDir, repoRoot: workspace });
    store.setCurrentWorkspace(workspace);
    store.updateAgent('antigravity', { enabled: true, command: process.execPath, argsTemplate: ['-e', "console.log('ok')"], cooldownMs: 0, mode: 'real' });
    store.updateAgent('codex', { enabled: true, command: process.execPath, argsTemplate: ['-e', "console.log('ok')"], cooldownMs: 0, mode: 'real' });
    store.updateAgent('deepseek', { enabled: false });

    const hubManager = new HubManager();
    const gitManager = new GitManager();
    const registry = new AdapterRegistry(hubManager, { simDelayMs: 5 });
    const orchestrator = new Orchestrator({ store, hubManager, gitManager, registry, simCooldownMs: 0 });

    const STEP1_MARKER = 'CRITICAL_UPSTREAM_RULE: 必须保留 legacyToken 字段且不得修改端口 4789';
    let step3Prompt = '';
    const executedStepIds: string[] = [];
    registry.execute = async (ctx) => {
      const step = store.getRun(ctx.runId)?.steps.find((s) => s.id === ctx.stepId);
      executedStepIds.push(step?.stepDefId ?? '');
      if (step?.stepDefId === 's1-plan') {
        return {
          output: `[INTENT: 产出架构约束]\n[DID: 明确端口与兼容字段限制]\n${STEP1_MARKER}\n[DONE]`,
          exitCode: 0,
        };
      }
      step3Prompt = ctx.prompt;
      return { output: '[DID: 已按上游约束完成]\n[DONE]', exitCode: 0 };
    };

    const customSteps = [
      { id: 's1-plan', name: '上游规划', kind: 'handoff' as const, agentId: 'antigravity', instruction: '规划' },
      { id: 's2-opt', name: '中间可选步骤', kind: 'handoff' as const, agentId: 'deepseek', optional: true, instruction: '可选处理' },
      { id: 's3-final', name: '下游执行', kind: 'handoff' as const, agentId: 'codex', instruction: '按上游交接执行' },
    ];
    const preview = await orchestrator.preflightRun({
      mode: 'pipeline',
      prompt: '验证跳步不丢交接原文',
      workspacePath: workspace,
      simulationMode: false,
      customSteps,
      preflightResolutions: [{ stepId: 's2-opt', action: 'skip' }],
    });
    assert.equal(preview.canLaunch, true, preview.blockingReasons.join('; '));

    const run = await orchestrator.startRun({
      mode: 'pipeline',
      prompt: '验证跳步不丢交接原文',
      workspacePath: workspace,
      simulationMode: false,
      customSteps,
      preflightFingerprint: preview.configFingerprint,
      preflightResolutions: [{ stepId: 's2-opt', action: 'skip' }],
    });
    const completed = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(completed?.status, 'completed');
    assert.deepEqual(executedStepIds, ['s1-plan', 's3-final']);
    assert.equal(completed?.steps[1].status, 'skipped');
    assert.equal(completed?.steps[1].handoffFilePath, undefined, '被跳过的步骤不应拦截交接文件');
    assert.ok(completed?.steps[2].handoffFilePath, '下游步骤必须拿到上游交接文件路径');
    assert.match(step3Prompt, /CRITICAL_UPSTREAM_RULE/, '下游 Prompt 必须完整拿到上游交接原文');
    assert.match(step3Prompt, /明确端口与兼容字段限制/, '下游 Prompt 必须保留上游行动简报');
    const diskHandoff = hubManager.readHubFile(workspace, completed!.steps[2].handoffFilePath!);
    assert.match(diskHandoff, /CRITICAL_UPSTREAM_RULE/, '落盘交接文件必须保留上游完整原文');
  });

  it('P1-4: 预检确认的模型与实际运行 modelOverride 严格一致（涵盖 action=run 指定模型与 substitute 替换模型/默认模型）', async () => {
    const dataDir = createTempDir('agent-relay-reg-p1-4-data-');
    const workspace = createTempDir('agent-relay-reg-p1-4-ws-');
    const store = new ConfigStore({ dataDir, repoRoot: workspace });
    store.setCurrentWorkspace(workspace);
    store.updateAgent('antigravity', {
      enabled: true,
      driver: 'antigravity-cli',
      command: process.execPath,
      argsTemplate: ['-e', "console.log('ok')"],
      model: 'agy-default-model',
      cooldownMs: 0,
      mode: 'real',
    });
    store.updateAgent('codex', {
      enabled: true,
      driver: 'codex-cli',
      command: process.execPath,
      argsTemplate: ['-e', "console.log('ok')"],
      model: 'codex-default-v1',
      cooldownMs: 0,
      mode: 'real',
    });
    store.updateAgent('claude', { enabled: false });

    const hubManager = new HubManager();
    const gitManager = new GitManager();
    const registry = new AdapterRegistry(hubManager, { simDelayMs: 5 });
    const orchestrator = new Orchestrator({ store, hubManager, gitManager, registry, simCooldownMs: 0 });

    const observedExecutions: Array<{ stepDefId: string; agentId: string; modelOverride?: string }> = [];
    registry.execute = async (ctx) => {
      const step = store.getRun(ctx.runId)?.steps.find((s) => s.id === ctx.stepId);
      observedExecutions.push({
        stepDefId: step?.stepDefId ?? '',
        agentId: ctx.agent.id,
        modelOverride: ctx.modelOverride,
      });
      return { output: '[DID: ok]\n[DONE]', exitCode: 0 };
    };

    const customSteps = [
      { id: 's1', name: '步骤1(run改模型)', kind: 'handoff' as const, agentId: 'antigravity', defaultModel: 'agy-old', instruction: 'p1' },
      { id: 's2', name: '步骤2(替换指定模型)', kind: 'handoff' as const, agentId: 'claude', defaultModel: 'claude-sonnet-4-5', allowAgentSubstitution: true, instruction: 'p2' },
      { id: 's3', name: '步骤3(替换用默认模型)', kind: 'handoff' as const, agentId: 'claude', defaultModel: 'claude-opus-4-1', allowAgentSubstitution: true, instruction: 'p3' },
    ];
    const resolutions = [
      { stepId: 's1', action: 'run' as const, model: 'agy-confirmed-v2' },
      { stepId: 's2', action: 'substitute' as const, agentId: 'codex', model: 'gpt-6.2-sol' },
      { stepId: 's3', action: 'substitute' as const, agentId: 'codex' },
    ];
    const preview = await orchestrator.preflightRun({
      mode: 'pipeline',
      prompt: '验证预检模型与实际运行严格一致',
      workspacePath: workspace,
      simulationMode: false,
      customSteps,
      stepModelOverrides: { s3: 'claude-override-should-not-leak' },
      preflightResolutions: resolutions,
    });
    assert.equal(preview.canLaunch, true, preview.blockingReasons.join('; '));
    assert.equal(preview.steps[0].requestedModel, 'agy-confirmed-v2');
    assert.equal(preview.steps[1].requestedModel, 'gpt-6.2-sol');
    assert.equal(preview.steps[2].requestedModel, 'codex-default-v1');

    const run = await orchestrator.startRun({
      mode: 'pipeline',
      prompt: '验证预检模型与实际运行严格一致',
      workspacePath: workspace,
      simulationMode: false,
      customSteps,
      stepModelOverrides: { s3: 'claude-override-should-not-leak' },
      preflightFingerprint: preview.configFingerprint,
      preflightResolutions: resolutions,
    });
    const completed = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(completed?.status, 'completed');

    assert.deepEqual(observedExecutions, [
      { stepDefId: 's1', agentId: 'antigravity', modelOverride: 'agy-confirmed-v2' },
      { stepDefId: 's2', agentId: 'codex', modelOverride: 'gpt-6.2-sol' },
      { stepDefId: 's3', agentId: 'codex', modelOverride: 'codex-default-v1' },
    ]);
    for (let i = 0; i < 3; i += 1) {
      assert.equal(completed?.steps[i].requestedModel, preview.steps[i].requestedModel);
      assert.equal(completed?.preflightSnapshot?.stepDecisions[i].requestedModel, preview.steps[i].requestedModel);
    }
  });

  it('P1-5: 断线且缺少终态回执时，即使退出码为 0 也必须记为结果未知 (unknown) 而非 completed', async () => {
    const dataDir = createTempDir('agent-relay-reg-p1-5-data-');
    const workspace = createTempDir('agent-relay-reg-p1-5-ws-');
    const mockScript = path.join(workspace, 'mock-disconnect-exit0.cjs');
    fs.writeFileSync(
      mockScript,
      [
        "console.log(JSON.stringify({ type: 'thread.started', thread_id: 'thr_exit0_drop' }));",
        "console.error('stream disconnected unexpectedly, reconnecting attempt 1/3');",
        "console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'partial output [DONE]' } }));",
        // Missing turn.completed, yet exits with code 0!
        'process.exit(0);',
      ].join('\n'),
      'utf8',
    );

    const store = new ConfigStore({ dataDir, repoRoot: workspace });
    store.setCurrentWorkspace(workspace);
    store.updateAgent('codex', {
      driver: 'codex-cli',
      command: process.execPath,
      argsTemplate: [mockScript],
      cooldownMs: 0,
      mode: 'real',
    });
    const hubManager = new HubManager();
    const gitManager = new GitManager();
    const registry = new AdapterRegistry(hubManager, { simDelayMs: 5 });
    const orchestrator = new Orchestrator({ store, hubManager, gitManager, registry, simCooldownMs: 0 });

    const run = await orchestrator.startRun({
      mode: 'pipeline',
      prompt: '测试断线 exit=0 无终态回执',
      workspacePath: workspace,
      simulationMode: false,
      customSteps: [{ id: 's1', name: '断线零退出步', kind: 'handoff', agentId: 'codex', instruction: 'work' }],
    });

    const paused = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(paused?.status, 'waiting_human', '断线缺终态回执即使 exit=0 也不得误记为 completed');
    assert.equal(paused?.steps[0].outcomeUnknown, true);
    assert.equal(paused?.turns?.[0].status, 'unknown');
    assert.equal(paused?.turns?.[0].missingTerminalReceipt, true);
    assert.match(paused?.humanPrompt ?? '', /结果未知/);
  });

  it('P2-1: 同一次重连同时打印到 stdout 和 stderr 时只计 1 次，且两条原始日志仍保留', async () => {
    const dataDir = createTempDir('agent-relay-reg-p2-1-data-');
    const workspace = createTempDir('agent-relay-reg-p2-1-ws-');
    const mockScript = path.join(workspace, 'mock-dual-reconnect.cjs');
    fs.writeFileSync(
      mockScript,
      [
        "console.log(JSON.stringify({ type: 'thread.started', thread_id: 'thr_dual_1' }));",
        // Same reconnect emitted to both stderr and stdout JSON
        "console.error('2026-11-27T12:00:00Z WARN Reconnecting... 1/5 (stream disconnected)');",
        "console.log(JSON.stringify({ type: 'error', message: 'Reconnecting... 1/5 (stream disconnected)' }));",
        "console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '[DID: ok]\\nhello\\n[DONE]' } }));",
        "console.log(JSON.stringify({ type: 'turn.completed', turn_id: 't_dual_1', usage: { input_tokens: 100, output_tokens: 20 } }));",
      ].join('\n'),
      'utf8',
    );

    const store = new ConfigStore({ dataDir, repoRoot: workspace });
    store.setCurrentWorkspace(workspace);
    store.updateAgent('codex', {
      driver: 'codex-cli',
      command: process.execPath,
      argsTemplate: [mockScript],
      cooldownMs: 0,
      mode: 'real',
    });
    const hubManager = new HubManager();
    const gitManager = new GitManager();
    const registry = new AdapterRegistry(hubManager, { simDelayMs: 5 });
    const orchestrator = new Orchestrator({ store, hubManager, gitManager, registry, simCooldownMs: 0 });

    const run = await orchestrator.startRun({
      mode: 'pipeline',
      prompt: '测试跨流重连去重',
      workspacePath: workspace,
      simulationMode: false,
      customSteps: [{ id: 's1', name: '跨流重连测试', kind: 'handoff', agentId: 'codex', instruction: 'hello' }],
    });
    const completed = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(completed?.status, 'completed');
    assert.equal(completed?.telemetrySummary?.reconnectCount, 1, '同一次重连在 stdout/stderr 双写只能计 1 次');
    assert.equal(completed?.turns?.[0].reconnectCount, 1);
    const page = store.getRunEventPage(run.id, 100);
    const reconnectEvts = (page?.events ?? []).filter((e) => e.type === 'reconnect');
    const mirroredStatusEvts = (page?.events ?? []).filter((e) => e.meta?.duplicateOfReconnect === true);
    assert.equal(reconnectEvts.length, 1);
    assert.equal(mirroredStatusEvts.length, 1, '镜像日志仍应保留在原始事件流中');
  });

  it('P2-2: doctor.verifyAgentExecution 遇到退出码为 0 但空响应时必须判定为 failed 而非 verified', async (t) => {
    const dataDir = createTempDir('agent-relay-reg-p2-2-data-');
    const workspace = createTempDir('agent-relay-reg-p2-2-ws-');
    const appInstance = createServerApp({ dataDir, repoRoot: workspace, simCooldownMs: 0, simDelayMs: 5 });
    t.after(() => appInstance.close());

    const emptyCli = appInstance.store.createAgent({
      id: 'empty-output-cli',
      name: 'EmptyCLI',
      driver: 'custom-cli',
      command: process.execPath,
      argsTemplate: ['-e', 'process.stdout.write("   \\n")'],
      mode: 'real',
    });

    const verifyRes = await appInstance.doctor.verifyAgentExecution(emptyCli.id);
    assert.equal(verifyRes.ok, false, '空响应不得认定为账户可执行');
    assert.equal(verifyRes.status, 'failed');
    assert.equal(verifyRes.readiness.accountExecution.status, 'failed');
    assert.match(verifyRes.error ?? '', /空响应/);
  });

  it('P2-3: 旧模板未显式配置 allowAgentSubstitution 时默认禁止替换，显式开启后才允许替换', async () => {
    const dataDir = createTempDir('agent-relay-reg-p2-3-data-');
    const workspace = createTempDir('agent-relay-reg-p2-3-ws-');
    const store = new ConfigStore({ dataDir, repoRoot: workspace });
    store.setCurrentWorkspace(workspace);
    store.updateAgent('antigravity', { enabled: true, command: process.execPath, argsTemplate: ['-e', "console.log('ok')"], cooldownMs: 0, mode: 'real' });
    store.updateAgent('codex', { enabled: true, command: process.execPath, argsTemplate: ['-e', "console.log('ok')"], cooldownMs: 0, mode: 'real' });
    store.updateAgent('claude', { enabled: false });
    store.updateAgent('deepseek', { enabled: false });

    const hubManager = new HubManager();
    const gitManager = new GitManager();
    const registry = new AdapterRegistry(hubManager, { simDelayMs: 5 });
    const orchestrator = new Orchestrator({ store, hubManager, gitManager, registry, simCooldownMs: 0 });

    // Legacy builtin template 'std-dev' does NOT specify allowAgentSubstitution
    const legacyPreview = await orchestrator.preflightRun({
      mode: 'pipeline',
      pipelineId: 'std-dev',
      prompt: '测试旧模板默认禁止替换',
      workspacePath: workspace,
      simulationMode: false,
      preflightResolutions: [{ stepId: 'implement', action: 'substitute', agentId: 'codex' }],
    });
    const implCheck = legacyPreview.steps.find((s) => s.stepId === 'implement');
    assert.equal(implCheck?.allowAgentSubstitution, false, '旧模板步骤默认不得获得替换 Agent 权限');
    assert.equal(legacyPreview.canLaunch, false);
    assert.ok(implCheck?.blockingReasons.some((r) => r.includes('不允许替换')));

    await assert.rejects(
      () =>
        orchestrator.startRun({
          mode: 'pipeline',
          pipelineId: 'std-dev',
          prompt: '旧模板强行替换应被后端拒绝',
          workspacePath: workspace,
          simulationMode: false,
          preflightResolutions: [{ stepId: 'implement', action: 'substitute', agentId: 'codex' }],
        }),
      /不允许替换/,
    );
  });

  it('复审 P1-1: 真实门禁退出码为 0 时仍不得自动放行同一步的自定义 acceptance.criteria，人工批准后才交棒', async () => {
    const dataDir = createTempDir('agent-relay-r2-p1-1-data-');
    const workspace = createTempDir('agent-relay-r2-p1-1-ws-');
    const passGate = path.join(workspace, 'pass-gate.cjs');
    fs.writeFileSync(passGate, "console.log('LINT_OK'); process.exit(0);", 'utf8');

    const store = new ConfigStore({ dataDir, repoRoot: workspace });
    store.setCurrentWorkspace(workspace);
    const hubManager = new HubManager();
    const gitManager = new GitManager();
    const registry = new AdapterRegistry(hubManager, { simDelayMs: 5 });
    const orchestrator = new Orchestrator({ store, hubManager, gitManager, registry, simCooldownMs: 0 });

    let downstreamPrompt = '';
    registry.execute = async (ctx) => {
      if (ctx.agent.id === 'claude') {
        return {
          output: '[INTENT: 完成改动]\n[DID: 已通过基础命令]\nGATE_PASS_STILL_NEEDS_CRITERIA_CHECK\n[DONE]',
          exitCode: 0,
        };
      }
      downstreamPrompt = ctx.prompt;
      return { output: '[DID: 下游完成]\n[DONE]', exitCode: 0 };
    };

    const run = await orchestrator.startRun({
      mode: 'pipeline',
      prompt: '验证无关门禁通过不放行自定义条件',
      workspacePath: workspace,
      simulationMode: false,
      customSteps: [
        {
          id: 'impl-with-both',
          name: '门禁+自定义验收步',
          kind: 'handoff',
          agentId: 'claude',
          instruction: '实现并满足自定义验收',
          gateCommand: `"${process.execPath}" "${passGate}"`,
          acceptance: {
            requireGatePass: true,
            criteria: ['确认旧版接口字段完全兼容', '人工确认前端视觉排版'],
          },
        },
        {
          id: 'downstream',
          name: '下游步骤',
          kind: 'handoff',
          agentId: 'codex',
          instruction: '继续处理',
        },
      ],
    });

    const paused = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(paused?.status, 'waiting_human', '即使真实门禁退出码为 0，也不得自动放行自定义验收条件');
    assert.equal(paused?.steps[0].latestGateStatus, 'passed');
    assert.equal(paused?.steps[0].latestGateExitCode, 0);
    assert.equal(paused?.steps[0].acceptanceStatus, 'unsatisfied');
    assert.equal(paused?.steps[1].status, 'pending', '自定义条件未核验时下游必须保持等待');
    assert.ok(paused?.steps[0].evidences?.some((e) => e.source === 'gate_command' && e.verdict === 'passed' && e.exitCode === 0));
    assert.match(paused?.humanPrompt ?? '', /不能仅凭 \[DONE\]/);

    await orchestrator.resumeRun(run.id, { action: 'approve' });
    const completed = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(completed?.status, 'completed');
    assert.equal(completed?.steps[0].acceptanceStatus, 'satisfied');
    assert.match(downstreamPrompt, /GATE_PASS_STILL_NEEDS_CRITERIA_CHECK/);
  });

  it('复审 P1-2: 全局允许回退 (fallback_same_agent) 时，单步 strictModel=true 在桌面待命执行中仍严格拒绝其他模型领取', async (t) => {
    const dataDir = createTempDir('agent-relay-r2-p1-2-data-');
    const workspace = createTempDir('agent-relay-r2-p1-2-ws-');
    const appInstance = createServerApp({ dataDir, repoRoot: workspace, simCooldownMs: 0, simDelayMs: 5 });
    t.after(() => appInstance.close());

    await new Promise<void>((resolve) => appInstance.server.listen(0, '127.0.0.1', () => resolve()));
    const addr = appInstance.server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const mcpToken = fs.readFileSync(path.join(dataDir, 'mcp-token'), 'utf8').trim();

    appInstance.store.updateAgent('antigravity', { driver: 'standby-bridge', enabled: true, cooldownMs: 0, mode: 'real' });

    const run = await appInstance.orchestrator.startRun({
      mode: 'pipeline',
      prompt: '验证单步 strictModel 在桌面待命端严格锁定模型',
      workspacePath: workspace,
      simulationMode: false,
      modelFallbackPolicy: 'fallback_same_agent',
      customSteps: [
        {
          id: 'strict-desktop-step',
          name: '严格锁模型桌面步',
          kind: 'handoff',
          agentId: 'antigravity',
          defaultModel: 'desktop-neon',
          strictModel: true,
          instruction: '必须由 desktop-neon 执行',
        },
      ],
    });

    try {
      // 1. Different-model worker ('desktop-hydrogen') tries to claim -> MUST NOT claim!
      const wrongModelRes = await fetch(`${baseUrl}/api/mcp/wait-handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mcpToken}` },
        body: JSON.stringify({
          workspacePath: workspace,
          agentId: 'antigravity',
          workerId: 'wrong-model-worker',
          modelTag: 'desktop-hydrogen',
          timeoutMs: 350,
        }),
      });
      assert.equal(wrongModelRes.status, 200);
      const wrongClaim = (await wrongModelRes.json()) as { wake: boolean; task?: { id: string } };
      assert.equal(wrongClaim.wake, false, '单步 strictModel=true 时，即使任务级策略为 fallback_same_agent，其他模型也不得领取');

      // 2. Exact-model worker ('desktop-neon') claims and acknowledges -> succeeds!
      const exactModelRes = await fetch(`${baseUrl}/api/mcp/wait-handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mcpToken}` },
        body: JSON.stringify({
          workspacePath: workspace,
          agentId: 'antigravity',
          workerId: 'exact-model-worker',
          modelTag: 'desktop-neon',
          timeoutMs: 2000,
        }),
      });
      assert.equal(exactModelRes.status, 200);
      const exactClaim = (await exactModelRes.json()) as {
        wake: boolean;
        task?: { id: string; modelFallbackPolicy?: string; requestedModel?: string };
        claimToken?: string;
      };
      assert.equal(exactClaim.wake, true, '精确匹配模型应能正常领取');
      assert.equal(exactClaim.task?.requestedModel, 'desktop-neon');
      assert.equal(exactClaim.task?.modelFallbackPolicy, 'strict');

      const ackRes = await fetch(`${baseUrl}/api/mcp/ack-handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mcpToken}` },
        body: JSON.stringify({
          workspacePath: workspace,
          agentId: 'antigravity',
          taskId: exactClaim.task!.id,
          claimToken: exactClaim.claimToken,
          outcome: 'done',
          resultSummary: 'exact model done',
          actualModel: 'desktop-neon',
        }),
      });
      assert.equal(ackRes.status, 200);

      const completed = await appInstance.orchestrator.waitForRunCompletion(run.id);
      assert.equal(completed?.status, 'completed');
      assert.equal(completed?.steps[0].actualModel, 'desktop-neon');
    } finally {
      await appInstance.orchestrator.cancelRun(run.id);
    }
  });

  it('复审 P2-2: doctor.verifyAgentExecution 遇到 [NEED_HUMAN: ...] 响应时必须判定为 failed 而非 verified', async (t) => {
    const dataDir = createTempDir('agent-relay-r2-p2-2-data-');
    const workspace = createTempDir('agent-relay-r2-p2-2-ws-');
    const appInstance = createServerApp({ dataDir, repoRoot: workspace, simCooldownMs: 0, simDelayMs: 5 });
    t.after(() => appInstance.close());

    const needHumanCli = appInstance.store.createAgent({
      id: 'need-human-cli',
      name: 'NeedHumanCLI',
      driver: 'custom-cli',
      command: process.execPath,
      argsTemplate: ['-e', "console.log('[NEED_HUMAN: 请先完成账户登录]')"],
      mode: 'real',
    });

    const verifyRes = await appInstance.doctor.verifyAgentExecution(needHumanCli.id);
    assert.equal(verifyRes.ok, false, '返回 [NEED_HUMAN] 不得认定为账户可执行');
    assert.equal(verifyRes.status, 'failed');
    assert.equal(verifyRes.readiness.accountExecution.status, 'failed');
    assert.match(verifyRes.error ?? '', /请求人工介入/);
  });

  it('终审 P1-1: 审查步骤输出通用 [LGTM] 不得跳过未核验的自定义 acceptance.criteria，人工确认后才放行下游', async () => {
    const dataDir = createTempDir('agent-relay-r3-p1-1-data-');
    const workspace = createTempDir('agent-relay-r3-p1-1-ws-');
    const store = new ConfigStore({ dataDir, repoRoot: workspace });
    store.setCurrentWorkspace(workspace);
    const hubManager = new HubManager();
    const gitManager = new GitManager();
    const registry = new AdapterRegistry(hubManager, { simDelayMs: 5 });
    const orchestrator = new Orchestrator({ store, hubManager, gitManager, registry, simCooldownMs: 0 });

    let downstreamPrompt = '';
    registry.execute = async (ctx) => {
      const step = store.getRun(ctx.runId)?.steps.find((s) => s.id === ctx.stepId);
      if (step?.stepDefId === 'rev-custom') {
        return {
          output: '[INTENT: 审查代码]\n[DID: 代码风格没问题]\nGENERIC_REVIEW_LGTM_VERBATIM\n[LGTM]',
          exitCode: 0,
        };
      }
      downstreamPrompt = ctx.prompt;
      return { output: '[DID: 下游完成]\n[DONE]', exitCode: 0 };
    };

    const run = await orchestrator.startRun({
      mode: 'pipeline',
      prompt: '验证通用 [LGTM] 不能跳过自定义条件',
      workspacePath: workspace,
      simulationMode: false,
      customSteps: [
        {
          id: 'rev-custom',
          name: '带自定义条件的审查步',
          kind: 'review',
          agentId: 'codex',
          partnerAgentId: 'claude',
          maxRounds: 2,
          instruction: '审查代码',
          acceptance: {
            requireReviewLgtm: true,
            criteria: ['确认生产库迁移脚本包含回滚语句'],
          },
        },
        {
          id: 'release',
          name: '下游发布步',
          kind: 'handoff',
          agentId: 'antigravity',
          instruction: '执行发布',
        },
      ],
    });

    const paused = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(paused?.status, 'waiting_human', '通用 [LGTM] 不得直接放行未核验的自定义验收条件');
    assert.equal(paused?.steps[0].acceptanceStatus, 'unsatisfied');
    assert.equal(paused?.steps[1].status, 'pending', '未通过自定义条件时下游必须保持等待');
    assert.ok(paused?.steps[0].evidences?.some((e) => e.source === 'review_agent' && e.verdict === 'passed'));
    assert.match(paused?.humanPrompt ?? '', /通用 \[LGTM\]/);

    await orchestrator.resumeRun(run.id, { action: 'approve' });
    const completed = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(completed?.status, 'completed');
    assert.equal(completed?.steps[0].acceptanceStatus, 'satisfied');
    assert.match(downstreamPrompt, /GENERIC_REVIEW_LGTM_VERBATIM/);
  });

  it('终审 P1-2: 返工第二轮人工审批放行后，下游实际读到第二轮新交接原文而非第一轮旧原文', async () => {
    const dataDir = createTempDir('agent-relay-r3-p1-2-data-');
    const workspace = createTempDir('agent-relay-r3-p1-2-ws-');
    const store = new ConfigStore({ dataDir, repoRoot: workspace });
    store.setCurrentWorkspace(workspace);
    const hubManager = new HubManager();
    const gitManager = new GitManager();
    const registry = new AdapterRegistry(hubManager, { simDelayMs: 5 });
    const orchestrator = new Orchestrator({ store, hubManager, gitManager, registry, simCooldownMs: 0 });

    let implRound = 0;
    let reviewRound = 0;
    const reviewPromptsByRound: string[] = [];
    registry.execute = async (ctx) => {
      const step = store.getRun(ctx.runId)?.steps.find((s) => s.id === ctx.stepId);
      if (step?.stepDefId === 'impl') {
        implRound += 1;
        if (implRound === 1) {
          return {
            output: '[INTENT: 第一轮实现]\n[DID: 提交第一版]\nROUND1_STALE_VERBATIM_CONTENT\n[DONE]',
            exitCode: 0,
          };
        }
        // Round 2 rework pauses for human via [NEED_HUMAN] (or gate/criteria) after persisting Round 2 verbatim
        return {
          output: '[INTENT: 第二轮返工修复]\n[DID: 已按审查意见重写 auth.ts]\nROUND2_FRESH_REWORK_VERBATIM_CONTENT\n[NEED_HUMAN: 请人工确认第二轮返工后放行]',
          exitCode: 0,
        };
      }
      reviewRound += 1;
      reviewPromptsByRound.push(ctx.prompt);
      if (reviewRound === 1) {
        return {
          output: '[INTENT: 首轮审查]\n[DID: 打回修复 auth.ts]\n请重写 auth.ts\n[CHANGES_REQUESTED]',
          exitCode: 0,
        };
      }
      return {
        output: '[INTENT: 复审第二轮]\n[DID: 确认第二轮修改无误]\n[LGTM]',
        exitCode: 0,
      };
    };

    const run = await orchestrator.startRun({
      mode: 'pipeline',
      prompt: '验证返工后人工审批交接刷新为第二轮原文',
      workspacePath: workspace,
      simulationMode: false,
      customSteps: [
        { id: 'impl', name: '编码实现', kind: 'handoff', agentId: 'claude', instruction: '实现功能' },
        {
          id: 'rev',
          name: '代码审查',
          kind: 'review',
          agentId: 'codex',
          partnerAgentId: 'claude',
          maxRounds: 3,
          rejectTargetStepId: 'impl',
          instruction: '严格复审',
        },
      ],
    });

    // Round 1 impl -> Round 1 review rejects -> Round 2 impl pauses for human
    const pausedOnRound2 = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(pausedOnRound2?.status, 'waiting_human');
    assert.equal(pausedOnRound2?.steps[0].round, 2);
    const round1HandoffPath = pausedOnRound2?.steps[1].handoffFilePath;
    const round2OutputPath = pausedOnRound2?.steps[0].outputHandoffFilePath;
    assert.ok(round1HandoffPath && round2OutputPath);
    assert.notEqual(round1HandoffPath, round2OutputPath, '第二轮应落盘新的交接文件路径');

    // Human approves Round 2 rework -> downstream review MUST receive Round 2 verbatim & path!
    await orchestrator.resumeRun(run.id, { action: 'approve' });
    const completed = await orchestrator.waitForRunCompletion(run.id);
    assert.equal(completed?.status, 'completed', completed?.humanPrompt);
    assert.equal(reviewPromptsByRound.length, 2);
    assert.match(reviewPromptsByRound[0], /ROUND1_STALE_VERBATIM_CONTENT/);
    assert.match(reviewPromptsByRound[1], /ROUND2_FRESH_REWORK_VERBATIM_CONTENT/, '第二轮审批放行后，下游必须实际读到第二轮新原文');
    assert.ok(!reviewPromptsByRound[1].includes('ROUND1_STALE_VERBATIM_CONTENT'), '第二轮下游不得再读到第一轮旧原文');
    assert.equal(completed?.steps[1].handoffFilePath, round2OutputPath, '下游 handoffFilePath 必须更新为第二轮交接文件');
  });
});
