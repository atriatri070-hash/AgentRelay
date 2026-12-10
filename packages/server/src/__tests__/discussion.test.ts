import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import type { DiscussionMessage, DiscussionRoom, DiscussionRoomSummary, WsEnvelope } from '@agent-relay/shared';
import type { AdapterRunContext, AdapterRunResult } from '../adapters/base.js';
import { DiscussionManager } from '../engine/discussionManager.js';
import { createServerApp, type ServerAppInstance } from '../index.js';

function setup(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-discussion-'));
  const workspace = fs.realpathSync.native(fs.mkdirSync(path.join(root, 'workspace'), { recursive: true })!);
  const app = createServerApp({ repoRoot: workspace, dataDir: path.join(root, 'data'), simDelayMs: 1 });
  t.after(async () => {
    try {
      await app.close();
    } finally {
      assert.equal(path.dirname(workspace), fs.realpathSync.native(root));
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  return { root, workspace, app, manager: app.discussionManager };
}

async function waitFor<T>(read: () => T | undefined): Promise<T> {
  const deadline = Date.now() + 5000;
  do {
    const value = read();
    if (value !== undefined) return value;
    await delay(10);
  } while (Date.now() < deadline);
  assert.fail('等待圆桌状态超时');
}

function settled(manager: DiscussionManager, workspace: string, id: string): Promise<DiscussionRoom> {
  return waitFor(() => {
    const room = manager.getRoom(workspace, id);
    return ['running', 'stopping'].includes(room.status) ? undefined : room;
  });
}

async function connect(app: ServerAppInstance) {
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const address = app.server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  const session = await fetch(`${origin}/api/session`, {
    method: 'POST',
    headers: { 'Sec-Fetch-Site': 'same-origin', 'X-AgentRelay-Session': '1', Origin: origin },
  });
  assert.equal(session.status, 204);
  const cookie = session.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie);
  return {
    origin,
    cookie,
    async request(route: string, method = 'GET', body?: unknown, status = 200) {
      const response = await fetch(`${origin}/api${route}`, {
        method,
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const result = await response.json();
      assert.equal(response.status, status, JSON.stringify(result));
      return result;
    },
  };
}

function scripted(
  app: ServerAppInstance,
  reply: (ctx: AdapterRunContext, index: number) => string | AdapterRunResult,
) {
  const calls: AdapterRunContext[] = [];
  for (const driver of ['antigravity-cli', 'codex-cli', 'claude-cli'] as const) {
    app.registry.register({
      driver,
      async execute(ctx) {
        const index = calls.push(ctx) - 1;
        const result = reply(ctx, index);
        if (typeof result !== 'string') return result;
        return { output: result, sessionId: ctx.resumeSessionId ?? `session-${index}`, exitCode: 0 };
      },
    });
  }
  return calls;
}

function agentIds(room: DiscussionRoom) {
  return room.messages.filter((message) => message.authorType === 'agent').map((message) => message.agentId);
}

test('话题 CRUD、索引恢复、工作区与公共信息流隔离', async (t) => {
  const { root, workspace, app, manager } = setup(t);
  const other = path.join(root, 'other');
  fs.mkdirSync(other);
  const api = await connect(app);
  assert.deepEqual(await api.request('/discussions'), []);
  const created: DiscussionRoom = await api.request('/discussions', 'POST', {}, 201);
  assert.equal(created.title, '新话题');
  assert.deepEqual(created.participants, [{ agentId: 'antigravity' }]);
  assert.equal(created.maxTurns, 6);
  assert.equal(fs.existsSync(path.join(workspace, '.agent-hub/public/feed.jsonl')), false);
  const route = `/discussions/${created.id}`;
  const saved = await api.request(route, 'PATCH', {
    title: '新标题', rolesEnabled: true, maxTurns: 20,
    participants: [{ agentId: 'claude', roleId: 'backend', model: 'my-model' }, { agentId: 'claude' }],
  });
  assert.deepEqual(saved.participants, [{ agentId: 'claude', roleId: 'backend', model: 'my-model' }]);
  assert.deepEqual(await api.request(route), saved);
  for (const invalid of [
    { maxTurns: 21 }, { maxTurns: 1.5 }, { rolesEnabled: 'false' }, { participants: [{}] },
    { participants: [{ agentId: 'unknown' }] }, { participants: [{ agentId: 'claude', roleId: 'unknown' }] },
    { participants: [{ agentId: 'claude', model: '../../invalid' }] },
  ]) await api.request(route, 'PATCH', invalid, 400);
  assert.deepEqual(await api.request(route), saved);
  await api.request('/discussions/%2e%2e%2fnope', 'GET', undefined, 400);
  await api.request('/discussions/index', 'GET', undefined, 400);

  const directory = path.join(workspace, '.agent-hub', 'discussions');
  const roomFile = path.join(directory, `${created.id}.json`);
  const indexPath = path.join(directory, 'index.json');
  fs.writeFileSync(roomFile, JSON.stringify({ ...saved, status: 'stopping', activeAgentId: 'claude' }));
  const restarted = new DiscussionManager(app.store, app.hubManager, app.registry, () => {});
  assert.deepEqual(restarted.listRooms(other), []);
  assert.throws(() => restarted.getRoom(other, created.id), /话题不存在/);
  assert.equal(restarted.listRooms(workspace)[0].status, 'stopped');
  assert.equal(restarted.getRoom(workspace, created.id).activeAgentId, undefined);
  fs.writeFileSync(indexPath, '[]');
  const listed: DiscussionRoomSummary[] = await api.request('/discussions');
  assert.equal(listed[0].title, '新标题');
  assert.deepEqual(JSON.parse(fs.readFileSync(indexPath, 'utf8')), listed);

  app.hubManager.appendPublicMessage(workspace, { authorId: 'human', authorName: '人类', kind: 'broadcast', content: '正式流水线消息' });
  const feed = path.join(workspace, '.agent-hub/public/feed.jsonl');
  const before = fs.readFileSync(feed, 'utf8');
  assert.ok(!app.hubManager.getOverview(workspace).files.some((node) => node.name === 'discussions'));
  assert.throws(() => app.hubManager.readHubFile(workspace, `discussions/${created.id}.json`), /圆桌接口/);
  assert.deepEqual(await api.request(route, 'DELETE'), { ok: true });
  assert.equal(fs.existsSync(roomFile), false);
  await api.request(route, 'GET', undefined, 404);
  assert.deepEqual(await api.request('/discussions'), []);
  assert.equal(fs.readFileSync(feed, 'utf8'), before);
  assert.deepEqual(manager.listRooms(other), []);
});

test('1v1 演练只跑一棒，往返消息与正式 Hub 文件隔离', async (t) => {
  const { workspace, app, manager } = setup(t);
  app.store.updateAgent('antigravity', { mode: 'simulate' });
  app.hubManager.appendPublicMessage(workspace, { authorId: 'human', authorName: '人类', kind: 'broadcast', content: '正式消息' });
  const publicDir = path.join(workspace, '.agent-hub/public');
  const before = ['feed.jsonl', 'plan.md', 'rules.md'].map((file) => fs.readFileSync(path.join(publicDir, file), 'utf8'));
  const { id } = manager.createRoom(workspace, { maxTurns: 12 });
  const sent = manager.sendMessage(workspace, id, { content: '讨论目标\n验收标准' });
  assert.equal(sent.room.status, 'running');
  assert.equal(sent.room.title, '讨论目标 验收标准');
  assert.equal(sent.userMessage.seq, 1);
  const room = await settled(manager, workspace, id);
  assert.equal(room.status, 'idle');
  assert.equal(room.currentTurns, 1);
  assert.equal(room.stopReason, undefined);
  assert.deepEqual(agentIds(room), ['antigravity']);
  assert.equal(room.messageCount, 2);
  assert.deepEqual(['feed.jsonl', 'plan.md', 'rules.md'].map((file) => fs.readFileSync(path.join(publicDir, file), 'utf8')), before);
});

test('多人点名优先、随后轮询，按 maxTurns 熔断并携带增量上下文', async (t) => {
  const { workspace, app, manager } = setup(t);
  const calls = scripted(app, (_ctx, index) => index === 0 ? '交给架构师 @antigravity' : `公开回复 ${index}`);
  const { id } = manager.createRoom(workspace, { maxTurns: 4, participants: [
    { agentId: 'antigravity' }, { agentId: 'codex' }, { agentId: 'claude' },
  ] });
  const sent = manager.sendMessage(workspace, id, { content: '请@codex 看看', mentionAgentIds: ['missing', 'claude'] });
  assert.deepEqual(sent.userMessage.mentions, ['claude', 'codex']);
  assert.throws(() => manager.sendMessage(workspace, id, { content: '重复提交' }), /当前正在讨论中/);
  const room = await settled(manager, workspace, id);
  assert.equal(room.status, 'idle');
  assert.match(room.stopReason!, /熔断/);
  assert.deepEqual(agentIds(room), ['claude', 'antigravity', 'codex', 'claude']);
  assert.equal(room.currentTurns, 4);
  assert.equal(calls[3].resumeSessionId, 'session-0');
  assert.match(calls[3].prompt, /新增讨论消息/);
  assert.doesNotMatch(calls[3].prompt, /请@codex 看看|交给架构师/);
  assert.match(calls[3].prompt, /公开回复 1[\s\S]*公开回复 2/);

  const next = manager.sendMessage(workspace, id, { content: '先请@codex回答', maxTurns: 1 });
  assert.equal(next.room.maxTurns, 1);
  assert.deepEqual(agentIds(await settled(manager, workspace, id)).slice(-1), ['codex']);
});

test('仅全员发言后接受共识，NEED_HUMAN 立即暂停', async (t) => {
  const { workspace, app, manager } = setup(t);
  scripted(app, (_ctx, index) => ['可行。[CONSENSUS]', '同意。\n[CONSENSUS]', '分歧待确认\n[NEED_HUMAN: 是否接受延期？] @codex'][index]);
  const { id } = manager.createRoom(workspace, { participants: [{ agentId: 'antigravity' }, { agentId: 'codex' }] });
  manager.sendMessage(workspace, id, { content: '选择实施方案' });
  const consensus = await settled(manager, workspace, id);
  assert.equal(consensus.status, 'consensus');
  assert.equal(consensus.stopReason, '参与成员已达成共识');
  assert.equal(consensus.currentTurns, 2);
  assert.deepEqual(consensus.messages.slice(1).map((message) => message.signal), ['consensus', 'consensus']);
  manager.sendMessage(workspace, id, { content: '讨论时间安排' });
  const waiting = await settled(manager, workspace, id);
  assert.equal(waiting.status, 'waiting_human');
  assert.equal(waiting.stopReason, '是否接受延期？');
  assert.equal(waiting.currentTurns, 1);
  assert.equal(waiting.messages.at(-1)?.signal, 'need_human');
});

test('角色开关保留角色，提示词与模型变更开启新会话，续接失败则回退', async (t) => {
  const { workspace, app, manager } = setup(t);
  const calls = scripted(app, (_ctx, index) => {
    if (index === 2) return { output: '', resumeFailed: true, error: '过期' };
    if (index === 4) throw new Error('续接异常');
    return '给出验收清单';
  });
  const role = app.store.getRole('backend')!;
  const { id } = manager.createRoom(workspace, { participants: [{ agentId: 'antigravity', roleId: role.id }] });
  manager.sendMessage(workspace, id, { content: '第一次提问' });
  const withoutRole = await settled(manager, workspace, id);
  assert.equal(withoutRole.participants[0].roleId, role.id);
  assert.equal(withoutRole.messages.at(-1)?.roleId, undefined);
  assert.ok(!calls[0].prompt.includes(role.prompt));
  manager.sendMessage(workspace, id, { content: '启用帽子', rolesEnabled: true });
  const withRole = await settled(manager, workspace, id);
  assert.equal(calls[1].resumeSessionId, undefined);
  assert.ok(calls[1].prompt.includes(role.prompt));
  const reply = withRole.messages.at(-1)!;
  assert.deepEqual([reply.roleId, reply.roleName, reply.roleIcon], [role.id, role.name, role.icon]);
  manager.sendMessage(workspace, id, { content: '继续讨论' });
  assert.equal((await settled(manager, workspace, id)).currentTurns, 1);
  assert.equal(calls[2].resumeSessionId, 'session-1');
  assert.equal(calls[3].resumeSessionId, undefined);
  assert.match(calls[3].prompt, /第一次提问[\s\S]*继续讨论/);
  manager.sendMessage(workspace, id, { content: '再次续接' });
  assert.equal((await settled(manager, workspace, id)).currentTurns, 1);
  assert.equal(calls[4].resumeSessionId, 'session-3');
  assert.equal(calls[5].resumeSessionId, undefined);
  manager.sendMessage(workspace, id, {
    content: '更换模型', participants: [{ agentId: 'antigravity', roleId: role.id, model: 'new-model' }],
  });
  const changedModel = await settled(manager, workspace, id);
  assert.equal(calls[6].resumeSessionId, undefined);
  assert.equal(calls[6].modelOverride, 'new-model');
  assert.equal(changedModel.messages.at(-1)?.model, 'new-model');
});

function mockCli(app: ServerAppInstance, root: string) {
  const script = path.join(root, 'mock-agy.cjs');
  const record = path.join(root, 'cli-record.jsonl');
  fs.writeFileSync(script, [
    "const fs = require('node:fs');",
    'const args = process.argv.slice(2);',
    "const prompt = args[args.indexOf('-p') + 1];",
    `fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify({ pid: process.pid, args, prompt }) + '\\n');`,
    "console.log(JSON.stringify({event:'init',conversation_id:'discussion-cli-1'}));",
    "console.log(JSON.stringify({event:'step_update',step_update:{step_type:'reasoning',text:'PRIVATE_CHAIN_STEP'}}));",
    "console.log(JSON.stringify({event:'internal',payload:{reasoning:'PRIVATE_CHAIN_UNKNOWN'}}));",
    "console.error(JSON.stringify({type:'thinking',text:'PRIVATE_CHAIN_STDERR'}));",
    "if (prompt.includes('WAIT_IN_CLI')) { setInterval(() => {}, 10000); }",
    "else if (prompt.includes('FAIL_IN_CLI')) { process.exitCode = 1; }",
    "else {",
    "  const body = prompt.includes('完整 Markdown 正文') ? '# 决策草稿\\n\\n采用方案 A。' : '公开建议';",
    "  console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'<think>PRIVATE_CHAIN_TAG</think>'+body,usage:{input_tokens:3,output_tokens:2}}}));",
    "}",
  ].join('\n'), 'utf8');
  app.store.updateAgent('antigravity', {
    command: process.execPath, mode: 'real', timeoutMs: 15_000, permissionLevel: 'full',
    argsTemplate: [script, '-p', '{{prompt}}', '--output-format', 'stream-json',
      '--mode', 'accept-edits', '--dangerously-skip-permissions', '--dangerously-example'],
  });
  return () => {
    if (!fs.existsSync(record)) return [];
    return fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as { pid: number; args: string[]; prompt: string });
  };
}

test('圆桌 Codex CLI 使用发言者和合成者的思考强度，切换与清空时开启新会话', async (t) => {
  const { root, workspace, app, manager } = setup(t);
  const record = path.join(root, 'codex-args.jsonl');
  // Node runs the workspace's `exec` script on both `exec` and `exec resume` invocations.
  fs.writeFileSync(path.join(workspace, 'exec'), [
    'const fs = require("node:fs");',
    'const args = process.argv.slice(2);',
    `const record = ${JSON.stringify(record)};`,
    'fs.appendFileSync(record, JSON.stringify(args) + "\\n");',
    'const session = args[0] === "resume" ? args.at(-2) : `discussion-codex-${fs.readFileSync(record, "utf8").trimEnd().split("\\n").length}`;',
    'console.log(JSON.stringify({type:"thread.started",thread_id:session}));',
    'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"公开建议"}}));',
    'console.log(JSON.stringify({type:"turn.completed"}));',
  ].join('\n'), 'utf8');
  app.store.updateAgent('codex', {
    command: process.execPath, mode: 'real', reasoningEffort: 'medium',
    argsTemplate: ['exec', '-c', 'model_reasoning_effort="low"', '{{prompt}}'],
  });
  const { id } = manager.createRoom(workspace, { participants: [{ agentId: 'codex', reasoningEffort: 'xhigh' }] });
  const send = async (content: string) => {
    manager.sendMessage(workspace, id, { content });
    const room = await settled(manager, workspace, id);
    assert.equal(room.status, 'idle', room.stopReason);
    return room;
  };
  const first = await send('初次讨论');
  assert.equal(first.messages.at(-1)?.reasoningEffort, 'xhigh');
  assert.ok(first.participants[0].cliSessionId);
  const resumed = await send('继续讨论');
  assert.equal(resumed.participants[0].cliSessionId, first.participants[0].cliSessionId);
  await manager.distillDiscussion(workspace, id, { target: 'plan' });

  const changed = manager.updateRoomConfig(workspace, id, { participants: [{ agentId: 'codex', reasoningEffort: 'high' }] });
  assert.equal(changed.participants[0].cliSessionId, undefined);
  const fresh = await send('切换强度');
  assert.notEqual(fresh.participants[0].cliSessionId, first.participants[0].cliSessionId);
  assert.equal(fresh.messages.at(-1)?.reasoningEffort, 'high');

  const cleared = manager.updateRoomConfig(workspace, id, { participants: [{ agentId: 'codex', reasoningEffort: '' as never }] });
  assert.equal(cleared.participants[0].reasoningEffort, undefined);
  assert.equal(cleared.participants[0].cliSessionId, undefined);
  assert.equal((await send('恢复默认')).messages.at(-1)?.reasoningEffort, 'medium');

  const args: string[][] = fs.readFileSync(record, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(args.map((argv) => argv[0] === 'resume'), [false, true, false, false, false]);
  assert.deepEqual(args.map((argv) => argv.filter((arg) => arg.startsWith('model_reasoning_effort='))),
    ['xhigh', 'xhigh', 'xhigh', 'high', 'medium'].map((effort) => [`model_reasoning_effort="${effort}"`]));
  for (const argv of args) assert.equal(argv[argv.findIndex((arg) => arg.startsWith('model_reasoning_effort=')) - 1], '-c');
});

test('停止路由立即中止真实子进程并取消后续棒，删除和 shutdown 也等待退出', async (t) => {
  const { root, workspace, app, manager } = setup(t);
  const calls = mockCli(app, root);
  const later: string[] = [];
  app.registry.register({
    driver: 'codex-cli',
    async execute(ctx) {
      later.push(ctx.agent.id);
      return { output: '后续回复' };
    },
  });
  const api = await connect(app);
  const { id } = manager.createRoom(workspace, { participants: [{ agentId: 'antigravity' }, { agentId: 'codex' }] });
  const route = `/discussions/${id}`;
  const sent = await api.request(`${route}/messages`, 'POST', { content: 'WAIT_IN_CLI' });
  assert.equal(sent.room.status, 'running');
  const first = await waitFor(() => calls()[0]);
  await api.request(`${route}/messages`, 'POST', { content: '再发送' }, 409);
  assert.equal((await api.request(`${route}/stop`, 'POST')).status, 'stopping');
  const stopped = await settled(manager, workspace, id);
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.stopReason, '已由用户手动停止');
  assert.equal(stopped.activeAgentId, undefined);
  assert.deepEqual(stopped.messages.map((message) => message.authorType), ['human']);
  assert.throws(() => process.kill(first.pid, 0), { code: 'ESRCH' });

  manager.sendMessage(workspace, id, { content: 'WAIT_IN_CLI' });
  const second = await waitFor(() => calls()[1]);
  await api.request(route, 'DELETE');
  assert.throws(() => process.kill(second.pid, 0), { code: 'ESRCH' });
  await api.request(route, 'GET', undefined, 404);

  const finalRoom = manager.createRoom(workspace, {});
  manager.sendMessage(workspace, finalRoom.id, { content: 'WAIT_IN_CLI' });
  const third = await waitFor(() => calls()[2]);
  await app.close();
  assert.throws(() => process.kill(third.pid, 0), { code: 'ESRCH' });
  assert.equal(manager.getRoom(workspace, finalRoom.id).status, 'stopped');
  assert.deepEqual(later, []);
});

test('真实 CLI 只读、公开 WS 事件与落盘无思维链，失败只保存可读提示', async (t) => {
  const { root, workspace, app, manager } = setup(t);
  const calls = mockCli(app, root);
  const api = await connect(app);
  const socket = new WebSocket(api.origin.replace('http', 'ws') + '/ws', {
    headers: { Cookie: api.cookie, Origin: api.origin },
  });
  t.after(() => socket.terminate());
  const events: WsEnvelope<Record<string, unknown>>[] = [];
  socket.on('message', (data) => events.push(JSON.parse(data.toString())));
  await once(socket, 'open');

  const { id } = manager.createRoom(workspace, {});
  manager.sendMessage(workspace, id, { content: '提出建议' });
  const room = await settled(manager, workspace, id);
  const message = room.messages.at(-1) as DiscussionMessage;
  assert.equal(message.content, '公开建议');
  assert.equal(message.usage?.totalTokens, 5);
  assert.ok(message.durationMs! > 0);
  assert.equal(room.participants[0].cliSessionId, 'discussion-cli-1');
  await waitFor(() => events.some((event) => event.type === 'discussion:message' && event.payload.id === message.id) || undefined);
  assert.ok(events.some((event) => event.type === 'discussion:stream' && event.payload.content === '公开建议'));
  assert.ok(events.some((event) => event.type === 'discussion:updated' && event.payload.id === id));
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE_CHAIN/);
  const { args, prompt } = calls()[0];
  assert.equal(args[args.indexOf('--mode') + 1], 'plan');
  assert.ok(args.includes('--sandbox'));
  assert.ok(!args.some((arg) => arg.startsWith('--dangerously-')));
  assert.match(prompt, /严禁修改或创建任何文件/);
  assert.equal(app.store.getAgent('antigravity')?.permissionLevel, 'full');

  manager.sendMessage(workspace, id, { content: 'FAIL_IN_CLI' });
  const failed = await settled(manager, workspace, id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.messages.at(-1)?.authorType, 'system');
  assert.match(failed.stopReason!, /Agent 执行失败/);
  const roomFile = path.join(workspace, '.agent-hub', 'discussions', `${id}.json`);
  assert.doesNotMatch(fs.readFileSync(roomFile, 'utf8'), /PRIVATE_CHAIN/);
});

test('沉淀只返回草稿，显式保存支持 plan、rules 与安全的自定义 Markdown', async (t) => {
  const { root, workspace, app, manager } = setup(t);
  const calls = mockCli(app, root);
  const api = await connect(app);
  const { id } = manager.createRoom(workspace, {});
  const distill = `/discussions/${id}/distill`;
  await api.request(distill, 'POST', { target: 'plan' }, 400);
  assert.equal((await api.request('/hub/plan')).content, '');
  const original = '# 原计划\n';
  const plan = await api.request('/hub/plan', 'PUT', { content: original });
  assert.deepEqual(plan, { ok: true, target: 'plan', targetPath: '.agent-hub/public/plan.md' });
  manager.sendMessage(workspace, id, { content: '讨论采用方案 A' });
  await settled(manager, workspace, id);
  const draft = await api.request(distill, 'POST', { target: 'plan', model: 'review-model', extraInstruction: '保留验收条件' });
  assert.deepEqual(draft, {
    target: 'plan', targetPath: plan.targetPath, existingContent: original,
    draftContent: '# 决策草稿\n\n采用方案 A。', synthesizerAgentId: 'antigravity',
  });
  const distillCall = calls()[1];
  assert.equal(distillCall.args[distillCall.args.indexOf('--mode') + 1], 'plan');
  assert.ok(distillCall.args.includes('--sandbox'));
  assert.ok(!distillCall.args.some((arg) => arg.startsWith('--dangerously-')));
  assert.equal(distillCall.args[distillCall.args.indexOf('--model') + 1], 'review-model');
  assert.match(distillCall.prompt, /保留验收条件[\s\S]*原计划[\s\S]*讨论采用方案 A/);
  assert.equal(app.store.getAgent('antigravity')?.permissionLevel, 'full');
  assert.equal((await api.request('/hub/plan')).content, original);

  const docs = '/hub/workspace-doc';
  await api.request(docs, 'PUT', { target: 'plan', content: draft.draftContent });
  assert.equal((await api.request('/hub/plan')).content, draft.draftContent);
  await api.request(docs, 'PUT', { target: 'rules', content: '# 新规则' });
  assert.equal(app.hubManager.getRules(workspace), '# 新规则');
  const custom = await api.request(docs, 'PUT', { target: 'custom', customPath: 'notes\\decisions.md', content: draft.draftContent });
  assert.equal(custom.targetPath, 'notes/decisions.md');
  assert.equal(fs.readFileSync(path.join(workspace, custom.targetPath), 'utf8'), draft.draftContent);

  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(workspace, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const customPath of ['../outside/new.md', '/absolute.md', 'C:\\absolute.md', 'notes/log.txt', 'notes/../other.md', 'linked/new.md']) {
    await api.request(docs, 'PUT', { target: 'custom', customPath, content: '拒绝' }, 400);
    await api.request(distill, 'POST', { target: 'custom', customPath }, 400);
  }
  assert.deepEqual(fs.readdirSync(outside), []);
  assert.equal(fs.readFileSync(path.join(workspace, '.agent-hub/public/feed.jsonl'), 'utf8'), '');
});
