import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseCliArgs, postToControlTower, type McpBridgeConfig } from './index.js';

export async function waitForHandoff(config: McpBridgeConfig, modelTag?: string, timeoutMs = 25_000): Promise<unknown> {
  const workerId = randomUUID();
  let consecutiveFailures = 0;
  while (true) {
    const response = await postToControlTower(config, '/api/mcp/wait-handoff', {
      agentId: config.agentId, modelTag, workerId, timeoutMs,
    }, timeoutMs + 8_000);
    if (response.ok) {
      consecutiveFailures = 0;
      const result = response.data as { wake?: boolean; task?: unknown; claimToken?: string };
      if (result.wake === true && result.task && result.claimToken) return result;
      if (result.wake === false) continue;
      throw new Error('控制塔返回了无法识别的待命结果');
    }
    if (response.status >= 400 && response.status < 500) throw new Error(JSON.stringify(response.data));
    consecutiveFailures += 1;
    if (consecutiveFailures >= 5) throw new Error(JSON.stringify(response.data));
    await sleep(Math.min(consecutiveFailures * 750, 3_000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const modelIndex = args.indexOf('--model');
  const modelTag = modelIndex >= 0 ? args[modelIndex + 1] : undefined;
  waitForHandoff(parseCliArgs(args), modelTag).then(
    (result) => process.stdout.write(`${JSON.stringify(result)}\n`),
    (err: unknown) => {
      process.stderr.write(`[agent-relay] ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    },
  );
}
