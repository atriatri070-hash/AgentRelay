import { readFile } from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

export interface McpBridgeConfig {
  agentId: string;
  serverUrl: string;
  workspacePath?: string;
  tokenFile?: string;
}

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const MCP_PROTOCOL_VERSION = '2024-11-05';

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'relay_read_hub',
    description:
      '读取工作区规则、未读消息和待接棒任务。调用 relay_claim_handoff 才会领取任务。',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: {
          type: 'string',
          description: '可选：覆盖默认当前 Agent ID（默认为启动参数 --agent 指定值）',
        },
      },
    },
  },
  {
    name: 'relay_read_file',
    description:
      '按需安全读取 .agent-hub/ 下的指定文件（如 public/plan.md、direct/antigravity__codex.jsonl），禁止路径穿越。',
    inputSchema: {
      type: 'object',
      properties: {
        relPath: {
          type: 'string',
          description: '相对于 .agent-hub/ 的文件路径，例如 public/plan.md',
        },
      },
      required: ['relPath'],
    },
  },
  {
    name: 'relay_write_artifact',
    description:
      '将方案或报告写入 .agent-hub/public/<filename>，自动刷新 INDEX.md 并实时同步到 AgentRelay 控制塔。',
    inputSchema: {
      type: 'object',
      properties: {
        relPath: {
          type: 'string',
          description: '目标文件名或相对路径（写入 public/ 目录），例如 plan.md',
        },
        content: {
          type: 'string',
          description: '要写入的完整 Markdown 或文本内容',
        },
        agentId: {
          type: 'string',
          description: '可选：写入者 Agent ID',
        },
      },
      required: ['relPath', 'content'],
    },
  },
  {
    name: 'relay_post_public',
    description: '向 .agent-hub 公共区广播战报、决策或状态通知，并实时推送至控制塔。',
    inputSchema: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          description: '精简战报或广播内容',
        },
        kind: {
          type: 'string',
          enum: ['report', 'decision', 'broadcast'],
          description: '消息类型，默认 report',
        },
        agentId: {
          type: 'string',
          description: '可选：发言 Agent ID',
        },
      },
      required: ['content'],
    },
  },
  {
    name: 'relay_direct_send',
    description: '向目标 Agent 的点对点私聊/对线频道发送消息并实时同步至控制塔。',
    inputSchema: {
      type: 'object',
      properties: {
        toAgentId: {
          type: 'string',
          description: '接收方 Agent ID（如 codex / claude / antigravity / deepseek）',
        },
        content: {
          type: 'string',
          description: '私聊或对线消息正文',
        },
        roleTag: {
          type: 'string',
          enum: ['diplomat', 'counterpart', 'reviewer', 'coder', 'human'],
          description: '可选角色标签',
        },
        fromAgentId: {
          type: 'string',
          description: '可选：发送方 Agent ID',
        },
      },
      required: ['toAgentId', 'content'],
    },
  },
  {
    name: 'relay_handoff',
    description:
      '向下一位 Agent 发送交棒通知（写入待接棒便签 + 公共区交棒战报 + 控制塔桌面通知提醒）。',
    inputSchema: {
      type: 'object',
      properties: {
        toAgentId: {
          type: 'string',
          description: '下一棒接收方 Agent ID',
        },
        summary: {
          type: 'string',
          description: '本步完成摘要与对下一棒的明确指令',
        },
        artifactPath: {
          type: 'string',
          description: '可选：关键产物路径（如 .agent-hub/public/plan.md）',
        },
        idempotencyKey: { type: 'string', description: '同一次交棒重试时复用此键' },
        requestedModel: { type: 'string', description: '要求接棒者使用的模型 ID' },
        fromAgentId: {
          type: 'string',
          description: '可选：交棒发起方 Agent ID',
        },
      },
      required: ['toAgentId', 'summary'],
    },
  },
];

const claimFields = {
  taskId: { type: 'string', description: '任务 ID' },
  workspacePath: { type: 'string', description: '待命任务返回的已登记工作区，可选' },
};
const receiptFields = {
  ...claimFields,
  claimToken: { type: 'string', description: '领取时返回的凭据' },
};
MCP_TOOLS.push(
  { name: 'relay_claim_handoff', description: '领取待接棒任务并获得租约',
    inputSchema: { type: 'object', properties: { ...claimFields, workerId: { type: 'string' }, actualModel: { type: 'string' } }, required: ['taskId'] } },
  { name: 'relay_ack_handoff', description: '确认任务并提交公开的行动简报与完整交接原文。resultSummary 仅用于界面简报展示，完整长方案或含方括号代码请填入 verbatimContent 原样传递给下一棒；动态交棒需填写 nextAgentId，审查使用 lgtm 或 changes_requested。',
    inputSchema: { type: 'object', properties: { ...receiptFields,
      resultSummary: { type: 'string', description: '界面与公共区展示的精简行动简报' },
      verbatimContent: { type: 'string', description: '可选：完整的交接原文（支持任意长文与代码方括号，原样落盘并传给下一棒，不做转义）' },
      artifactPath: { type: 'string', description: '可选：关联产物路径（如 .agent-hub/public/plan.md）' },
      outcome: { type: 'string', enum: ['done', 'lgtm', 'changes_requested', 'need_human', 'handoff', 'reply'] },
      actualModel: { type: 'string' }, nextAgentId: { type: 'string' }, intent: { type: 'string' }, didWhat: { type: 'string' },
    }, required: ['taskId', 'claimToken', 'resultSummary'] } },
  { name: 'relay_fail_handoff', description: '报告交棒执行失败，确认当前执行已停止后可重新入队',
    inputSchema: { type: 'object', properties: { ...receiptFields, error: { type: 'string' }, requeue: { type: 'boolean' } }, required: ['taskId', 'claimToken', 'error'] } },
  { name: 'relay_renew_handoff', description: '延长正在执行的领取租约',
    inputSchema: { type: 'object', properties: receiptFields, required: ['taskId', 'claimToken'] } },
);
for (const tool of MCP_TOOLS) {
  tool.inputSchema.properties.workspacePath ??= claimFields.workspacePath;
}

export function parseCliArgs(argv: string[]): McpBridgeConfig {
  let agentId = process.env.AGENT_RELAY_AGENT || 'antigravity';
  let serverUrl = process.env.AGENT_RELAY_SERVER || 'http://127.0.0.1:4789';
  let workspacePath: string | undefined = process.env.AGENT_RELAY_WORKSPACE || undefined;
  let tokenFile: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--agent' && argv[i + 1]) {
      agentId = argv[++i];
    } else if (arg.startsWith('--agent=')) {
      agentId = arg.slice('--agent='.length);
    } else if (arg === '--server' && argv[i + 1]) {
      serverUrl = argv[++i];
    } else if (arg.startsWith('--server=')) {
      serverUrl = arg.slice('--server='.length);
    } else if (arg === '--workspace' && argv[i + 1]) {
      workspacePath = argv[++i];
    } else if (arg.startsWith('--workspace=')) {
      workspacePath = arg.slice('--workspace='.length);
    } else if (arg === '--token-file' && argv[i + 1]) {
      tokenFile = argv[++i];
    } else if (arg.startsWith('--token-file=')) {
      tokenFile = arg.slice('--token-file='.length);
    }
  }

  return {
    agentId: agentId.trim() || 'antigravity',
    serverUrl: serverUrl.trim().replace(/\/+$/, ''),
    workspacePath: workspacePath?.trim() || undefined,
    ...(tokenFile ? { tokenFile: path.resolve(tokenFile) } : {}),
  };
}

export async function postToControlTower(
  config: McpBridgeConfig,
  endpoint: string,
  payload: Record<string, unknown>,
  timeoutMs = 15_000,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const url = `${config.serverUrl}${endpoint}`;
  const body = config.workspacePath
    ? { workspacePath: config.workspacePath, ...payload }
    : payload;

  try {
    const { protocol, hostname } = new URL(config.serverUrl);
    if (protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(hostname)) {
      return { ok: false, status: 403, data: { error: 'MCP 桥接仅支持本机 AgentRelay 服务' } };
    }
    const dataDir = process.env.AGENT_RELAY_DATA_DIR;
    const tokenFile = config.tokenFile ?? (dataDir
      ? path.resolve(dataDir, 'mcp-token')
      : fileURLToPath(new URL('../../../data/mcp-token', import.meta.url)));
    const token = await readFile(tokenFile, 'utf8').then((value) => value.trim(), () => '');
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });

    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      // keep raw text
    }
    return { ok: res.ok, status: res.status, data: parsed };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: 0,
      data: {
        error: `无法连接本地 AgentRelay 控制塔 (${config.serverUrl})：${reason}。请先确认控制塔服务已启动（如运行 start.bat 或 npm start）。`,
      },
    };
  }
}

function makeToolResult(data: unknown, isError = false) {
  const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  };
}

export function createMcpHandler(config: McpBridgeConfig) {
  const callTool = async (name: string, args: Record<string, unknown>) => {
    const str = (key: string): string => (typeof args[key] === 'string' ? (args[key] as string) : '');
    const toolConfig = { ...config, workspacePath: str('workspacePath').trim() || config.workspacePath };

    switch (name) {
      case 'relay_read_hub': {
        const agentId = str('agentId').trim() || config.agentId;
        const res = await postToControlTower(toolConfig, '/api/mcp/read-hub', { agentId });
        return makeToolResult(res.data, !res.ok);
      }

      case 'relay_read_file': {
        const relPath = str('relPath').trim();
        if (!relPath) {
          return makeToolResult({ error: '缺少必填参数 relPath' }, true);
        }
        const res = await postToControlTower(toolConfig, '/api/mcp/read-file', { relPath });
        return makeToolResult(res.data, !res.ok);
      }

      case 'relay_write_artifact': {
        const relPath = str('relPath').trim();
        const content = typeof args.content === 'string' ? args.content : '';
        if (!relPath) {
          return makeToolResult({ error: '缺少必填参数 relPath' }, true);
        }
        const agentId = str('agentId').trim() || config.agentId;
        const res = await postToControlTower(toolConfig, '/api/mcp/write-artifact', {
          agentId,
          relPath,
          content,
        });
        return makeToolResult(res.data, !res.ok);
      }

      case 'relay_post_public': {
        const content = str('content').trim();
        if (!content) {
          return makeToolResult({ error: '缺少必填参数 content' }, true);
        }
        const agentId = str('agentId').trim() || config.agentId;
        const kind = str('kind').trim() || 'report';
        const res = await postToControlTower(toolConfig, '/api/mcp/post-public', {
          agentId,
          content,
          kind,
        });
        return makeToolResult(res.data, !res.ok);
      }

      case 'relay_direct_send': {
        const toAgentId = str('toAgentId').trim();
        const content = str('content').trim();
        if (!toAgentId || !content) {
          return makeToolResult({ error: '缺少必填参数 toAgentId 或 content' }, true);
        }
        const fromAgentId = str('fromAgentId').trim() || config.agentId;
        const roleTag = str('roleTag').trim() || undefined;
        const res = await postToControlTower(toolConfig, '/api/mcp/direct-send', {
          fromAgentId,
          toAgentId,
          content,
          ...(roleTag ? { roleTag } : {}),
        });
        return makeToolResult(res.data, !res.ok);
      }

      case 'relay_handoff': {
        const toAgentId = str('toAgentId').trim();
        const summary = str('summary').trim();
        if (!toAgentId || !summary) {
          return makeToolResult({ error: '缺少必填参数 toAgentId 或 summary' }, true);
        }
        const fromAgentId = str('fromAgentId').trim() || config.agentId;
        const artifactPath = str('artifactPath').trim() || undefined;
        const res = await postToControlTower(toolConfig, '/api/mcp/handoff', {
          fromAgentId,
          toAgentId,
          summary,
          ...(artifactPath ? { artifactPath } : {}),
          idempotencyKey: str('idempotencyKey').trim() || undefined,
          requestedModel: str('requestedModel').trim() || undefined,
        });
        return makeToolResult(res.data, !res.ok);
      }

      case 'relay_claim_handoff':
      case 'relay_ack_handoff':
      case 'relay_fail_handoff':
      case 'relay_renew_handoff': {
        const action = name.slice('relay_'.length).replace('_', '-');
        const { workspacePath: _workspacePath, ...params } = args;
        const payload = { ...params, agentId: config.agentId };
        const res = await postToControlTower(toolConfig, `/api/mcp/${action}`, payload);
        return makeToolResult(res.data, !res.ok);
      }

      default:
        return makeToolResult({ error: `未知 MCP 工具: ${name}` }, true);
    }
  };

  return async function handleMessage(msg: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const hasId = msg.id !== undefined && msg.id !== null;
    const id = msg.id ?? null;
    const method = msg.method;

    // Notifications (no id) must not produce a JSON-RPC response
    if (!hasId) {
      return null;
    }

    if (!method || typeof method !== 'string') {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32600, message: 'Invalid Request' },
      };
    }

    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: {},
          },
          serverInfo: {
            name: 'agent-relay-mcp',
            version: '0.1.0',
          },
        },
      };
    }

    if (method === 'ping') {
      return {
        jsonrpc: '2.0',
        id,
        result: {},
      };
    }

    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: MCP_TOOLS,
        },
      };
    }

    if (method === 'tools/call') {
      const params = (msg.params ?? {}) as {
        name?: unknown;
        arguments?: unknown;
      };
      if (typeof params.name !== 'string' || !params.name.trim()) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Invalid params: missing tool name' },
        };
      }
      const toolArgs =
        params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
      const result = await callTool(params.name.trim(), toolArgs);
      return {
        jsonrpc: '2.0',
        id,
        result,
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  };
}

export function startStdioServer(config: McpBridgeConfig): void {
  const handleMessage = createMcpHandler(config);

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  process.stderr.write(
    `[agent-relay-mcp] ready (agent=${config.agentId}, server=${config.serverUrl})\n`,
  );

  // Serialize line handling so responses preserve strict order
  let queue: Promise<void> = Promise.resolve();

  rl.on('line', (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;

    queue = queue.then(async () => {
      let req: JsonRpcRequest;
      try {
        req = JSON.parse(line) as JsonRpcRequest;
      } catch {
        const errResp: JsonRpcResponse = {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error' },
        };
        process.stdout.write(`${JSON.stringify(errResp)}\n`);
        return;
      }

      try {
        const resp = await handleMessage(req);
        if (resp) {
          process.stdout.write(`${JSON.stringify(resp)}\n`);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[agent-relay-mcp] error handling ${req.method}: ${message}\n`);
        if (req.id !== undefined && req.id !== null) {
          const errResp: JsonRpcResponse = {
            jsonrpc: '2.0',
            id: req.id,
            error: { code: -32603, message },
          };
          process.stdout.write(`${JSON.stringify(errResp)}\n`);
        }
      }
    });
  });

  rl.on('close', () => {
    queue.finally(() => {
      process.exit(0);
    });
  });
}

const isMainEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainEntry) {
  const config = parseCliArgs(process.argv.slice(2));
  startStdioServer(config);
}
