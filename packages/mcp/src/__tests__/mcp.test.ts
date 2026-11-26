import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  MCP_PROTOCOL_VERSION,
  createMcpHandler,
  parseCliArgs,
  type JsonRpcResponse,
} from '../index.js';
import { waitForHandoff } from '../wait-handoff.js';

function startMockControlTower() {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const url = req.url ?? '/';
      requests.push({ url, body });

      res.setHeader('Content-Type', 'application/json');
      if (url === '/api/mcp/read-hub') {
        res.end(
          JSON.stringify({
            workspacePath: body.workspacePath ?? 'E:\\Demo',
            indexContent: '# INDEX',
            rulesContent: '# Rules',
            unreadMessages: [{ seq: 1, content: 'hello' }],
            pendingHandoffs: [],
            watermark: 1,
          }),
        );
        return;
      }
      if (url === '/api/mcp/read-file') {
        res.end(JSON.stringify({ relPath: body.relPath, content: 'file-body' }));
        return;
      }
      if (url === '/api/mcp/write-artifact') {
        res.end(
          JSON.stringify({
            ok: true,
            agentId: body.agentId,
            path: `.agent-hub/public/${body.relPath}`,
          }),
        );
        return;
      }
      if (url === '/api/mcp/post-public') {
        res.end(JSON.stringify({ seq: 2, authorId: body.agentId, content: body.content }));
        return;
      }
      if (url === '/api/mcp/direct-send') {
        res.end(
          JSON.stringify({
            id: 'dm_1',
            fromAgentId: body.fromAgentId,
            toAgentId: body.toAgentId,
            content: body.content,
          }),
        );
        return;
      }
      if (url === '/api/mcp/handoff') {
        res.end(
          JSON.stringify({
            ok: true,
            handoff: {
              id: 'ho_1',
              fromAgentId: body.fromAgentId,
              toAgentId: body.toAgentId,
              summary: body.summary,
            },
          }),
        );
        return;
      }
      if (url === '/api/mcp/ack-handoff') {
        res.end(
          JSON.stringify({
            id: body.taskId,
            status: 'acked',
            result: {
              outcome: body.outcome ?? 'done',
              summary: body.resultSummary,
              verbatimContent: body.verbatimContent,
              artifactPath: body.artifactPath,
            },
          }),
        );
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'Not Found' }));
    });
  });

  return { server, requests };
}

describe('CLI 参数解析', () => {
  it('正确解析 --agent, --server, --workspace 参数', () => {
    const cfg = parseCliArgs([
      '--agent',
      'claude',
      '--server=http://127.0.0.1:4789/',
      '--workspace',
      'E:\\MyRepo',
    ]);
    assert.equal(cfg.agentId, 'claude');
    assert.equal(cfg.serverUrl, 'http://127.0.0.1:4789');
    assert.equal(cfg.workspacePath, 'E:\\MyRepo');
  });
});

describe('MCP JSON-RPC 协议与工具调度', () => {
  it('支持 initialize, notifications/initialized, ping, tools/list 与原有中继工具', async () => {
    const { server, requests } = startMockControlTower();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const serverUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const handle = createMcpHandler({
        agentId: 'antigravity',
        serverUrl,
        workspacePath: 'E:\\DemoRepo',
      });

      const initResp = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
      assert.ok(initResp);
      assert.equal(
        (initResp.result as { protocolVersion: string }).protocolVersion,
        MCP_PROTOCOL_VERSION,
      );

      // Notification must return null (no JSON-RPC reply)
      const notifResp = await handle({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      });
      assert.equal(notifResp, null);

      const pingResp = await handle({ jsonrpc: '2.0', id: 2, method: 'ping' });
      assert.deepEqual(pingResp?.result, {});

      const listResp = await handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
      const tools = (listResp?.result as { tools: Array<{ name: string }> }).tools;
      assert.deepEqual(
        tools.map((t) => t.name),
        [
          'relay_read_hub',
          'relay_read_file',
          'relay_write_artifact',
          'relay_post_public',
          'relay_direct_send',
          'relay_handoff',
          'relay_claim_handoff',
          'relay_ack_handoff',
          'relay_fail_handoff',
          'relay_renew_handoff',
        ],
      );

      // Call all 6 tools
      const r1 = await handle({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: { name: 'relay_read_hub', arguments: {} },
      });
      assert.equal((r1?.result as { isError?: boolean }).isError, undefined);

      await handle({
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'relay_read_file', arguments: { relPath: 'public/plan.md' } },
      });
      await handle({
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: {
          name: 'relay_write_artifact',
          arguments: { relPath: 'plan.md', content: '# Plan' },
        },
      });
      await handle({
        jsonrpc: '2.0',
        id: 13,
        method: 'tools/call',
        params: { name: 'relay_post_public', arguments: { content: '阶段完成', kind: 'report' } },
      });
      await handle({
        jsonrpc: '2.0',
        id: 14,
        method: 'tools/call',
        params: {
          name: 'relay_direct_send',
          arguments: { toAgentId: 'codex', content: '请审查 L12', roleTag: 'diplomat' },
        },
      });
      await handle({
        jsonrpc: '2.0',
        id: 15,
        method: 'tools/call',
        params: {
          name: 'relay_handoff',
          arguments: {
            toAgentId: 'claude',
            summary: '请按 plan.md 实现',
            artifactPath: '.agent-hub/public/plan.md',
          },
        },
      });

      assert.deepEqual(
        requests.map((r) => r.url),
        [
          '/api/mcp/read-hub',
          '/api/mcp/read-file',
          '/api/mcp/write-artifact',
          '/api/mcp/post-public',
          '/api/mcp/direct-send',
          '/api/mcp/handoff',
        ],
      );
      assert.equal(requests[0].body.agentId, 'antigravity');
      assert.equal(requests[0].body.workspacePath, 'E:\\DemoRepo');
      assert.equal(requests[5].body.fromAgentId, 'antigravity');
      assert.equal(requests[5].body.toAgentId, 'claude');

      // Verify relay_ack_handoff forwards verbatimContent (without escaping brackets) and artifactPath
      const ackTool = tools.find((t) => t.name === 'relay_ack_handoff') as unknown as {
        inputSchema: { properties: Record<string, unknown> };
      };
      assert.ok(ackTool.inputSchema.properties.verbatimContent);
      assert.ok(ackTool.inputSchema.properties.artifactPath);
      const verbatimPayload = 'const x = arr[0];\n[KEEP_RAW]\n' + '明细。'.repeat(1600);
      const ackResp = await handle({
        jsonrpc: '2.0',
        id: 16,
        method: 'tools/call',
        params: {
          name: 'relay_ack_handoff',
          arguments: {
            taskId: 'ho_1',
            claimToken: 'tok_1',
            resultSummary: '已完成修复（简报）',
            verbatimContent: verbatimPayload,
            artifactPath: '.agent-hub/public/plan.md',
            outcome: 'done',
          },
        },
      });
      assert.equal((ackResp?.result as { isError?: boolean }).isError, undefined);
      assert.equal(requests[6].url, '/api/mcp/ack-handoff');
      assert.equal(requests[6].body.resultSummary, '已完成修复（简报）');
      assert.equal(requests[6].body.verbatimContent, verbatimPayload);
      assert.equal(requests[6].body.artifactPath, '.agent-hub/public/plan.md');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('控制塔未启动时返回清晰中文错误提示而不崩溃', async () => {
    const handle = createMcpHandler({
      agentId: 'claude',
      serverUrl: 'http://127.0.0.1:1', // closed port
    });
    const resp = await handle({
      jsonrpc: '2.0',
      id: 99,
      method: 'tools/call',
      params: { name: 'relay_read_hub', arguments: {} },
    });
    const result = resp?.result as { isError?: boolean; content: Array<{ text: string }> };
    assert.equal(result.isError, true);
    assert.ok(result.content[0].text.includes('无法连接本地 AgentRelay 控制塔'));
  });
});

it('桌面待命脚本遇到空轮询会重连，领取任务后才返回', async () => {
  let polls = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      polls += 1;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(polls < 3 ? { wake: false } : { wake: true, task: { id: 'ho_ready' }, claimToken: 'receipt' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const result = await waitForHandoff({ serverUrl: `http://127.0.0.1:${address.port}`, agentId: 'antigravity' }, 'neon', 50);
    assert.equal(polls, 3);
    assert.deepEqual(result, { wake: true, task: { id: 'ho_ready' }, claimToken: 'receipt' });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe('Stdio 子进程端到端传输测试', () => {
  it('stdout 仅输出合法换行分隔 JSON-RPC，日志仅输出到 stderr', async () => {
    const { server } = startMockControlTower();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const serverUrl = `http://127.0.0.1:${addr.port}`;

    const distEntry = path.resolve(import.meta.dirname, '../../dist/index.js');
    const srcEntry = path.resolve(import.meta.dirname, '../index.ts');
    const useDist = fs.existsSync(distEntry);
    const args = useDist
      ? [distEntry, '--agent', 'codex', '--server', serverUrl]
      : ['--import', 'tsx', srcEntry, '--agent', 'codex', '--server', serverUrl];

    try {
      const child = spawn(process.execPath, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });

      const stdoutLines: string[] = [];
      let stderrText = '';
      let buf = '';

      child.stdout.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        const parts = buf.split(/\r?\n/);
        buf = parts.pop() ?? '';
        for (const p of parts) {
          if (p.trim()) stdoutLines.push(p.trim());
        }
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderrText += chunk.toString('utf8');
      });

      const sendLine = (obj: unknown) => {
        child.stdin.write(`${JSON.stringify(obj)}\n`);
      };

      sendLine({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
      sendLine({ jsonrpc: '2.0', method: 'notifications/initialized' });
      sendLine({ jsonrpc: '2.0', id: 2, method: 'ping' });
      sendLine({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'relay_read_hub', arguments: {} },
      });
      child.stdin.end();

      const exitCode = await new Promise<number | null>((resolve) => {
        child.on('close', (code) => resolve(code));
      });

      assert.equal(exitCode, 0);
      assert.ok(stderrText.includes('[agent-relay-mcp] ready'));
      assert.equal(stdoutLines.length, 3, 'notifications/initialized 不应产生响应');

      const responses = stdoutLines.map((l) => JSON.parse(l) as JsonRpcResponse);
      assert.deepEqual(
        responses.map((r) => r.id),
        [1, 2, 3],
      );
      assert.equal(
        (responses[0].result as { protocolVersion: string }).protocolVersion,
        MCP_PROTOCOL_VERSION,
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
