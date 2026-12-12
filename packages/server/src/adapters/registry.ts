import type { AdapterDriverType, AgentConfig } from '@agent-relay/shared';
import type { HubManager } from '../hub/hubManager.js';
import { StandbyBroker } from '../engine/standbyBroker.js';
import { AntigravityCliAdapter } from './antigravity.js';
import { DiscussionAdapterError, type AdapterRunContext, type AdapterRunResult, type AgentAdapter } from './base.js';
import { ClaudeCliAdapter } from './claude.js';
import { CodexCliAdapter } from './codex.js';
import { CustomCliAdapter } from './customCli.js';
import { DeepSeekCliAdapter } from './deepseek.js';
import { OpenAICompatAdapter } from './openaiCompat.js';
import { SimulatorAdapter } from './simulator.js';
import { StandbyBridgeAdapter } from './standbyBridge.js';

function stripTaggedReasoning(content: string): string {
  return content.replace(/<(think|thinking|thought|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
}

export class AdapterRegistry {
  private readonly adapters = new Map<AdapterDriverType, AgentAdapter>();
  public readonly simulator: SimulatorAdapter;
  public readonly standby: StandbyBroker;

  constructor(hubManager: HubManager, options?: { simDelayMs?: number }) {
    this.simulator = new SimulatorAdapter(hubManager, options?.simDelayMs ?? 35);
    this.standby = new StandbyBroker(hubManager);
    this.register(new AntigravityCliAdapter());
    this.register(new ClaudeCliAdapter());
    this.register(new CodexCliAdapter());
    this.register(new DeepSeekCliAdapter());
    this.register(new CustomCliAdapter());
    this.register(new OpenAICompatAdapter());
    this.register(new StandbyBridgeAdapter(hubManager, this.standby));
  }

  public register(adapter: AgentAdapter): void {
    this.adapters.set(adapter.driver, adapter);
  }

  public getAdapter(driver: AdapterDriverType): AgentAdapter {
    const adapter = this.adapters.get(driver);
    if (!adapter) {
      throw new Error(`未注册适配器驱动: ${driver}`);
    }
    return adapter;
  }

  public async execute(
    ctx: AdapterRunContext,
    simulationMode: boolean,
  ): Promise<AdapterRunResult> {
    if (simulationMode || ctx.agent.mode === 'simulate') {
      return this.simulator.execute(ctx);
    }
    if (ctx.discussionMode) {
      const { id, driver, permissionLevel } = ctx.agent;
      if (driver === 'standby-bridge') {
        throw new DiscussionAdapterError(`Agent ${id} 处于桌面待命桥接模式，暂不支持直接加入圆桌讨论。`);
      }
      if (permissionLevel !== 'full' && permissionLevel !== 'readonly') {
        throw new DiscussionAdapterError(`Agent ${id} 的圆桌权限必须为「完全权限」或「只读」。`);
      }
      if (permissionLevel === 'readonly' && !['codex-cli', 'claude-cli', 'antigravity-cli', 'openai-compat'].includes(driver)) {
        throw new DiscussionAdapterError(`Agent ${id} 的驱动暂不支持只读沙箱，请切换到「完全权限」或演练模式。`);
      }
    }
    const adapter = this.getAdapter(ctx.agent.driver);
    if (!ctx.discussionMode) return adapter.execute(ctx);
    const result = await adapter.execute({
      ...ctx,
      onEvent: (event) => {
        if (event.type === 'thinking') return;
        const content = stripTaggedReasoning(event.content);
        if (content.trim()) ctx.onEvent({ ...event, content });
      },
    });
    return { ...result, output: stripTaggedReasoning(result.output) };
  }

  public async testConnectivity(agent: AgentConfig) {
    if (agent.mode === 'simulate') {
      return {
        ok: true,
        version: 'simulator-v1',
        message: '当前处于演练模式 (simulate)，可直接运行免 CLI 联调',
      };
    }
    const adapter = this.getAdapter(agent.driver);
    if (adapter.testConnectivity) {
      return adapter.testConnectivity(agent);
    }
    return { ok: false, message: '该驱动未实现连通性测试' };
  }
}
