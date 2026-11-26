import http from 'node:http';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import type { WsEnvelope, WsMessageType } from '@agent-relay/shared';
import { AdapterRegistry } from './adapters/registry.js';
import { ConfigStore, findRepoRoot } from './config/store.js';
import { hasConsoleSession, isConsoleOrigin, isLocalRequest, loadMcpCredential, matchesToken, SESSION_COOKIE } from './config/localAccess.js';
import { EnvironmentDoctor } from './doctor/doctor.js';
import { Orchestrator } from './engine/orchestrator.js';
import { GitManager } from './hub/gitManager.js';
import { HubManager } from './hub/hubManager.js';
import { createApiRouter } from './routes/api.js';

export interface ServerAppOptions {
  dataDir?: string;
  repoRoot?: string;
  simCooldownMs?: number;
  simDelayMs?: number;
}

export interface ServerAppInstance {
  app: express.Express;
  server: http.Server;
  wss: WebSocketServer;
  store: ConfigStore;
  hubManager: HubManager;
  gitManager: GitManager;
  registry: AdapterRegistry;
  orchestrator: Orchestrator;
  doctor: EnvironmentDoctor;
  broadcast: <T>(type: WsMessageType, payload: T) => void;
  close: () => Promise<void>;
}

export function createServerApp(options?: ServerAppOptions): ServerAppInstance {
  const repoRoot = options?.repoRoot ?? findRepoRoot();
  const store = new ConfigStore({
    dataDir: options?.dataDir,
    repoRoot,
  });
  const hubManager = new HubManager();
  const gitManager = new GitManager();
  const registry = new AdapterRegistry(hubManager, {
    simDelayMs: options?.simDelayMs,
  });
  const doctor = new EnvironmentDoctor(store, registry);

  const app = express();
  const consoleToken = randomBytes(32).toString('hex');
  const mcpCredential = loadMcpCredential(store.dataDir);

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    verifyClient: ({ req }: { req: http.IncomingMessage }) =>
      isLocalRequest(req) && isConsoleOrigin(req) && hasConsoleSession(req, consoleToken),
  });

  app.use((req, res, next) => {
    if (!isLocalRequest(req) || (req.headers.origin && !isConsoleOrigin(req))) {
      res.status(403).json({ error: '仅允许本地 AgentRelay 控制台或 MCP 客户端访问' });
      return;
    }
    next();
  });
  app.post('/api/session', (req, res) => {
    if (req.get('Sec-Fetch-Site') !== 'same-origin' || req.get('X-AgentRelay-Session') !== '1') {
      res.status(403).json({ error: '请从本地 AgentRelay 页面建立会话' });
      return;
    }
    res.set('Cache-Control', 'no-store');
    res.cookie(SESSION_COOKIE, consoleToken, { httpOnly: true, sameSite: 'strict', path: '/' });
    res.sendStatus(204);
  });

  app.use('/api', (req, res, next) => {
    const isHealthCheck = req.method === 'GET' && req.path === '/health';
    const isMcpTool = req.method === 'POST' && /^\/mcp\//i.test(req.path);
    const authorized = isMcpTool
      ? matchesToken(req.get('Authorization'), `Bearer ${mcpCredential.token}`)
      : hasConsoleSession(req, consoleToken);
    if (!isHealthCheck && !authorized) {
      res.status(401).json({ error: isMcpTool ? 'MCP 本地凭据无效，请更新控制台提供的 MCP 配置' : '控制台会话未建立或已过期' });
      return;
    }
    next();
  }, express.json({ limit: '4mb' }));

  const broadcast = <T>(type: WsMessageType, payload: T): void => {
    const envelope: WsEnvelope<T> = {
      type,
      payload,
      timestamp: new Date().toISOString(),
    };
    const serialized = JSON.stringify(envelope);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  };
  registry.standby.onWorkersChanged = (workers) => broadcast('standby:updated', workers);

  wss.on('connection', (socket) => {
    const hello: WsEnvelope<{ connected: boolean }> = {
      type: 'notification',
      payload: { connected: true },
      timestamp: new Date().toISOString(),
    };
    socket.send(JSON.stringify(hello));
  });

  const orchestrator = new Orchestrator({
    store,
    hubManager,
    gitManager,
    registry,
    simCooldownMs: options?.simCooldownMs,
    callbacks: {
      onRunUpdated: (run) => broadcast('run:updated', run),
      onAgentEvent: (ev) => broadcast('agent:event', ev),
      onPublicMessage: (msg) => broadcast('hub:public_message', msg),
      onDirectMessage: (msg) => broadcast('hub:direct_message', msg),
      onIndexUpdated: (overview) => broadcast('hub:index_updated', overview),
      onNotification: (note) => broadcast('notification', note),
    },
  });

  app.use(
    '/api',
    createApiRouter({
      store,
      hubManager,
      gitManager,
      orchestrator,
      doctor,
      broadcast,
      mcpTokenFile: mcpCredential.tokenFile,
      standby: registry.standby,
    }),
  );

  // Serve built frontend if packages/web/dist exists
  const webDistDir = path.join(repoRoot, 'packages', 'web', 'dist');
  const webIndexHtml = path.join(webDistDir, 'index.html');
  if (fs.existsSync(webIndexHtml)) {
    app.use(express.static(webDistDir));
    app.use((req, res, next) => {
      if (
        req.method !== 'GET' ||
        req.path.startsWith('/api') ||
        req.path.startsWith('/ws')
      ) {
        next();
        return;
      }
      res.sendFile(webIndexHtml);
    });
  }

  const close = async (): Promise<void> => {
    await orchestrator.close();
    for (const client of wss.clients) {
      client.close();
    }
    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });
    if (server.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  };

  return {
    app,
    server,
    wss,
    store,
    hubManager,
    gitManager,
    registry,
    orchestrator,
    doctor,
    broadcast,
    close,
  };
}

const isMainEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainEntry) {
  const port = Number(process.env.PORT) || 4789;
  const instance = createServerApp();
  instance.server.listen(port, '127.0.0.1', () => {
    console.log(`[AgentRelay] Server listening on http://127.0.0.1:${port}`);
    console.log(`[AgentRelay] WebSocket endpoint at ws://127.0.0.1:${port}/ws`);
    console.log(`[AgentRelay] Data directory: ${instance.store.dataDir}`);
  });
  const shutdown = () => void instance.close().catch((err) => {
    console.error('[AgentRelay] Shutdown failed:', err);
    process.exitCode = 1;
  });
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
