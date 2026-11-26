import type { AdapterDriverType, AgentConfig } from '@agent-relay/shared';
import type { HubManager } from '../hub/hubManager.js';
import { StandbyBroker } from '../engine/standbyBroker.js';
import { AntigravityCliAdapter } from './antigravity.js';
import type { AdapterRunContext, AdapterRunResult, AgentAdapter } from './base.js';
import { ClaudeCliAdapter } from './claude.js';
import { CodexCliAdapter } from './codex.js';
import { CustomCliAdapter } from './customCli.js';
import { DeepSeekCliAdapter } from './deepseek.js';
import { OpenAICompatAdapter } from './openaiCompat.js';
import { SimulatorAdapter } from './simulator.js';
import { StandbyBridgeAdapter } from './standbyBridge.js';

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
    const adapter = this.getAdapter(ctx.agent.driver);
    return adapter.execute(ctx);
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
