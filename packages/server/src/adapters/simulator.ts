import { sleepWithSignal } from '../engine/guardrails.js';
import type { HubManager } from '../hub/hubManager.js';
import type { AdapterRunContext, AdapterRunResult } from './base.js';

export class SimulatorAdapter {
  private readonly stepDelayMs: number;
  private readonly hubManager: HubManager;

  constructor(hubManager: HubManager, stepDelayMs = 35) {
    this.hubManager = hubManager;
    this.stepDelayMs = stepDelayMs;
  }

  private async emitAndPause(
    ctx: AdapterRunContext,
    type: 'activity' | 'tool_call' | 'message' | 'file_changed',
    content: string,
    meta?: Record<string, unknown>,
  ): Promise<void> {
    await sleepWithSignal(this.stepDelayMs, ctx.signal);
    ctx.onEvent({
      runId: ctx.runId,
      stepId: ctx.stepId,
      agentId: ctx.agent.id,
      type,
      content,
      meta,
    });
  }

  private async emitIntent(ctx: AdapterRunContext, intent: string): Promise<void> {
    await this.emitAndPause(ctx, 'activity', intent, {
      phase: 'intent',
      roleId: ctx.roleId,
      roleName: ctx.roleName,
      roleIcon: ctx.roleIcon,
    });
  }

  private async emitDoneBrief(ctx: AdapterRunContext, didWhat: string): Promise<void> {
    await this.emitAndPause(ctx, 'activity', didWhat, {
      phase: 'done',
      roleId: ctx.roleId,
      roleName: ctx.roleName,
      roleIcon: ctx.roleIcon,
    });
  }

  private writePlanArtifact(ctx: AdapterRunContext, title: string, body: string): string {
    const planContent = [
      `# ${title}`,
      '',
      `- 任务目标: ${ctx.userPrompt || '自动化协作演练'}`,
      `- 负责 Agent: ${ctx.agent.name} (${ctx.agent.id})`,
      ctx.roleName ? `- 担任角色: ${ctx.roleIcon ?? ''} ${ctx.roleName}`.trim() : '',
      `- 运行 ID: ${ctx.runId}`,
      '',
      body,
      '',
    ]
      .filter(Boolean)
      .join('\n');

    const relPath = this.hubManager.writePublicArtifact(
      ctx.workspacePath,
      'plan.md',
      planContent,
    );
    return `.agent-hub/${relPath}`;
  }

  private formatRolePrefix(ctx: AdapterRunContext): string {
    return ctx.roleName ? `[${ctx.roleIcon ?? '🎭'} ${ctx.roleName}] ` : '';
  }

  public async execute(ctx: AdapterRunContext): Promise<AdapterRunResult> {
    const simSessionId = ctx.resumeSessionId || `sim_sess_${ctx.stepId}`;
    if (ctx.resumeSessionId && (ctx.userPrompt ?? '').includes('[SIM_RESUME_FAIL]')) {
      return {
        output: '',
        sessionId: ctx.resumeSessionId,
        resumeFailed: true,
        error: `模拟原会话 (${ctx.resumeSessionId}) 续接失败：历史线程已失效`,
        exitCode: 1,
      };
    }
    const res = await this.executeInner(ctx);
    return {
      ...res,
      sessionId: res.sessionId ?? simSessionId,
    };
  }

  private async executeInner(ctx: AdapterRunContext): Promise<AdapterRunResult> {
    const round = ctx.round ?? 1;
    const { agent, kind, role, mode, userPrompt = '' } = ctx;
    const rolePrefix = this.formatRolePrefix(ctx);

    if (ctx.discussionMode) {
      if (ctx.discussionMode === 'distill' && ctx.prompt.includes('---AGENTRELAY_PIPELINE---')) {
        const steps = [{name:'实施与验证', kind:'handoff', agentId:agent.id, instruction:'执行用户确认的任务并提供验收证据'}];
        return { output: [userPrompt, '---AGENTRELAY_PIPELINE---', JSON.stringify({ steps })].join('\n'), exitCode:0 };
      }
      const output = ctx.discussionMode === 'distill'
        ? '# 圆桌沉淀草稿（演练）\n\n请根据讨论确认目标、待决定事项与验收标准。'
        : `${rolePrefix}建议先明确预期结果和验收标准，再逐项验证「${userPrompt.slice(0, 60)}」。`;
      await this.emitAndPause(ctx, 'message', output);
      return { output, exitCode: 0 };
    }

    if (userPrompt.includes('[SIM_NEED_HUMAN]') && round === 1 && agent.id === 'antigravity') {
      const intent = `${rolePrefix}检查敏感变更标识并决定是否需要人类指挥官确认。`;
      const didWhat = '已扫描用户指令并检测到敏感变更标记 [SIM_NEED_HUMAN]，暂停流水线等待人工拍板。';
      await this.emitIntent(ctx, intent);
      await this.emitAndPause(ctx, 'tool_call', '检查 .agent-hub/INDEX.md 与任务安全标识');
      await this.emitDoneBrief(ctx, didWhat);
      const msg = [
        `[INTENT: ${intent}]`,
        `[DID: ${didWhat}]`,
        '[NEED_HUMAN: 检测到敏感变更标识，请人类确认是否继续执行？]',
      ].join('\n');
      await this.emitAndPause(ctx, 'message', msg);
      return { output: msg, summary: '请求人工确认', exitCode: 0 };
    }

    // 1. Negotiate mode (Diplomat vs Counterpart)
    if (kind === 'negotiate') {
      if (role === 'counterpart') {
        if (round === 1) {
          const intent = `${rolePrefix}读取外交官首轮提问并起草对「${userPrompt.slice(0, 30)}」的初步反馈。`;
          const didWhat = '输出了第 1 轮初步反馈（包含泛泛安全提示，待外交官约束校验）。';
          await this.emitIntent(ctx, intent);
          await this.emitAndPause(ctx, 'tool_call', '分析上下文并起草初步安全意见');
          await this.emitDoneBrief(ctx, didWhat);
          // Intentionally output generic safety fluff so Antigravity intercepts & redirects
          const fluffMsg = [
            `[INTENT: ${intent}]`,
            `[DID: ${didWhat}]`,
            '为了确保系统安全性，建议加强输入校验、遵循安全最佳实践并请注意潜在安全风险，具体实现请结合实际业务场景评估。',
          ].join('\n');
          await this.emitAndPause(ctx, 'message', fluffMsg);
          return { output: fluffMsg, summary: 'Round 1 安全空话（待外交官纠偏）', exitCode: 0 };
        }

        const intent = `${rolePrefix}根据外交官纠偏要求，定位目标文件与行号并给出 Unified Diff。`;
        const didWhat =
          '已取消泛泛表述，给出 src/routes/api.ts (L42-L58) 与 src/hub/hubManager.ts (L210-L224) 的逐行可执行改造 Diff 并达成共识。';
        await this.emitIntent(ctx, intent);
        await this.emitAndPause(ctx, 'tool_call', '根据外交官纠偏要求定位目标文件与行号');
        await this.emitDoneBrief(ctx, didWhat);
        const concreteMsg = [
          `[INTENT: ${intent}]`,
          `[DID: ${didWhat}]`,
          '已按约束取消泛泛表述，给出可执行逐行改动方案：',
          '1. `src/routes/api.ts` (L42-L58): 对请求体字段显式校验类型与非空约束，失败返回 400 JSON。',
          '2. `src/hub/hubManager.ts` (L210-L224): `resolveSafePath` 强制检查 `path.relative` 禁止 `..` 与绝对路径穿越。',
          '```diff',
          '- const target = path.join(hubDir, relPath);',
          '+ const target = this.resolveSafePath(hubDir, relPath);',
          '```',
          '[LGTM] [PUBLIC_NOTE: Codex 已输出逐行可执行方案并与外交官达成一致]',
        ].join('\n');
        await this.emitAndPause(ctx, 'message', concreteMsg);
        return { output: concreteMsg, summary: '输出逐行可执行方案并 LGTM', exitCode: 0 };
      }

      // Diplomat
      if (!ctx.prompt.includes('对方已输出可执行方案')) {
        const intent = `${rolePrefix}读取公共区规范与历史消息，向 @${ctx.partnerAgentId ?? 'codex'} 发起第 ${round} 轮去空话约束谈判。`;
        const didWhat = `已向 @${ctx.partnerAgentId ?? 'codex'} 发出明确硬约束，要求返回精确到文件、行号与 Diff 的方案。`;
        await this.emitIntent(ctx, intent);
        await this.emitAndPause(ctx, 'tool_call', '装载外交官硬性约束：禁止空洞安全免责声明');
        await this.emitDoneBrief(ctx, didWhat);
        const askText =
          round === 1
            ? `请 @${ctx.partnerAgentId ?? 'codex'} 针对「${userPrompt.slice(0, 60)}」直接给出精确到文件、行号与 diff 的可执行修改方案，禁止输出泛泛安全空话。`
            : `请 @${ctx.partnerAgentId ?? 'codex'} 严格按上述纠偏要求补充具体文件行号与 Unified Diff，禁止重复泛泛安全空话。`;
        const askMsg = [`[INTENT: ${intent}]`, `[DID: ${didWhat}]`, askText].join('\n');
        await this.emitAndPause(ctx, 'message', askMsg);
        return {
          output: askMsg,
          summary: round === 1 ? '外交官发起首轮约束谈判' : '外交官追问可执行 Diff',
          exitCode: 0,
        };
      }

      const intent = `${rolePrefix}验收对手方逐行方案并将定稿计划写入 .agent-hub/public/plan.md。`;
      await this.emitIntent(ctx, intent);
      const planPath = this.writePlanArtifact(
        ctx,
        '外交官对线落地计划 (Negotiated Plan)',
        [
          '## 对线达成清单',
          '- `src/routes/api.ts`: 严格参数校验与错误码映射',
          '- `src/hub/hubManager.ts`: 路径穿越防护与 30 行轻索引刷新',
          '- `src/__tests__/engine.test.ts`: 补充边界验证测试用例',
        ].join('\n'),
      );
      await this.emitAndPause(ctx, 'file_changed', `已更新 ${planPath}`, { filePath: planPath });
      const didWhat = `已验收对方逐行改造方案，写入 ${planPath}，交由下一棒直接编码落地。`;
      await this.emitDoneBrief(ctx, didWhat);
      const doneMsg = [
        `[INTENT: ${intent}]`,
        `[DID: ${didWhat}]`,
        `已验收对方逐行方案并写入 ${planPath}。[LGTM] [PUBLIC_NOTE: 外交官对线完成，方案已落盘 plan.md]`,
      ].join('\n');
      await this.emitAndPause(ctx, 'message', doneMsg);
      return { output: doneMsg, summary: '外交官达成共识并写入 plan.md', exitCode: 0 };
    }

    // 2. Review mode
    if (kind === 'review') {
      const intent = `${rolePrefix}检查最近 Git Diff 与实现改动，核对边界条件与可执行问题 (round=${round})。`;
      await this.emitIntent(ctx, intent);
      await this.emitAndPause(ctx, 'tool_call', '执行 git diff --stat 检查最新代码变更');
      if (round === 1 && !ctx.forceLgtmInSim) {
        const didWhat =
          '审查发现 2 处真实缺陷（src/engine/guardrails.ts L38 AbortSignal 清理、src/hub/hubManager.ts L120 行数钳制），已打回修改。';
        await this.emitDoneBrief(ctx, didWhat);
        const rejectMsg = [
          `[INTENT: ${intent}]`,
          `[DID: ${didWhat}]`,
          '代码审查发现 2 处需修复问题：',
          '1. `src/engine/guardrails.ts` L38: 冷却等待期间未响应 AbortSignal，需增加中止监听清理定时器。',
          '2. `src/hub/hubManager.ts` L120: `INDEX.md` 行数需显式钳制 <= 30 行。',
          '[CHANGES_REQUESTED] [PUBLIC_NOTE: 审查第 1 轮提出具体行级修改意见并打回修复]',
        ].join('\n');
        await this.emitAndPause(ctx, 'message', rejectMsg);
        return { output: rejectMsg, summary: '第 1 轮审查打回修改', exitCode: 0 };
      }

      const didWhat = '已逐项复核修复后的改动与边界处理，未发现遗留阻塞问题，确认通过审查。';
      await this.emitDoneBrief(ctx, didWhat);
      const passMsg = [
        `[INTENT: ${intent}]`,
        `[DID: ${didWhat}]`,
        '复核全部修改项均已落地，边界防护与测试覆盖完整。',
        '[LGTM] [PUBLIC_NOTE: 代码审查通过 (LGTM)]',
      ].join('\n');
      await this.emitAndPause(ctx, 'message', passMsg);
      return { output: passMsg, summary: '代码审查通过 [LGTM]', exitCode: 0 };
    }

    // 3. Dynamic mode
    if (mode === 'dynamic') {
      if (agent.id === 'antigravity') {
        const intent = `${rolePrefix}拆解「${userPrompt.slice(0, 40)}」并输出架构计划至 plan.md，随后交棒编码。`;
        await this.emitIntent(ctx, intent);
        const planPath = this.writePlanArtifact(
          ctx,
          '动态协作架构方案 (Dynamic Plan)',
          '## 任务拆解\n1. 由 Claude Code 实现核心逻辑与接口契约\n2. 由 Codex 完成边界审查并输出验收结论',
        );
        await this.emitAndPause(ctx, 'file_changed', `写入 ${planPath}`, { filePath: planPath });
        const didWhat = `已完成需求拆解并写入 ${planPath}，交棒给 @claude 实施编码。`;
        await this.emitDoneBrief(ctx, didWhat);
        const out = [
          `[INTENT: ${intent}]`,
          `[DID: ${didWhat}]`,
          `架构方案已写入 ${planPath}，交由 Claude Code 实施。[HANDOFF @claude: 请按 plan.md 实现核心功能] [PUBLIC_NOTE: Antigravity 完成拆解并交棒 @claude]`,
        ].join('\n');
        await this.emitAndPause(ctx, 'message', out);
        return { output: out, summary: '规划完成并交棒 @claude', exitCode: 0 };
      }

      if (agent.id === 'claude') {
        const intent = `${rolePrefix}读取 plan.md 并落地核心模块代码与类型对齐。`;
        await this.emitIntent(ctx, intent);
        await this.emitAndPause(ctx, 'tool_call', '读取 .agent-hub/public/plan.md 并编写模块代码');
        await this.emitAndPause(ctx, 'file_changed', '模拟更新目标源码文件 src/core/handler.ts', {
          filePath: 'src/core/handler.ts',
        });
        const didWhat = '已实现 src/core/handler.ts 核心逻辑并完成类型对齐，交棒给 @codex 进行边界审查。';
        await this.emitDoneBrief(ctx, didWhat);
        const out = [
          `[INTENT: ${intent}]`,
          `[DID: ${didWhat}]`,
          '已完成核心功能编码与类型对齐。[HANDOFF @codex: 请审查边界条件与异常处理] [PUBLIC_NOTE: Claude 完成编码并交棒 @codex]',
        ].join('\n');
        await this.emitAndPause(ctx, 'message', out);
        return { output: out, summary: '实现完成并交棒 @codex', exitCode: 0 };
      }

      if (agent.id === 'codex') {
        const intent = `${rolePrefix}审查 src/core/handler.ts 参数校验与异常处理路径。`;
        await this.emitIntent(ctx, intent);
        await this.emitAndPause(ctx, 'tool_call', '审查 src/core/handler.ts 边界条件');
        const didWhat = '已核查 src/core/handler.ts L12-L48 参数校验与错误返回，确认无缺陷并完结动态流程。';
        await this.emitDoneBrief(ctx, didWhat);
        const out = [
          `[INTENT: ${intent}]`,
          `[DID: ${didWhat}]`,
          '已核查 `src/core/handler.ts` L12-L48 参数校验与错误返回，无缺陷。[DONE] [PUBLIC_NOTE: Codex 审查完毕，动态流全部完成]',
        ].join('\n');
        await this.emitAndPause(ctx, 'message', out);
        return { output: out, summary: 'Codex 验收完成 [DONE]', exitCode: 0 };
      }

      const intent = `${rolePrefix}读取上下文并执行动态节点任务。`;
      const didWhat = `${agent.name} 已完成当前动态节点处理并确认结果可交付。`;
      await this.emitIntent(ctx, intent);
      await this.emitDoneBrief(ctx, didWhat);
      const genericDynamic = [
        `[INTENT: ${intent}]`,
        `[DID: ${didWhat}]`,
        `[DONE] [PUBLIC_NOTE: ${agent.name} 完成动态节点处理]`,
      ].join('\n');
      await this.emitAndPause(ctx, 'message', genericDynamic);
      return { output: genericDynamic, summary: '动态节点完成', exitCode: 0 };
    }

    // 4. Standard pipeline handoff steps
    if (agent.id === 'antigravity') {
      const intent = `${rolePrefix}读取 .agent-hub/INDEX.md 与公共区规范，拆解需求并输出 plan.md。`;
      await this.emitIntent(ctx, intent);
      await this.emitAndPause(ctx, 'tool_call', '读取 .agent-hub/public/rules.md 与工作区目录结构');
      const planPath = this.writePlanArtifact(
        ctx,
        '标准开发技术计划 (Plan)',
        [
          '## 实施步骤',
          '1. 保持 `packages/shared` 契约不动，在服务端实现业务流转',
          '2. 控制 `.agent-hub/INDEX.md` 在 30 行以内并维护增量游标',
          '3. 补齐自动化单元测试验证',
        ].join('\n'),
      );
      await this.emitAndPause(ctx, 'file_changed', `更新 ${planPath}`, { filePath: planPath });
      const didWhat = `已完成需求拆解并将实施步骤写入 ${planPath}，注意保持 shared 契约稳定。`;
      await this.emitDoneBrief(ctx, didWhat);
      const msg = [
        `[INTENT: ${intent}]`,
        `[DID: ${didWhat}]`,
        `技术拆解已完成并更新 ${planPath}。[DONE] [PUBLIC_NOTE: Antigravity 输出技术计划至 plan.md]`,
      ].join('\n');
      await this.emitAndPause(ctx, 'message', msg);
      return { output: msg, summary: '已输出 plan.md', exitCode: 0 };
    }

    if (agent.id === 'claude') {
      const intent =
        round > 1
          ? `${rolePrefix}按审查打回意见逐条修复边界处理与索引行数问题。`
          : `${rolePrefix}读取 plan.md 并按项目规范编写核心实现代码。`;
      await this.emitIntent(ctx, intent);
      await this.emitAndPause(
        ctx,
        'tool_call',
        round > 1
          ? '根据 Codex [CHANGES_REQUESTED] 意见逐条修复代码'
          : '读取 plan.md 并执行代码编写',
      );
      await this.emitAndPause(ctx, 'file_changed', '更新实现文件 src/engine/orchestrator.ts', {
        filePath: 'src/engine/orchestrator.ts',
      });
      const didWhat =
        round > 1
          ? '已修复 src/engine/guardrails.ts AbortSignal 定时器清理与 src/hub/hubManager.ts 30 行索引截断，留待复审。'
          : '已按 plan.md 更新 src/engine/orchestrator.ts 实现核心流转逻辑，保持最小变更集。';
      await this.emitDoneBrief(ctx, didWhat);
      const msg =
        round > 1
          ? [
              `[INTENT: ${intent}]`,
              `[DID: ${didWhat}]`,
              '已逐条修复审查意见：补充 AbortSignal 定时器清理与 30 行索引截断。[DONE] [PUBLIC_NOTE: Claude 完成打回修复]',
            ].join('\n')
          : [
              `[INTENT: ${intent}]`,
              `[DID: ${didWhat}]`,
              '核心功能代码已按计划落地完成。[DONE] [PUBLIC_NOTE: Claude 完成核心编码]',
            ].join('\n');
      await this.emitAndPause(ctx, 'message', msg);
      return { output: msg, summary: round > 1 ? '打回问题已修复' : '编码实现完成', exitCode: 0 };
    }

    if (agent.id === 'deepseek') {
      const intent = `${rolePrefix}针对当前改动补充并运行单元测试，检查异常路径覆盖率。`;
      await this.emitIntent(ctx, intent);
      await this.emitAndPause(ctx, 'tool_call', '运行单元测试套件并检查边界覆盖率');
      const didWhat = '已运行单元测试套件并验证 Hub 游标、协议解析、打回与熔断路径全部通过。';
      await this.emitDoneBrief(ctx, didWhat);
      const msg = [
        `[INTENT: ${intent}]`,
        `[DID: ${didWhat}]`,
        '单元测试全量通过（覆盖 Hub 游标、协议解析、打回与熔断路径）。[DONE] [PUBLIC_NOTE: DeepSeek 测试验收通过]',
      ].join('\n');
      await this.emitAndPause(ctx, 'message', msg);
      return { output: msg, summary: '测试验收通过', exitCode: 0 };
    }

    const intent = `${rolePrefix}读取最新任务上下文并执行当前步骤。`;
    const didWhat = `${agent.name} 已完成本步执行并生成可交接产物。`;
    await this.emitIntent(ctx, intent);
    await this.emitAndPause(ctx, 'tool_call', `${agent.name} 执行任务步骤`);
    await this.emitDoneBrief(ctx, didWhat);
    const fallbackMsg = [
      `[INTENT: ${intent}]`,
      `[DID: ${didWhat}]`,
      `${agent.name} 已完成本步处理。[DONE] [PUBLIC_NOTE: ${agent.name} 步骤完成]`,
    ].join('\n');
    await this.emitAndPause(ctx, 'message', fallbackMsg);
    return { output: fallbackMsg, summary: `${agent.name} 完成`, exitCode: 0 };
  }
}
