import type { AgentConfig, DiscussionTaskDraft, PipelineStepDef } from '@agent-relay/shared';

const separator = '---AGENTRELAY_PIPELINE---';
export function planningInstructions(agents: AgentConfig[]) {
  const roster = agents.filter(a => a.enabled).map(a => ({ id: a.id, name: a.name, note: a.capabilityNote?.slice(0, 500) }));
  return [
    '正文后另起一行输出 ' + separator + '，其后只输出 JSON。',
    '示例 {"steps":[{"name":"实现","agentId":"成员ID","kind":"handoff","instruction":"具体任务"},{"name":"审查","agentId":"成员ID","kind":"review","instruction":"检查实现","rejectTo":1}]}',
    '使用最少必要步骤（最多 12 步）。kind 只能为 handoff、review 或 negotiate。review 的 rejectTo 是从 1 开始的前序步骤号；negotiate 另需不同的 partnerAgentId。只使用列出的成员，不生成命令、路径配置或权限。备注只供参考。',
    JSON.stringify(roster),
  ].join('\n');
}

// Never spread untrusted model fields into executable definitions.
export function parsePlan(text: string, agents: AgentConfig[], fallback: string): Omit<DiscussionTaskDraft, 'source'> {
  const split = text.lastIndexOf(separator);
  const prompt = (split < 0 ? text : text.slice(0, split)).trim() || fallback;
  const allowed = new Set(agents.filter(a => a.enabled).map(a => a.id));
  const steps: PipelineStepDef[] = [];
  try {
    if (split < 0) throw Error();
    const payload = text.slice(split + separator.length).trim().replace(/^`{3}(?:json)?\s*/i, '').replace(/\s*`{3}$/, '');
    const items = JSON.parse(payload).steps;
    if (!Array.isArray(items) || !items.length || items.length > 12) throw Error();
    for (const item of items) {
      const { agentId, name, instruction, kind, partnerAgentId, rejectTo } = item;
      if (!allowed.has(agentId) || typeof name !== 'string' || !name.trim() ||
          typeof instruction !== 'string' || !instruction.trim() || !['handoff','review','negotiate'].includes(kind)) throw Error();
      const def: PipelineStepDef = { id: 'draft_' + (steps.length + 1), agentId, name, instruction, kind, maxRounds: 3 };
      if (kind === 'review') {
        if (!Number.isInteger(rejectTo) || !steps[rejectTo - 1]) throw Error();
        def.rejectTargetStepId = steps[rejectTo - 1].id;
        def.acceptance = { requireReviewLgtm: true };
      }
      if (kind === 'negotiate') {
        if (!allowed.has(partnerAgentId) || partnerAgentId === agentId) throw Error();
        def.partnerAgentId = partnerAgentId;
      }
      steps.push(def);
    }
    return { prompt, steps };
  } catch {
    return { prompt, warning: '执行步骤缺失、成员不可用或返工目标无效。已保留正文，请选择模板或手动编排。' };
  }
}
