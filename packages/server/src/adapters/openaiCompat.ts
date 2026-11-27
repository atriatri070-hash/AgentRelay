import { normalizeTokenUsage, type AgentConfig } from '@agent-relay/shared';
import type { AdapterRunContext, AdapterRunResult, AgentAdapter } from './base.js';

export class OpenAICompatAdapter implements AgentAdapter {
  public readonly driver = 'openai-compat' as const;

  private resolveEndpoint(agent: AgentConfig): string {
    const base = (agent.apiBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
    if (base.endsWith('/chat/completions')) return base;
    return `${base}/chat/completions`;
  }

  private resolveApiKey(agent: AgentConfig): string | undefined {
    const keyRef = agent.apiKeyEnv?.trim();
    return keyRef ? process.env[keyRef] : undefined;
  }

  public async execute(ctx: AdapterRunContext): Promise<AdapterRunResult> {
    const { agent, prompt, signal, runId, stepId, turnId, onEvent } = ctx;
    const startedAtMs = Date.now();
    const endpoint = this.resolveEndpoint(agent);
    const apiKey = this.resolveApiKey(agent);
    const model = ctx.modelOverride || agent.model?.trim() || 'gpt-4o-mini';

    onEvent({
      runId,
      stepId,
      turnId,
      agentId: agent.id,
      type: 'tool_call',
      content: `调用 OpenAI 兼容接口: ${model} @ ${endpoint}`,
      meta: { turnId },
    });

    const controller = new AbortController();
    const timeoutMs = agent.timeoutMs > 0 ? agent.timeoutMs : 120_000;
    const timer = setTimeout(() => controller.abort(new Error('API 请求超时')), timeoutMs);
    const onExternalAbort = () => controller.abort(new Error('任务被中止'));
    signal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model,
          stream: false,
          messages: [
            { role: 'system', content: agent.systemPrompt },
            { role: 'user', content: prompt },
          ],
        }),
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        const msg = `OpenAI 兼容接口返回 HTTP ${res.status}: ${errBody.slice(0, 300)}`;
        onEvent({ runId, stepId, agentId: agent.id, type: 'error', content: msg });
        return { output: '', error: msg, exitCode: res.status };
      }

      const data = (await res.json()) as {
        model?: string;
        choices?: Array<{ message?: { content?: string } }>;
        usage?: {
          prompt_tokens?: unknown;
          completion_tokens?: unknown;
          prompt_tokens_details?: { cached_tokens?: unknown };
        };
      };
      // Strictly read only final public message.content; ignore reasoning_content / reasoning / thinking / thought
      const rawContent = data.choices?.[0]?.message?.content ?? '';
      const content = rawContent.replace(/<(?:think|thought|reasoning)>[\s\S]*?<\/(?:think|thought|reasoning)>/gi, '').trim();
      if (!content) {
        const msg = 'OpenAI 兼容接口返回内容为空';
        onEvent({ runId, stepId, turnId, agentId: agent.id, type: 'error', content: msg, meta: { turnId } });
        return { output: '', error: msg, exitCode: 1, durationMs: Date.now() - startedAtMs, logEventCount: 2, reconnectCount: 0 };
      }

      const usage = data.usage
        ? normalizeTokenUsage({
            inputTokens: data.usage.prompt_tokens,
            cachedInputTokens: data.usage.prompt_tokens_details?.cached_tokens,
            outputTokens: data.usage.completion_tokens,
            cachedInputSeparate: false,
            source: 'openai-compat:usage',
          })
        : undefined;

      onEvent({
        runId,
        stepId,
        turnId,
        agentId: agent.id,
        type: 'message',
        content,
        meta: { turnId },
      });

      return {
        output: content,
        summary: content.slice(0, 200),
        actualModel: typeof data.model === 'string' ? data.model : undefined,
        usage,
        durationMs: Date.now() - startedAtMs,
        logEventCount: 2,
        reconnectCount: 0,
        exitCode: 0,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onEvent({ runId, stepId, turnId, agentId: agent.id, type: 'error', content: msg, meta: { turnId } });
      return { output: '', error: msg, exitCode: -1, durationMs: Date.now() - startedAtMs, logEventCount: 2, reconnectCount: 0 };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  public async testConnectivity(agent: AgentConfig) {
    const endpoint = this.resolveEndpoint(agent);
    const modelsUrl = endpoint.replace(/\/chat\/completions$/, '/models');
    const apiKey = this.resolveApiKey(agent);
    try {
      const res = await fetch(modelsUrl, {
        method: 'GET',
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        return {
          ok: true,
          version: agent.model || 'openai-compat',
          resolvedPath: endpoint,
          message: `API 节点可达 (${res.status})`,
        };
      }
      return {
        ok: false,
        resolvedPath: endpoint,
        message: `API 端点响应异常 HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        ok: false,
        resolvedPath: endpoint,
        message: `无法连接 API 端点: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
