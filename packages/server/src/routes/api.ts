import crypto from 'node:crypto';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import type {
  CreateRunRequest,
  DirectMessage,
  HubOverview,
  HandoffAction,
  HandoffResult,
  PipelineTemplate,
  PublicMessage,
  RelayNotification,
  ResumeRunRequest,
  RolePreset,
  WorkspaceInfo,
  WsMessageType,
} from '@agent-relay/shared';
import { buildStandbyPrompt, isModelId } from '@agent-relay/shared';
import { prepareAntigravityDesktop } from '../adapters/antigravityDesktop.js';
import type { StandbyBroker } from '../engine/standbyBroker.js';
import type { ConfigStore } from '../config/store.js';
import type { EnvironmentDoctor } from '../doctor/doctor.js';
import { DiscussionError, type DiscussionManager } from '../engine/discussionManager.js';
import type { Orchestrator } from '../engine/orchestrator.js';
import type { GitManager } from '../hub/gitManager.js';
import { HandoffConflict, type HubManager } from '../hub/hubManager.js';

export interface ApiRouterDeps {
  store: ConfigStore;
  hubManager: HubManager;
  gitManager: GitManager;
  orchestrator: Orchestrator;
  discussionManager: DiscussionManager;
  doctor: EnvironmentDoctor;
  broadcast: <T>(type: WsMessageType, payload: T) => void;
  mcpTokenFile: string;
  standby: StandbyBroker;
  onShutdownRequested?: () => void;
}

class HttpError extends Error {
  public readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch(next);
  };
}

function paramStr(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

function optionalText(value: unknown, field: string, limit: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit) {
    throw new HttpError(400, `${field} 必须为 1 到 ${limit} 个字符`);
  }
  return value.trim();
}

function requiredText(value: unknown, field: string, limit = 160): string {
  const text = optionalText(value, field, limit);
  if (!text) throw new HttpError(400, `${field} 不能为空`);
  return text;
}

export function createApiRouter(deps: ApiRouterDeps): Router {
  const { store, hubManager, gitManager, orchestrator, discussionManager, doctor, broadcast, standby } = deps;
  const router = express.Router();
  const currentWorkspace = () => store.getWorkspaceState().currentPath;
  let preparingAntigravity = false;
  const standbyConfig = (req: Request) => ({
    entryPath: path.join(store.repoRoot, 'packages', 'mcp', 'dist', 'wait-handoff.js'),
    serverUrl: `http://127.0.0.1:${req.socket.localPort || 4789}`,
    tokenFile: deps.mcpTokenFile,
  });
  const resolveMcpWorkspace = (requested: unknown): string => {
    const { currentPath, recentPaths } = store.getWorkspaceState();
    if (requested !== undefined && (typeof requested !== 'string' || !requested.trim())) {
      throw new HttpError(400, 'workspacePath 必须为有效的目录路径');
    }
    const canonicalPath = (directory: string): string | undefined => {
      try {
        const resolved = realpathSync.native(directory);
        return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
      } catch {
        return undefined;
      }
    };
    const workspace = typeof requested === 'string' ? path.resolve(requested.trim()) : currentPath;
    const canonical = canonicalPath(workspace);
    if (!canonical || ![currentPath, ...recentPaths].some((registered) => canonicalPath(registered) === canonical)) {
      throw new HttpError(403, '请先在 AgentRelay 控制台登记此工作区');
    }
    return realpathSync.native(workspace);
  };

  const buildWorkspaceInfo = async (): Promise<WorkspaceInfo> => {
    const ws = store.getWorkspaceState();
    const isGitRepo = await gitManager.isGitRepo(ws.currentPath);
    const gitBranch = isGitRepo ? await gitManager.getBranch(ws.currentPath) : undefined;
    return {
      currentPath: ws.currentPath,
      recentPaths: ws.recentPaths,
      isGitRepo,
      gitBranch,
      hubInitialized: hubManager.isInitialized(ws.currentPath),
    };
  };

  // Health
  router.get('/health', (_req, res) => {
    res.json({
      ok: true,
      status: 'healthy',
      service: '@agent-relay/server',
      nodeVersion: process.version,
      timestamp: new Date().toISOString(),
    });
  });

  router.post('/shutdown', (_req, res) => {
    const hadActiveRuns = orchestrator.hasActiveRuns();
    res.status(202).json({
      ok: true,
      shuttingDown: true,
      hadActiveRuns,
    });
    const timer = setTimeout(() => {
      deps.onShutdownRequested?.();
    }, 120);
    timer.unref?.();
  });

  // Workspace
  router.get(
    '/workspace',
    asyncHandler(async (_req, res) => {
      res.json(await buildWorkspaceInfo());
    }),
  );

  router.post(
    '/workspace',
    asyncHandler(async (req, res) => {
      const targetPath = (req.body as { path?: unknown })?.path;
      if (typeof targetPath !== 'string' || !targetPath.trim()) {
        throw new HttpError(400, '请提供有效的工作区路径 path');
      }
      const nextWs = store.setCurrentWorkspace(targetPath);
      hubManager.initHub(nextWs.currentPath);
      const overview: HubOverview = hubManager.getOverview(nextWs.currentPath);
      broadcast('hub:index_updated', overview);
      res.json(await buildWorkspaceInfo());
    }),
  );

  // Agents
  router.get('/agents', (_req, res) => {
    res.json(store.getAgents());
  });

  router.post('/agents', (req, res) => {
    const body = req.body as { id?: string; name?: string } & Record<string, unknown>;
    if (!body?.name || typeof body.name !== 'string' || !body.name.trim()) {
      throw new HttpError(400, 'Agent 名称 name 不能为空');
    }
    try {
      const created = store.createAgent(body as Parameters<ConfigStore['createAgent']>[0]);
      res.status(201).json(created);
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
  });

  router.put('/agents/:id', (req, res) => {
    const id = paramStr(req.params.id);
    try {
      const updated = store.updateAgent(id, req.body ?? {});
      doctor.invalidateAgentCache(id);
      res.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new HttpError(msg.includes('未找到') ? 404 : 400, msg);
    }
  });

  router.delete('/agents/:id', (req, res) => {
    const id = paramStr(req.params.id);
    try {
      store.deleteAgent(id);
      doctor.invalidateAgentCache(id);
      res.json({ ok: true, id });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('不可删除')) {
        throw new HttpError(403, msg);
      }
      if (msg.includes('未找到')) {
        throw new HttpError(404, msg);
      }
      throw new HttpError(400, msg);
    }
  });

  router.post(
    '/agents/:id/discover-models',
    asyncHandler(async (req, res) => {
      const id = paramStr(req.params.id);
      const body = (req.body ?? {}) as {
        command?: unknown;
        driver?: unknown;
        apiBaseUrl?: unknown;
        apiKeyEnv?: unknown;
        model?: unknown;
      };
      const overrides: Parameters<EnvironmentDoctor['discoverModels']>[1] = {};
      if (typeof body.command === 'string') overrides.command = body.command.trim();
      if (typeof body.driver === 'string') overrides.driver = body.driver as never;
      if (typeof body.apiBaseUrl === 'string') overrides.apiBaseUrl = body.apiBaseUrl.trim();
      if (typeof body.apiKeyEnv === 'string') overrides.apiKeyEnv = body.apiKeyEnv.trim();
      if (typeof body.model === 'string') overrides.model = body.model.trim();
      try {
        const result = await doctor.discoverModels(id, overrides);
        res.json(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new HttpError(msg.includes('未找到') ? 404 : 400, msg);
      }
    }),
  );

  // Role Presets ("Hats")
  router.get('/roles', (_req, res) => {
    res.json(store.getRoles());
  });

  router.post('/roles', (req, res) => {
    const body = req.body as Partial<RolePreset> & { id?: string; name?: unknown };
    if (!body?.name || typeof body.name !== 'string' || !body.name.trim()) {
      throw new HttpError(400, '角色帽子名称 name 不能为空');
    }
    try {
      const created = store.createRole({
        ...body,
        name: body.name,
      });
      res.status(201).json(created);
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
  });

  router.put('/roles/:id', (req, res) => {
    const id = paramStr(req.params.id);
    try {
      const updated = store.updateRole(id, (req.body ?? {}) as Partial<RolePreset>);
      res.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new HttpError(msg.includes('未找到') ? 404 : 400, msg);
    }
  });

  router.delete('/roles/:id', (req, res) => {
    const id = paramStr(req.params.id);
    try {
      store.deleteRole(id);
      res.json({ ok: true, id });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('不可删除')) {
        throw new HttpError(403, msg);
      }
      if (msg.includes('未找到')) {
        throw new HttpError(404, msg);
      }
      throw new HttpError(400, msg);
    }
  });

  // Doctor
  router.get(
    '/doctor',
    asyncHandler(async (_req, res) => {
      const report = await doctor.runFullCheck();
      res.json(report);
    }),
  );

  router.post(
    '/doctor/test/:id',
    asyncHandler(async (req, res) => {
      const id = paramStr(req.params.id);
      const started = Date.now();
      try {
        const check = await doctor.testSingleAgent(id);
        const latencyMs = Date.now() - started;
        res.json({
          ...check,
          ok: check.status === 'ready',
          latencyMs,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new HttpError(msg.includes('未找到') ? 404 : 400, msg);
      }
    }),
  );

  router.post(
    '/doctor/verify-execution/:id',
    asyncHandler(async (req, res) => {
      const id = paramStr(req.params.id);
      const model = optionalText((req.body as { model?: unknown } | undefined)?.model, 'model', 120);
      try {
        const result = await doctor.verifyAgentExecution(id, model);
        res.json(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new HttpError(msg.includes('未找到') ? 404 : 400, msg);
      }
    }),
  );

  // Discussion roundtable
  router.get('/discussions', (_req, res) => {
    res.json(discussionManager.listRooms(currentWorkspace()));
  });

  router.post('/discussions', (req, res) => {
    res.status(201).json(discussionManager.createRoom(currentWorkspace(), req.body ?? {}));
  });

  router.get('/discussions/:id', (req, res) => {
    res.json(discussionManager.getRoom(currentWorkspace(), paramStr(req.params.id)));
  });

  router.patch('/discussions/:id', (req, res) => {
    res.json(discussionManager.updateRoomConfig(currentWorkspace(), paramStr(req.params.id), req.body ?? {}));
  });

  router.delete('/discussions/:id', asyncHandler(async (req, res) => {
    await discussionManager.deleteRoom(currentWorkspace(), paramStr(req.params.id));
    res.json({ ok: true });
  }));

  router.post('/discussions/:id/messages', (req, res) => {
    res.json(discussionManager.sendMessage(currentWorkspace(), paramStr(req.params.id), req.body ?? {}));
  });

  router.post('/discussions/:id/pin', (req, res) => {
    res.json(discussionManager.pin(currentWorkspace(), paramStr(req.params.id), req.body));
  });
  router.post('/discussions/:id/task', asyncHandler(async (req, res) => {
    res.json(await discussionManager.task(currentWorkspace(), paramStr(req.params.id), req.body));
  }));
  router.post('/discussions/:id/ask', asyncHandler(async (req, res) => {
    res.json(await discussionManager.ask(currentWorkspace(), paramStr(req.params.id), req.body, orchestrator));
  }));
  router.post('/discussions/:id/return', asyncHandler(async (req, res) => {
    try {
      res.json(await discussionManager.returnToRun(currentWorkspace(), paramStr(req.params.id), req.body, orchestrator));
    } catch (err) {
      if (err instanceof DiscussionError) throw err;
      throw new HttpError(409, err instanceof Error ? err.message : '任务恢复失败');
    }
  }));
  router.post('/runs/:runId/discuss', (req, res) => {
    const id = paramStr(req.params.runId);
    if (orchestrator.isBusy(id)) throw new HttpError(409, '任务忙，请稍后重试');
    res.json(discussionManager.discuss(currentWorkspace(), id, req.body ?? {}));
  });

  router.post('/discussions/:id/stop', (req, res) => {
    res.json(discussionManager.stopDiscussion(currentWorkspace(), paramStr(req.params.id)));
  });

  router.post('/discussions/:id/distill', asyncHandler(async (req, res) => {
    res.json(await discussionManager.distillDiscussion(currentWorkspace(), paramStr(req.params.id), req.body ?? {}));
  }));

  // Hub
  router.get('/hub/overview', (_req, res) => {
    const ws = store.getWorkspaceState().currentPath;
    res.json(hubManager.getOverview(ws));
  });

  router.get('/hub/file', (req, res) => {
    const relPath = req.query.path;
    if (typeof relPath !== 'string' || !relPath.trim()) {
      throw new HttpError(400, '缺少查询参数 path');
    }
    const ws = store.getWorkspaceState().currentPath;
    try {
      const content = hubManager.readHubFile(ws, relPath);
      res.json({ relPath, path: relPath, content });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes('不存在') ? 404 : 400;
      throw new HttpError(status, msg);
    }
  });

  router.get('/hub/plan', (_req, res) => {
    res.json(discussionManager.readPlan(currentWorkspace()));
  });

  router.put('/hub/plan', (req, res) => {
    res.json(discussionManager.saveWorkspaceDoc(currentWorkspace(), { target: 'plan', content: req.body?.content }));
  });

  router.put('/hub/workspace-doc', (req, res) => {
    res.json(discussionManager.saveWorkspaceDoc(currentWorkspace(), req.body ?? {}));
  });

  router.put('/hub/rules', (req, res) => {
    const content = (req.body as { content?: unknown })?.content;
    if (typeof content !== 'string') {
      throw new HttpError(400, '请提供字符串类型的 rules content');
    }
    const ws = store.getWorkspaceState().currentPath;
    const updated = hubManager.updateRules(ws, content);
    broadcast('hub:index_updated', hubManager.getOverview(ws));
    res.json({ ok: true, rulesContent: updated });
  });

  router.post('/hub/broadcast', (req, res) => {
    const { content, pin } = (req.body ?? {}) as { content?: unknown; pin?: unknown };
    if (typeof content !== 'string' || !content.trim()) {
      throw new HttpError(400, '广播内容 content 不能为空');
    }
    const ws = store.getWorkspaceState().currentPath;
    const msg: PublicMessage = hubManager.appendPublicMessage(ws, {
      authorId: 'human',
      authorName: '人类指挥官',
      kind: 'broadcast',
      content,
      pinned: Boolean(pin),
    });
    broadcast('hub:public_message', msg);
    broadcast('hub:index_updated', hubManager.getOverview(ws));
    res.status(201).json(msg);
  });

  router.delete('/hub/public', (req, res) => {
    const body = (req.body ?? {}) as { keepPinned?: unknown; onlyCompletedRuns?: unknown };
    const keepPinned = body.keepPinned === true || req.query.keepPinned === 'true';
    const onlyCompletedRuns = body.onlyCompletedRuns === true || req.query.onlyCompletedRuns === 'true';
    const ws = store.getWorkspaceState().currentPath;
    const activeRunIds = onlyCompletedRuns
      ? new Set(
          store
            .getRuns()
            .filter((r) => !['completed', 'failed', 'cancelled'].includes(r.status))
            .map((r) => r.id),
        )
      : undefined;
    const result = hubManager.clearPublicMessages(ws, {
      keepPinned,
      onlyRunMessages: onlyCompletedRuns,
      excludeRunIds: activeRunIds,
    });
    broadcast('hub:index_updated', result.overview);
    res.json({ ok: true, ...result });
  });

  router.delete('/hub/public/:id', (req, res) => {
    const id = paramStr(req.params.id);
    const ws = store.getWorkspaceState().currentPath;
    try {
      const result = hubManager.deletePublicMessage(ws, id);
      broadcast('hub:index_updated', result.overview);
      res.json({ ok: true, ...result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new HttpError(msg.includes('未找到') ? 404 : 400, msg);
    }
  });

  router.get('/hub/direct/:channelId', (req, res) => {
    const channelId = paramStr(req.params.channelId);
    const ws = store.getWorkspaceState().currentPath;
    try {
      const messages = hubManager.getDirectMessages(ws, channelId);
      res.json(messages);
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
  });

  // Git
  router.get(
    '/git/diff',
    asyncHandler(async (_req, res) => {
      const ws = store.getWorkspaceState().currentPath;
      res.json(await gitManager.getDiff(ws));
    }),
  );

  router.post(
    '/git/snapshot',
    asyncHandler(async (req, res) => {
      const ws = store.getWorkspaceState().currentPath;
      const label = (req.body as { label?: string } | undefined)?.label;
      try {
        const record = await gitManager.createSnapshot(ws, label);
        res.json({
          ok: true,
          ...record,
          snapshot: record.ref,
          lastSnapshot: record.snapshotId,
        });
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : String(err));
      }
    }),
  );

  // Pipelines
  router.get('/pipelines', (_req, res) => {
    res.json(store.getPipelines());
  });

  router.post('/pipelines', (req, res) => {
    const body = req.body as Omit<PipelineTemplate, 'builtin'>;
    try {
      const saved = store.savePipeline(body);
      res.status(201).json(saved);
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
  });

  router.delete('/pipelines/:id', (req, res) => {
    const id = paramStr(req.params.id);
    try {
      store.deletePipeline(id);
      res.json({ ok: true, id });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('不可删除')) {
        throw new HttpError(403, msg);
      }
      if (msg.includes('未找到')) {
        throw new HttpError(404, msg);
      }
      throw new HttpError(400, msg);
    }
  });

  // Runs
  router.get('/runs', (_req, res) => {
    res.json(store.getRuns());
  });

  router.get('/runs/:runId/events', (req, res) => {
    const limit = req.query.limit === undefined ? 100 : Number(req.query.limit);
    const before = req.query.before === undefined ? undefined : Number(req.query.before);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200 ||
        (before !== undefined && (!Number.isSafeInteger(before) || before < 0))) {
      throw new HttpError(400, '日志分页参数无效');
    }
    const page = store.getRunEventPage(paramStr(req.params.runId), limit, before);
    if (!page) throw new HttpError(404, '运行记录不存在');
    res.json(page);
  });

  router.get('/runs/:runId', (req, res) => {
    const runId = paramStr(req.params.runId);
    const run = store.getRun(runId);
    if (!run) {
      throw new HttpError(404, `未找到运行记录 "${runId}"`);
    }
    res.json(run);
  });

  router.post(
    '/runs/preflight',
    asyncHandler(async (req, res) => {
      const body = req.body as CreateRunRequest;
      if (!body || (body.mode !== 'pipeline' && body.mode !== 'dynamic')) {
        throw new HttpError(400, 'mode 必须为 "pipeline" 或 "dynamic"');
      }
      try {
        const report = await orchestrator.preflightRun(body);
        res.json(report);
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : String(err));
      }
    }),
  );

  router.post(
    '/runs',
    asyncHandler(async (req, res) => {
      const body = req.body as CreateRunRequest;
      if (!body || (body.mode !== 'pipeline' && body.mode !== 'dynamic')) {
        throw new HttpError(400, 'mode 必须为 "pipeline" 或 "dynamic"');
      }
      try {
        if (body.discussionSource) {
          body.discussionSource = discussionManager.validateSource(body.workspacePath || currentWorkspace(), body.discussionSource);
        }
        const run = await orchestrator.startRun(body);
        res.status(201).json(run);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.startsWith('STALE_PREFLIGHT:')) {
          throw new HttpError(409, msg.replace(/^STALE_PREFLIGHT:\s*/, ''));
        }
        throw new HttpError(400, msg);
      }
    }),
  );

  router.post(
    '/runs/:runId/resume',
    asyncHandler(async (req, res) => {
      const body = (req.body ?? {}) as ResumeRunRequest;
      if (!body.action || !['approve', 'reject', 'inject'].includes(body.action)) {
        throw new HttpError(400, 'action 必须为 approve / reject / inject');
      }
      try {
        const prior = store.getRun(paramStr(req.params.runId));
        const run = await orchestrator.resumeRun(paramStr(req.params.runId), body);
        if (prior?.activeDiscussion && !run.activeDiscussion) discussionManager.dismissLink(prior);
        res.json(run);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new HttpError(msg.includes('未找到') ? 404 : 400, msg);
      }
    }),
  );

  router.post(
    '/runs/:runId/pause',
    asyncHandler(async (req, res) => {
      try {
        const prior = store.getRun(paramStr(req.params.runId));
        const run = await orchestrator.pauseRun(paramStr(req.params.runId));
        if (prior?.activeDiscussion && !run.activeDiscussion) discussionManager.dismissLink(prior);
        res.json(run);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new HttpError(msg.includes('未找到') ? 404 : 400, msg);
      }
    }),
  );

  router.post(
    '/runs/:runId/cancel',
    asyncHandler(async (req, res) => {
      try {
        const prior = store.getRun(paramStr(req.params.runId));
        const run = await orchestrator.cancelRun(paramStr(req.params.runId));
        if (prior?.activeDiscussion && !run.activeDiscussion) discussionManager.dismissLink(prior);
        res.json(run);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new HttpError(msg.includes('未找到') ? 404 : 400, msg);
      }
    }),
  );

  // --- Local MCP Bridge (/api/mcp/*) ---
  const MCP_TOOLS = [
    {
      name: 'relay_read_hub',
      description:
        '读取工作区规则、未读消息与待接棒任务，领取任务需单独调用 relay_claim_handoff',
    },
    {
      name: 'relay_read_file',
      description: '安全按需读取 .agent-hub/ 下指定相对路径文件（如 public/plan.md 或 direct/antigravity__codex.jsonl）',
    },
    {
      name: 'relay_write_artifact',
      description: '写入公共区产物文件到 .agent-hub/public/<filename>，自动刷新 INDEX.md 并同步控制塔',
    },
    {
      name: 'relay_post_public',
      description: '向公共区广场发布战报、行动简报（[INTENT]/[DID]）、决策或广播消息，实时推送至控制塔与其它 Agent',
    },
    {
      name: 'relay_direct_send',
      description: '向指定 Agent 的点对点私聊/对线频道发送消息并实时同步至控制塔',
    },
    {
      name: 'relay_handoff',
      description: '写入下一棒待接棒便签并向公共区与控制塔推送接棒桌面通知',
    },
  ];
  MCP_TOOLS.push(
    { name: 'relay_claim_handoff', description: '按任务 ID 领取任务，并返回确认所需的领取凭据' },
    { name: 'relay_ack_handoff', description: '提交任务结果并确认完成' },
    { name: 'relay_fail_handoff', description: '报告执行失败，必要时允许重新领取' },
    { name: 'relay_renew_handoff', description: '延长正在执行的领取租约' },
  );

  router.post('/agents/antigravity/desktop-standby', asyncHandler(async (req, res) => {
    const { workspacePath: requestedWorkspace, modelTag: requestedModel, confirmWorkspace } = (req.body ?? {}) as {
      workspacePath?: unknown; modelTag?: unknown; confirmWorkspace?: unknown;
    };
    const workspacePath = resolveMcpWorkspace(requestedWorkspace);
    const modelTag = optionalText(requestedModel, '模型标签', 120);
    if (modelTag && !isModelId(modelTag)) throw new HttpError(400, '待命模型标签格式无效');

    const agent = store.getAgent('antigravity');
    if (!agent?.enabled || agent.driver !== 'standby-bridge' || agent.mode !== 'real') {
      throw new HttpError(409, '请先为 Antigravity 启用真实桌面待命模式。');
    }

    const existing = standby.listWorkers().some((worker) =>
      worker.agentId === agent.id && worker.modelTag === modelTag &&
      path.relative(worker.workspacePath, workspacePath) === '',
    );
    if (existing) {
      res.json({ status: 'online', workspacePath, modelTag });
      return;
    }
    if (preparingAntigravity) throw new HttpError(409, '正在准备 Antigravity 桌面待命，请稍等。');

    const prompt = buildStandbyPrompt({ ...standbyConfig(req), agentId: agent.id, workspacePath, modelTag });
    preparingAntigravity = true;
    try {
      const result = await prepareAntigravityDesktop(store.repoRoot, store.dataDir, workspacePath, prompt, confirmWorkspace === true);
      res.json({ ...result, workspacePath, modelTag, prompt });
    } finally {
      preparingAntigravity = false;
    }
  }));

  router.get('/mcp/config', (req, res) => {
    const mcpEntryPath = path.join(store.repoRoot, 'packages', 'mcp', 'dist', 'index.js');
    const { entryPath: standbyEntryPath, serverUrl } = standbyConfig(req);

    const buildClientConfig = (agentId: string) =>
      JSON.stringify(
        {
          mcpServers: {
            'agent-relay': {
              command: 'node',
              args: [mcpEntryPath, '--agent', agentId, '--server', serverUrl, '--token-file', deps.mcpTokenFile],
            },
          },
        },
        null,
        2,
      );

    const clients = [
      {
        agentId: 'antigravity',
        name: 'Antigravity',
        configPathHint: '%USERPROFILE%\\.gemini\\antigravity\\mcp_config.json',
        mcpConfigJson: buildClientConfig('antigravity'),
        promptSnippet:
          '请先调用 MCP 工具 relay_read_hub 读取 .agent-hub/INDEX.md、rules.md 代码规范与未读增量消息；在回复中用 [INTENT: ...] 和 [DID: ...] 汇报打算干什么/实际改了什么，完成后调用 relay_write_artifact 写入方案并用 relay_handoff 交棒给下一位 Agent。',
      },
      {
        agentId: 'claude',
        name: 'Claude Desktop',
        configPathHint: '%APPDATA%\\Claude\\claude_desktop_config.json',
        mcpConfigJson: buildClientConfig('claude'),
        promptSnippet:
          '请调用 relay_read_hub 读取 rules.md 规范、最新增量与待接棒任务（如有需要再用 relay_read_file 按需读取详情）；编码完成后用 [INTENT: ...] 与 [DID: ...] 写清改动文件与注意点，调用 relay_post_public 汇报并用 relay_handoff 交棒。',
      },
      {
        agentId: 'codex',
        name: 'Codex Desktop',
        configPathHint: '%USERPROFILE%\\.codex\\config.toml (或 MCP JSON 配置)',
        mcpConfigJson: buildClientConfig('codex'),
        promptSnippet:
          '请调用 relay_read_hub 获取 rules.md 规范、当前上下文与待审查任务，禁止输出泛泛安全空话，只给可执行逐行建议，并用 [INTENT: ...] 与 [DID: ...] 汇报审查结论，通过 relay_direct_send / relay_handoff 回复。',
      },
      {
        agentId: 'deepseek',
        name: 'DeepSeek Harness',
        configPathHint: 'DeepSeek 桌面端 MCP 设置 -> 添加本地 stdio 服务',
        mcpConfigJson: buildClientConfig('deepseek'),
        promptSnippet:
          '请调用 relay_read_hub 获取 rules.md 规范、交棒测试任务与最新计划，补测验证后用 [INTENT: ...] 与 [DID: ...] 写清验证结果，调用 relay_post_public 汇报并用 relay_handoff 交棒。',
      },
    ];

    res.json({
      mcpEntryPath,
      serverUrl,
      standbyEntryPath,
      mcpTokenFile: deps.mcpTokenFile,
      tools: MCP_TOOLS,
      clients,
      roles: store.getRoles(),
    });
  });

  router.post('/mcp/read-hub', (req, res) => {
    const body = (req.body ?? {}) as { agentId?: unknown; workspacePath?: unknown };
    if (typeof body.agentId !== 'string' || !body.agentId.trim()) {
      throw new HttpError(400, 'agentId 不能为空');
    }
    const agentId = body.agentId.trim();
    const ws = resolveMcpWorkspace(body.workspacePath);

    hubManager.initHub(ws);
    const indexContent = hubManager.getIndexContent(ws);
    const rulesContent = hubManager.getRules(ws);
    const unreadMessages = hubManager.getUnreadPublicDelta(ws, agentId);
    const pendingHandoffs = hubManager.peekHandoffs(ws, agentId);
    const lastSeq = unreadMessages.at(-1)?.seq;
    const watermark = lastSeq === undefined
      ? hubManager.readState(ws).watermarks[agentId] ?? 0
      : hubManager.markPublicRead(ws, agentId, lastSeq);

    broadcast('hub:index_updated', hubManager.getOverview(ws));

    res.json({
      workspacePath: ws,
      indexContent,
      rulesContent,
      unreadMessages,
      pendingHandoffs,
      watermark,
      collaborationGuide: [
        '1. 请严格遵循 rulesContent (.agent-hub/public/rules.md) 中的项目代码规范与协作公约，先按需读取相关源码再修改，不无故加依赖。',
        '2. 请勿输出或传递原始思维链（CoT），在公开汇报与交接时使用结构化行动简报标签：',
        '   - [INTENT: 一句话说明你打算干什么]',
        '   - [DID: 简述你实际做了哪些改动、改了什么文件、遇到了什么取舍或注意点]',
        '3. 完成当前步骤后，请调用 relay_post_public 同步简报，并通过 relay_handoff 交棒给下一位 Agent。',
        '4. 通过队列接棒时，先用 relay_claim_handoff 领取。完成后用 relay_ack_handoff 回传结果，放弃执行时用 relay_fail_handoff。已由待命脚本领取的任务可直接使用它返回的凭据。',
      ].join('\n'),
    });
  });

  router.post('/mcp/read-file', (req, res) => {
    const body = (req.body ?? {}) as { relPath?: unknown; workspacePath?: unknown };
    if (typeof body.relPath !== 'string' || !body.relPath.trim()) {
      throw new HttpError(400, 'relPath 不能为空');
    }
    const ws = resolveMcpWorkspace(body.workspacePath);
    try {
      const content = hubManager.readHubFile(ws, body.relPath.trim());
      res.json({ relPath: body.relPath.trim(), content });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new HttpError(msg.includes('不存在') ? 404 : 400, msg);
    }
  });

  router.post('/mcp/write-artifact', (req, res) => {
    const body = (req.body ?? {}) as {
      agentId?: unknown;
      relPath?: unknown;
      content?: unknown;
      workspacePath?: unknown;
    };
    if (typeof body.agentId !== 'string' || !body.agentId.trim()) {
      throw new HttpError(400, 'agentId 不能为空');
    }
    if (typeof body.relPath !== 'string' || !body.relPath.trim()) {
      throw new HttpError(400, 'relPath 不能为空');
    }
    if (typeof body.content !== 'string') {
      throw new HttpError(400, 'content 必须为字符串');
    }

    const ws = resolveMcpWorkspace(body.workspacePath);
    try {
      const writtenRel = hubManager.writePublicArtifact(ws, body.relPath.trim(), body.content);
      broadcast('hub:index_updated', hubManager.getOverview(ws));
      res.json({
        ok: true,
        agentId: body.agentId.trim(),
        relPath: writtenRel,
        path: `.agent-hub/${writtenRel}`,
      });
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : String(err));
    }
  });

  router.post('/mcp/post-public', (req, res) => {
    const body = (req.body ?? {}) as {
      agentId?: unknown;
      content?: unknown;
      kind?: unknown;
      workspacePath?: unknown;
    };
    if (typeof body.agentId !== 'string' || !body.agentId.trim()) {
      throw new HttpError(400, 'agentId 不能为空');
    }
    if (typeof body.content !== 'string' || !body.content.trim()) {
      throw new HttpError(400, 'content 不能为空');
    }
    const allowedKinds = new Set(['report', 'decision', 'broadcast']);
    const kind =
      typeof body.kind === 'string' && allowedKinds.has(body.kind)
        ? (body.kind as 'report' | 'decision' | 'broadcast')
        : 'report';

    const agentId = body.agentId.trim();
    const authorName = store.getAgent(agentId)?.name ?? agentId;
    const ws = resolveMcpWorkspace(body.workspacePath);

    const msg = hubManager.appendPublicMessage(ws, {
      authorId: agentId,
      authorName,
      kind,
      content: body.content,
    });
    broadcast('hub:public_message', msg);
    broadcast('hub:index_updated', hubManager.getOverview(ws));
    res.status(201).json(msg);
  });

  router.post('/mcp/direct-send', (req, res) => {
    const body = (req.body ?? {}) as {
      fromAgentId?: unknown;
      toAgentId?: unknown;
      content?: unknown;
      roleTag?: unknown;
      workspacePath?: unknown;
    };
    if (typeof body.fromAgentId !== 'string' || !body.fromAgentId.trim()) {
      throw new HttpError(400, 'fromAgentId 不能为空');
    }
    if (typeof body.toAgentId !== 'string' || !body.toAgentId.trim()) {
      throw new HttpError(400, 'toAgentId 不能为空');
    }
    if (typeof body.content !== 'string' || !body.content.trim()) {
      throw new HttpError(400, 'content 不能为空');
    }

    const fromAgentId = body.fromAgentId.trim();
    const toAgentId = body.toAgentId.trim();
    const channelId = [fromAgentId, toAgentId].sort().join('__');
    const validTags = new Set(['diplomat', 'counterpart', 'reviewer', 'coder', 'human']);
    const roleTag =
      typeof body.roleTag === 'string' && validTags.has(body.roleTag)
        ? (body.roleTag as DirectMessage['roleTag'])
        : undefined;

    const ws = resolveMcpWorkspace(body.workspacePath);

    const dm = hubManager.appendDirectMessage(ws, {
      channelId,
      fromAgentId,
      toAgentId,
      roleTag,
      content: body.content.trim(),
    });
    broadcast('hub:direct_message', dm);
    broadcast('hub:index_updated', hubManager.getOverview(ws));
    res.status(201).json(dm);
  });

  router.post('/mcp/handoff', (req, res) => {
    const body = (req.body ?? {}) as {
      fromAgentId?: unknown;
      toAgentId?: unknown;
      summary?: unknown;
      artifactPath?: unknown;
      idempotencyKey?: unknown;
      requestedModel?: unknown;
      workspacePath?: unknown;
    };
    if (typeof body.fromAgentId !== 'string' || !body.fromAgentId.trim()) {
      throw new HttpError(400, 'fromAgentId 不能为空');
    }
    if (typeof body.toAgentId !== 'string' || !body.toAgentId.trim()) {
      throw new HttpError(400, 'toAgentId 不能为空');
    }
    if (typeof body.summary !== 'string' || !body.summary.trim()) {
      throw new HttpError(400, 'summary 不能为空');
    }

    const fromAgentId = body.fromAgentId.trim();
    const toAgentId = body.toAgentId.trim();
    const fromName = store.getAgent(fromAgentId)?.name ?? fromAgentId;
    const toName = store.getAgent(toAgentId)?.name ?? toAgentId;
    const artifactPath =
      typeof body.artifactPath === 'string' && body.artifactPath.trim()
        ? body.artifactPath.trim()
        : undefined;

    const ws = resolveMcpWorkspace(body.workspacePath);

    const { task: handoff, created } = hubManager.enqueueHandoff(ws, {
      fromAgentId,
      toAgentId,
      summary: body.summary,
      artifactPath,
      idempotencyKey: optionalText(body.idempotencyKey, 'idempotencyKey', 160),
      requestedModel: optionalText(body.requestedModel, 'requestedModel', 120),
    });
    if (!created) {
      res.json({ ok: true, handoff });
      return;
    }
    standby.notify(ws);

    const noteSuffix = artifactPath ? `（产物: ${artifactPath}）` : '';
    const publicMessage = hubManager.appendPublicMessage(ws, {
      authorId: fromAgentId,
      authorName: fromName,
      kind: 'decision',
      content: `[MCP 交棒 → @${toAgentId}] ${body.summary.trim()}${noteSuffix}`,
    });

    const notification: RelayNotification = {
      id: `notif_${crypto.randomUUID().slice(0, 8)}`,
      level: 'info',
      title: `待接棒通知: ${fromName} → ${toName}`,
      message: `请在 ${toName} 桌面端发送接棒提示词继续协作：${body.summary.trim().slice(0, 80)}`,
      timestamp: new Date().toISOString(),
    };

    broadcast('hub:public_message', publicMessage);
    broadcast('hub:index_updated', hubManager.getOverview(ws));
    broadcast('notification', notification);

    res.status(201).json({
      ok: true,
      handoff,
      publicMessage,
    });
  });

  router.get('/standby/status', (_req, res) => res.json(standby.listWorkers()));

  router.post('/mcp/wait-handoff', asyncHandler(async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const workspacePath = resolveMcpWorkspace(body.workspacePath);
    const agentId = requiredText(body.agentId, 'agentId');
    const workerId = requiredText(body.workerId, 'workerId');
    const modelTag = optionalText(body.modelTag, 'modelTag', 120);
    const timeoutMs = body.timeoutMs ?? 25_000;
    if (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs) || timeoutMs < 25 || timeoutMs > 120_000) {
      throw new HttpError(400, 'timeoutMs 必须为 25 到 120000 的整数');
    }
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    res.once('close', disconnect);
    try {
      const claim = await standby.wait({ workspacePath, agentId, workerId, modelTag }, timeoutMs, controller.signal);
      if (!controller.signal.aborted) res.json(claim ? { wake: true, ...claim } : { wake: false });
    } finally {
      res.removeListener('close', disconnect);
    }
  }));

  router.post('/mcp/claim-handoff', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const ws = resolveMcpWorkspace(body.workspacePath);
    const agentId = requiredText(body.agentId, 'agentId');
    const claim = hubManager.claimHandoff(
      ws, requiredText(body.taskId, 'taskId'), agentId,
      optionalText(body.workerId, 'workerId', 160) ?? agentId,
      optionalText(body.actualModel, 'actualModel', 120),
    );
    standby.notify(ws, claim.task);
    res.json(claim);
  });

  router.post('/mcp/ack-handoff', (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const ws = resolveMcpWorkspace(body.workspacePath);
    const agentId = requiredText(body.agentId, 'agentId');
    const outcome = (body.outcome ?? 'done') as HandoffAction;
    if (!['done', 'lgtm', 'changes_requested', 'need_human', 'handoff', 'reply'].includes(outcome)) {
      throw new HttpError(400, 'outcome 无效');
    }
    const nextAgentId = optionalText(body.nextAgentId, 'nextAgentId', 160);
    if (outcome === 'handoff' && (!nextAgentId || !/^[a-zA-Z0-9_-]+$/.test(nextAgentId))) {
      throw new HttpError(400, 'outcome=handoff 时需要有效的 nextAgentId');
    }
    let verbatimContent: string | undefined;
    if (body.verbatimContent !== undefined) {
      if (typeof body.verbatimContent !== 'string' || !body.verbatimContent.trim() || body.verbatimContent.length > 200_000) {
        throw new HttpError(400, 'verbatimContent 必须为 1 到 200000 个字符');
      }
      verbatimContent = body.verbatimContent;
    }
    const result: HandoffResult = {
      outcome, nextAgentId,
      summary: requiredText(body.resultSummary, 'resultSummary', 16_000),
      verbatimContent,
      artifactPath: optionalText(body.artifactPath, 'artifactPath', 500),
      actualModel: optionalText(body.actualModel, 'actualModel', 120),
      intent: optionalText(body.intent, 'intent', 2_000),
      didWhat: optionalText(body.didWhat, 'didWhat', 2_000),
    };
    const { task, changed } = hubManager.settleHandoff(
      ws, requiredText(body.taskId, 'taskId'), agentId, requiredText(body.claimToken, 'claimToken'), { result },
    );
    standby.notify(ws, task);
    if (changed && !task.runId) {
      const content = [result.intent && `[INTENT: ${result.intent}]`, result.didWhat && `[DID: ${result.didWhat}]`, result.summary].filter(Boolean).join('\n');
      const report = hubManager.appendPublicMessage(ws, {
        authorId: agentId, authorName: store.getAgent(agentId)?.name ?? agentId, kind: 'report', content,
      });
      broadcast('hub:public_message', report);
    }
    res.json(task);
  });

  for (const action of ['fail', 'renew'] as const) {
    router.post(`/mcp/${action}-handoff`, (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const ws = resolveMcpWorkspace(body.workspacePath);
      const { task } = hubManager.settleHandoff(
        ws, requiredText(body.taskId, 'taskId'), requiredText(body.agentId, 'agentId'),
        requiredText(body.claimToken, 'claimToken'),
        action === 'renew' ? { renew: true } : { error: requiredText(body.error, 'error', 2_000), requeue: body.requeue === true },
      );
      standby.notify(ws, task);
      res.json(task);
    });
  }

  // Error handler for API router
  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HandoffConflict) {
      res.status(409).json({ error: err.message });
      return;
    }
    if (err instanceof HttpError || err instanceof DiscussionError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : '服务器内部错误';
    res.status(500).json({ error: message });
  });

  return router;
}
