import http from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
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
import { DiscussionManager } from './engine/discussionManager.js';
import { Orchestrator } from './engine/orchestrator.js';
import { GitManager } from './hub/gitManager.js';
import { HubManager } from './hub/hubManager.js';
import { createApiRouter } from './routes/api.js';

export interface ServerAppOptions {
  dataDir?: string;
  repoRoot?: string;
  server?: http.Server;
  simCooldownMs?: number;
  simDelayMs?: number;
  autoExitOnClose?: boolean;
  idleExitGraceMs?: number;
  initialConnectGraceMs?: number;
  consoleHeartbeatMs?: number;
  onShutdownRequested?: () => void;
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
  discussionManager: DiscussionManager;
  doctor: EnvironmentDoctor;
  broadcast: <T>(type: WsMessageType, payload: T) => void;
  close: () => Promise<void>;
}

const buildTimestamp = fs.statSync(new URL(import.meta.url)).mtimeMs;

function consoleBuildId(dataDir: string): string {
  return createHash('sha256')
    .update(JSON.stringify([import.meta.url, buildTimestamp, path.resolve(dataDir)]))
    .digest('hex');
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
  const buildId = consoleBuildId(store.dataDir);
  const autoExitOnClose = options?.autoExitOnClose ?? false;
  const mcpCredential = loadMcpCredential(store.dataDir);

  const server = options?.server ?? http.createServer();
  server.on('request', app);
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
    if (isHealthCheck) {
      res.set('X-AgentRelay-Build', buildId);
      res.set('X-AgentRelay-Auto-Exit', autoExitOnClose ? '1' : '0');
    }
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
  const discussionManager = new DiscussionManager(store, hubManager, registry, broadcast);

  const idleExitGraceMs = options?.idleExitGraceMs ?? 5000;
  const initialConnectGraceMs = options?.initialConnectGraceMs ?? 30000;
  const awaitingPong = new WeakSet<WebSocket>();
  const heartbeat = autoExitOnClose ? setInterval(() => {
    for (const client of wss.clients) {
      if (client.readyState !== WebSocket.OPEN || awaitingPong.has(client)) {
        client.terminate();
        continue;
      }
      awaitingPong.add(client);
      client.ping();
    }
  }, options?.consoleHeartbeatMs ?? 10_000) : undefined;
  heartbeat?.unref();
  let hadClient = false;
  let closed = false;
  let shutdownTriggered = false;
  let initialTimer: NodeJS.Timeout | undefined;
  let idleTimer: NodeJS.Timeout | undefined;
  let pollTimer: NodeJS.Timeout | undefined;
  let closePromise: Promise<void> | undefined;
  let orchestratorRef: Orchestrator | undefined;
  let closeFn: () => Promise<void> = async () => undefined;

  const clearExitTimers = () => {
    if (initialTimer) {
      clearTimeout(initialTimer);
      initialTimer = undefined;
    }
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
  };

  const triggerShutdown = () => {
    if (closed || shutdownTriggered) return;
    shutdownTriggered = true;
    clearExitTimers();
    if (options?.onShutdownRequested) {
      options.onShutdownRequested();
    } else {
      void closeFn();
    }
  };

  const evaluateIdleExit = () => {
    if (closed || shutdownTriggered) return;
    if (wss.clients.size > 0) {
      clearExitTimers();
      return;
    }
    if (!orchestratorRef?.hasActiveRuns()) {
      triggerShutdown();
      return;
    }
    if (!pollTimer) {
      const intervalMs = Math.max(10, Math.min(idleExitGraceMs, 2000));
      pollTimer = setInterval(() => {
        if (closed || shutdownTriggered) {
          clearExitTimers();
          return;
        }
        if (wss.clients.size > 0) {
          clearExitTimers();
          return;
        }
        if (!orchestratorRef?.hasActiveRuns()) {
          triggerShutdown();
        }
      }, intervalMs);
      pollTimer.unref?.();
    }
  };

  if (autoExitOnClose) {
    initialTimer = setTimeout(() => {
      initialTimer = undefined;
      if (!hadClient && wss.clients.size === 0) {
        evaluateIdleExit();
      }
    }, initialConnectGraceMs);
    initialTimer.unref?.();
  }

  wss.on('connection', (socket) => {
    socket.on('error', () => socket.terminate());
    const hello: WsEnvelope<{ connected: boolean }> = {
      type: 'notification',
      payload: { connected: true },
      timestamp: new Date().toISOString(),
    };
    socket.send(JSON.stringify(hello));

    if (autoExitOnClose) {
      hadClient = true;
      clearExitTimers();
      socket.on('pong', () => awaitingPong.delete(socket));
      socket.once('close', () => {
        queueMicrotask(() => {
          if (closed || shutdownTriggered) return;
          if (hadClient && wss.clients.size === 0 && !idleTimer && !pollTimer) {
            idleTimer = setTimeout(() => {
              idleTimer = undefined;
              evaluateIdleExit();
            }, idleExitGraceMs);
            idleTimer.unref?.();
          }
        });
      });
    }
  });

  const orchestrator = new Orchestrator({
    store,
    hubManager,
    gitManager,
    registry,
    doctor,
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
  orchestratorRef = orchestrator;

  app.use(
    '/api',
    createApiRouter({
      store,
      hubManager,
      gitManager,
      orchestrator,
      discussionManager,
      doctor,
      broadcast,
      mcpTokenFile: mcpCredential.tokenFile,
      standby: registry.standby,
      onShutdownRequested: triggerShutdown,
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
    if (closePromise) return closePromise;
    closePromise = (async () => {
      closed = true;
      clearExitTimers();
      clearInterval(heartbeat);
      await Promise.all([orchestrator.close(), discussionManager.shutdown()]);
      for (const client of wss.clients) {
        client.close();
      }
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
      if (server.listening) {
        await new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
          server.closeIdleConnections?.();
        });
      }
    })();
    return closePromise;
  };
  closeFn = close;

  return {
    app,
    server,
    wss,
    store,
    hubManager,
    gitManager,
    registry,
    orchestrator,
    discussionManager,
    doctor,
    broadcast,
    close,
  };
}

function findAppBrowserExecutable(): string | undefined {
  const pf86 = process.env['ProgramFiles(x86)'];
  const pf = process.env.ProgramW6432 || process.env.ProgramFiles;
  const localAppData = process.env.LOCALAPPDATA;
  const candidates = [
    pf86 && path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    pf && path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    pf && path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ...(localAppData ? [path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')] : []),
  ];
  return candidates.find((candidate) => candidate && fs.existsSync(candidate));
}

const isMainEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainEntry) {
  const port = Number(process.env.PORT) || 4789;
  const repoRoot = findRepoRoot();
  const dataDir = process.env.AGENT_RELAY_DATA_DIR ?? path.join(repoRoot, 'data');
  const consoleUrl = `http://127.0.0.1:${port}`;
  const cliArgs = process.argv.slice(2);
  const shouldOpenAppWindow = process.platform === 'win32' && cliArgs.includes('--app-window');
  const shouldOpenBrowser =
    process.platform === 'win32' && (shouldOpenAppWindow || cliArgs.includes('--open-browser'));
  const autoExitOnClose = cliArgs.includes('--auto-exit-on-close');

  const openDefaultBrowser = () => {
    execFile('cmd.exe', ['/d', '/c', 'start', '""', consoleUrl], {
      windowsHide: true,
      windowsVerbatimArguments: true,
    }, (err) => {
      if (err) console.warn(`[AgentRelay] Could not open the browser. Open ${consoleUrl} manually.`);
    });
  };

  const openBrowser = () => {
    if (shouldOpenAppWindow) {
      const browserExe = findAppBrowserExecutable();
      if (browserExe) {
        try {
          const child = spawn(browserExe, [`--app=${consoleUrl}`], {
            detached: true,
            stdio: 'ignore',
            windowsHide: false,
          });
          child.once('error', () => {
            console.warn(`[AgentRelay] Could not open app window with ${browserExe}, falling back to default browser.`);
            openDefaultBrowser();
          });
          child.unref();
          return;
        } catch {
          console.warn(`[AgentRelay] Could not open app window with ${browserExe}, falling back to default browser.`);
        }
      }
    }
    openDefaultBrowser();
  };

  // Claim the port before loading the store, which can recover interrupted runs.
  const server = http.createServer();
  server.once('error', async (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      if (shouldOpenBrowser) {
        const response = await fetch(`${consoleUrl}/api/health`, {
          signal: AbortSignal.timeout(1500),
          redirect: 'error',
        }).catch(() => undefined);
        if (response?.ok && response.headers.get('x-agentrelay-build') === consoleBuildId(dataDir)) {
          if (!autoExitOnClose || response.headers.get('x-agentrelay-auto-exit') === '1') {
            console.log(`[AgentRelay] Already running at ${consoleUrl}`);
            openBrowser();
            return;
          }
          console.error('[AgentRelay] The existing server is set to stay running. Stop it, then launch AgentRelay again to enable automatic exit.');
          process.exitCode = 1;
          return;
        }
      }
      console.error(`[AgentRelay] Port ${port} is already in use. Stop the existing service on this port, then start AgentRelay again.`);
    } else {
      console.error('[AgentRelay] Server error:', err);
    }
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => {
    let instance: ServerAppInstance | undefined;
    const shutdown = () => {
      if (!instance) return;
      void instance.close().catch((err) => {
        console.error('[AgentRelay] Shutdown failed:', err);
        process.exitCode = 1;
      });
    };
    instance = createServerApp({
      repoRoot,
      dataDir,
      server,
      autoExitOnClose,
      onShutdownRequested: shutdown,
    });
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    console.log(`[AgentRelay] Server listening on ${consoleUrl}`);
    console.log(`[AgentRelay] WebSocket endpoint at ws://127.0.0.1:${port}/ws`);
    console.log(`[AgentRelay] Data directory: ${instance.store.dataDir}`);
    if (shouldOpenBrowser) {
      if (!autoExitOnClose) {
        console.log('[AgentRelay] Keep this window open while using AgentRelay.');
      }
      openBrowser();
    }
  });
}
