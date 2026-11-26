import type { HandoffResult } from '@agent-relay/shared';
import type { StandbyBroker } from '../engine/standbyBroker.js';
import type { HubManager } from '../hub/hubManager.js';
import type { AdapterRunContext, AdapterRunResult, AgentAdapter } from './base.js';

function plainProtocolText(text: string): string {
  return text.replace(/\[/g, '［').replace(/\]/g, '］');
}

function formatResult(result: HandoffResult): string {
  const summary = plainProtocolText(result.summary);
  const tags: Record<HandoffResult['outcome'], string> = {
    done: '[DONE]',
    lgtm: '[LGTM]',
    changes_requested: '[CHANGES_REQUESTED]',
    need_human: `[NEED_HUMAN: ${summary.replace(/\s+/g, ' ').slice(0, 500)}]`,
    handoff: `[HANDOFF @${result.nextAgentId}: ${summary.replace(/\s+/g, ' ').slice(0, 500)}]`,
    reply: '',
  };
  return [
    summary,
    result.intent && `[INTENT: ${plainProtocolText(result.intent)}]`,
    result.didWhat && `[DID: ${plainProtocolText(result.didWhat)}]`,
    tags[result.outcome],
  ].filter(Boolean).join('\n');
}

export class StandbyBridgeAdapter implements AgentAdapter {
  public readonly driver = 'standby-bridge' as const;

  constructor(private readonly hub: HubManager, private readonly broker: StandbyBroker) {}

  public async execute(ctx: AdapterRunContext): Promise<AdapterRunResult> {
    const existing = ctx.handoffTaskId ? this.hub.getHandoff(ctx.workspacePath, ctx.handoffTaskId) : undefined;
    const task = existing && existing.runId === ctx.runId && existing.stepId === ctx.stepId &&
      existing.toAgentId === ctx.agent.id && existing.turnRole === ctx.role && existing.requestedModel === ctx.modelOverride
      ? existing
      : this.hub.enqueueHandoff(ctx.workspacePath, {
          runId: ctx.runId,
          stepId: ctx.stepId,
          turnRole: ctx.role,
          fromAgentId: 'system',
          toAgentId: ctx.agent.id,
          requestedModel: ctx.modelOverride,
          modelFallbackPolicy: ctx.modelFallbackPolicy,
          summary: ctx.prompt,
        }).task;
    ctx.onHandoffChanged?.(task);
    this.broker.notify(ctx.workspacePath);
    const settled = await this.broker.waitForResult(task, (change) => ctx.onHandoffChanged?.(change), ctx.signal);
    if (!settled.result) {
      const reason = plainProtocolText(settled.error || '桌面任务未完成').replace(/\s+/g, ' ');
      return { output: `[NEED_HUMAN: ${reason}]`, exitCode: 0 };
    }
    const { result } = settled;
    return {
      output: formatResult(result),
      summary: result.summary,
      handoffContent: result.verbatimContent,
      artifactPaths: result.artifactPath ? [result.artifactPath] : undefined,
      actualModel: result.actualModel,
      exitCode: 0,
    };
  }

  public async testConnectivity(agent: AdapterRunContext['agent']) {
    const online = this.broker.listWorkers().some((worker) => worker.agentId === agent.id);
    return { ok: online, message: online ? '桌面待命端已连接' : '请打开桌面会话并运行「MCP 桥接」提供的待命指令' };
  }
}
