import type { AgentConfig } from '@agent-relay/shared';
import {
  type AdapterRunContext,
  type AdapterRunResult,
  type AgentAdapter,
  parseSafeCliJsonOrTextLine,
  probeCliVersion,
  spawnCliProcess,
} from './base.js';

export class CustomCliAdapter implements AgentAdapter {
  public readonly driver = 'custom-cli' as const;

  public async execute(ctx: AdapterRunContext): Promise<AdapterRunResult> {
    return spawnCliProcess({
      ctx,
      parseStdoutLine: parseSafeCliJsonOrTextLine,
    });
  }

  public testConnectivity(agent: AgentConfig) {
    return probeCliVersion(agent, ['--version']);
  }
}
