import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';

export const SESSION_COOKIE = 'agent_relay_session';
const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;

export function isLocalRequest(req: IncomingMessage): boolean {
  return (
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') &&
    LOOPBACK_HOST.test(req.headers.host ?? '')
  );
}

export function isConsoleOrigin(req: IncomingMessage): boolean {
  const host = req.headers.host?.toLowerCase();
  const origin = req.headers.origin?.toLowerCase();
  return origin === `http://${host}` ||
    ['http://127.0.0.1:5173', 'http://localhost:5173', 'http://[::1]:5173'].includes(origin ?? '');
}

export function matchesToken(actual: string | undefined, expected: string): boolean {
  if (!actual) return false;
  const provided = Buffer.from(actual);
  const secret = Buffer.from(expected);
  return provided.length === secret.length && timingSafeEqual(provided, secret);
}

export function hasConsoleSession(req: IncomingMessage, token: string): boolean {
  const prefix = `${SESSION_COOKIE}=`;
  const cookie = req.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));
  return matchesToken(cookie?.slice(prefix.length), token);
}

export function loadMcpCredential(dataDir: string): { token: string; tokenFile: string } {
  const tokenFile = path.resolve(dataDir, 'mcp-token');
  try {
    fs.writeFileSync(tokenFile, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
  const token = fs.readFileSync(tokenFile, 'utf8').trim();
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('本地 MCP 凭据文件无效');
  return { token, tokenFile };
}
