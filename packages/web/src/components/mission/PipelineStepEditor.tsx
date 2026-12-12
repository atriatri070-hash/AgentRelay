import { ArrowDown, ArrowUp, Check, FileText, Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import type {
  AgentConfig,
  CodexReasoningEffort,
  PipelineStepDef,
  PipelineStepKind,
  RolePreset,
} from '@agent-relay/shared';
import { getAgentVisual } from '../../utils/agentStyle';
import { RoleIcon } from '../ui/RoleIcon';
import { CustomSelect } from '../ui/Select';
import { ModelInput } from './MissionWidgets';
import { STEP_KIND_OPTIONS } from './missionUtils';

interface PipelineStepEditorProps {
  steps: PipelineStepDef[];
  agents: AgentConfig[];
  roles: RolePreset[];
  isModified: boolean;
  expandedInstructions: Record<string, boolean>;
  onToggleInstruction: (stepId: string) => void;
  onUpdateStep: (stepId: string, updater: (step: PipelineStepDef) => PipelineStepDef) => void;
  onMoveStep: (index: number, delta: -1 | 1) => void;
  onRemoveStep: (stepId: string) => void;
  onAddStep: () => void;
  onReset: () => void;
  saveTemplate: {
    open: boolean;
    name: string;
    description: string;
    saving: boolean;
    error: string | null;
    onToggle: () => void;
    onNameChange: (value: string) => void;
    onDescriptionChange: (value: string) => void;
    onSave: () => Promise<void>;
    onCancel: () => void;
  };
}

export function PipelineStepEditor({
  steps,
  agents,
  roles,
  isModified,
  expandedInstructions,
  onToggleInstruction,
  onUpdateStep,
  onMoveStep,
  onRemoveStep,
  onAddStep,
  onReset,
  saveTemplate,
}: PipelineStepEditorProps) {
  return (
    <div className="rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-elevated)]/80 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
          <span>本轮 Agent、模型与角色</span>
          <span className="rounded-full bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
            共 {steps.length} 步
          </span>
          {isModified && (
            <span className="rounded-full bg-[var(--accent-primary-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent-primary)]">
              已定制编排
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={saveTemplate.onToggle}
            className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          >
            <Save className="h-3 w-3" />
            另存为模板
          </button>
          <button
            type="button"
            onClick={onReset}
            disabled={!isModified}
            className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <RotateCcw className="h-3 w-3" />
            重置默认阵型
          </button>
        </div>
      </div>

      {saveTemplate.open && (
        <div className="mb-2.5 space-y-2 rounded-[var(--radius-sm)] border border-[var(--accent-primary)]/40 bg-[var(--bg-surface)] p-2.5">
          <div className="grid grid-cols-1 gap-2 @2xl:grid-cols-[1fr_1.4fr_auto]">
            <input
              type="text"
              maxLength={80}
              value={saveTemplate.name}
              onChange={(e) => saveTemplate.onNameChange(e.target.value)}
              placeholder="新模板名称（必填）"
              className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
            />
            <input
              type="text"
              maxLength={200}
              value={saveTemplate.description}
              onChange={(e) => saveTemplate.onDescriptionChange(e.target.value)}
              placeholder="模板简介（可选）"
              className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
            />
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={saveTemplate.saving}
                onClick={() => void saveTemplate.onSave()}
                className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
              >
                <Check className="h-3 w-3" />
                {saveTemplate.saving ? '保存中...' : '保存'}
              </button>
              <button
                type="button"
                onClick={saveTemplate.onCancel}
                className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                取消
              </button>
            </div>
          </div>
          {saveTemplate.error && (
            <p className="text-[11px] text-[var(--status-danger)]">{saveTemplate.error}</p>
          )}
        </div>
      )}

      <div className="space-y-1.5">
        {steps.map((s, idx) => {
          const effectiveAgent = agents.find((a) => a.id === s.agentId);
          const defaultRoleId = s.defaultRoleId ?? '';
          const vis = getAgentVisual(s.agentId, agents);
          const selectableAgents = agents.filter(
            (a) => a.enabled || a.id === s.agentId,
          );
          const partnerSelectableAgents = agents.filter(
            (a) => a.enabled || a.id === (s.partnerAgentId || 'codex'),
          );
          const isInstructionExpanded = Boolean(expandedInstructions[s.id]);
          const earlierSteps = steps.slice(0, idx);

          return (
            <div
              key={s.id}
              className="space-y-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2"
            >
              <div className="grid grid-cols-1 items-center gap-2 @lg:grid-cols-2 @[860px]:grid-cols-[minmax(0,1.4fr)_minmax(0,0.9fr)_minmax(0,1fr)_minmax(0,1.1fr)_auto]">
                <div className="flex min-w-0 items-center gap-1.5 @lg:col-span-2 @[860px]:col-span-1">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-[var(--bg-elevated)] font-mono text-[10px] text-[var(--text-muted)]">
                    {idx + 1}
                  </span>
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: vis.color }}
                  />
                  <input
                    type="text"
                    maxLength={80}
                    aria-label={`第 ${idx + 1} 步名称`}
                    value={s.name}
                    placeholder="输入步骤名称"
                    onChange={(e) =>
                      onUpdateStep(s.id, (step) => ({ ...step, name: e.target.value }))
                    }
                    className="min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-xs font-medium text-[var(--text-primary)] outline-none placeholder:text-[var(--text-disabled)] focus:border-[var(--border-focus)]"
                  />
                </div>

                <CustomSelect
                  ariaLabel={`${s.name || `第 ${idx + 1} 步`} 类型`}
                  value={s.kind}
                  onChange={(nextValue) => {
                    const nextKind = nextValue as PipelineStepKind;
                    onUpdateStep(s.id, (step) => {
                      const fallbackPartner =
                        step.partnerAgentId ||
                        agents.find((a) => a.enabled && a.id === 'codex')?.id ||
                        agents.find((a) => a.enabled && a.id !== step.agentId)?.id ||
                        'codex';
                      return {
                        ...step,
                        kind: nextKind,
                        partnerAgentId:
                          nextKind === 'negotiate'
                            ? fallbackPartner
                            : nextKind === 'handoff'
                              ? undefined
                              : step.partnerAgentId,
                        partnerModel: nextKind === 'negotiate' ? step.partnerModel : undefined,
                        rejectTargetStepId:
                          nextKind === 'review' ? step.rejectTargetStepId : undefined,
                        retryOnGateFailure:
                          nextKind === 'review' ? step.retryOnGateFailure : undefined,
                      };
                    });
                  }}
                  options={STEP_KIND_OPTIONS.map((opt) => ({
                    value: opt.value,
                    label: opt.label,
                  }))}
                />

                <CustomSelect
                  ariaLabel={`${s.name || `第 ${idx + 1} 步`} 执行 Agent`}
                  value={s.agentId}
                  onChange={(nextId) => {
                    onUpdateStep(s.id, (step) => ({
                      ...step,
                      agentId: nextId,
                      defaultModel: undefined,
                    }));
                  }}
                  className={
                    effectiveAgent && !effectiveAgent.enabled
                      ? 'border-[var(--status-warning)]/60 text-[var(--status-warning)]'
                      : ''
                  }
                  options={selectableAgents.map((ag) => ({
                    value: ag.id,
                    label: `${ag.name}${!ag.enabled ? ' (未启用)' : ''}`,
                    icon: (
                      <span
                        className="inline-block h-2 w-2 rounded-full"
                        style={{ backgroundColor: getAgentVisual(ag.id, agents).color }}
                      />
                    ),
                  }))}
                />

                <CustomSelect
                  ariaLabel={`${s.name || `第 ${idx + 1} 步`} 所戴角色帽子`}
                  value={defaultRoleId}
                  onChange={(nextRole) => {
                    onUpdateStep(s.id, (step) => ({
                      ...step,
                      defaultRoleId: nextRole || undefined,
                    }));
                  }}
                  options={[
                    { value: '', label: '跟随 Agent 默认帽子' },
                    ...roles.map((r) => ({
                      value: r.id,
                      label: r.name,
                      icon: (
                        <RoleIcon
                          icon={r.icon}
                          roleId={r.id}
                          className="h-3.5 w-3.5 opacity-80"
                        />
                      ),
                    })),
                  ]}
                />

                <div className="flex shrink-0 items-center justify-end gap-1">
                  <button
                    type="button"
                    title="上移"
                    aria-label={`上移 ${s.name || `第 ${idx + 1} 步`}`}
                    disabled={idx === 0}
                    onClick={() => onMoveStep(idx, -1)}
                    className="shrink-0 rounded border border-[var(--border-default)] bg-[var(--bg-input)] p-1 text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    <ArrowUp className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    title="下移"
                    aria-label={`下移 ${s.name || `第 ${idx + 1} 步`}`}
                    disabled={idx === steps.length - 1}
                    onClick={() => onMoveStep(idx, 1)}
                    className="shrink-0 rounded border border-[var(--border-default)] bg-[var(--bg-input)] p-1 text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    <ArrowDown className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    title="展开/收起步骤指令"
                    aria-label={`编辑 ${s.name || `第 ${idx + 1} 步`} 指令`}
                    onClick={() => onToggleInstruction(s.id)}
                    className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-1.5 py-1 text-[10px] transition ${
                      isInstructionExpanded || s.instruction.trim()
                        ? 'border-[var(--accent-primary)]/50 bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                        : 'border-[var(--border-default)] bg-[var(--bg-input)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <FileText className="h-3 w-3 shrink-0" />
                    <span>指令</span>
                  </button>
                  <button
                    type="button"
                    title={steps.length <= 1 ? '至少保留 1 个步骤' : '删除此步'}
                    aria-label={`删除 ${s.name || `第 ${idx + 1} 步`}`}
                    disabled={steps.length <= 1}
                    onClick={() => onRemoveStep(s.id)}
                    className="shrink-0 rounded border border-[var(--border-default)] bg-[var(--bg-input)] p-1 text-[var(--text-secondary)] transition hover:border-[var(--status-danger)]/50 hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-end gap-3 pl-6 empty:hidden">
                <ModelInput
                  agent={effectiveAgent}
                  label="执行模型"
                  value={s.defaultModel ?? ''}
                  onChange={(model) =>
                    onUpdateStep(s.id, (step) => ({
                      ...step,
                      defaultModel: model || undefined,
                    }))
                  }
                />

                {effectiveAgent?.driver === 'codex-cli' && (
                  <div className="min-w-[130px] text-[11px] text-[var(--text-secondary)]">
                    <div className="mb-1">思考强度</div>
                    <CustomSelect
                      ariaLabel={`${s.name || `第 ${idx + 1} 步`} 思考强度`}
                      value={s.reasoningEffort ?? ''}
                      onChange={(next) =>
                        onUpdateStep(s.id, (step) => ({
                          ...step,
                          reasoningEffort: (next || undefined) as CodexReasoningEffort | undefined,
                        }))
                      }
                      options={[
                        {
                          value: '',
                          label: effectiveAgent.reasoningEffort
                            ? `默认 (${effectiveAgent.reasoningEffort})`
                            : '跟随配置',
                        },
                        { value: 'low', label: 'Low' },
                        { value: 'medium', label: 'Medium' },
                        { value: 'high', label: 'High' },
                        { value: 'xhigh', label: 'XHigh' },
                      ]}
                    />
                  </div>
                )}

                {s.kind === 'negotiate' && (() => {
                  const partnerAgent = agents.find(
                    (item) => item.id === (s.partnerAgentId || 'codex'),
                  );
                  return (
                    <>
                      <div className="min-w-[150px] text-[11px] text-[var(--text-secondary)]">
                        <div className="mb-1">对端 Agent</div>
                        <CustomSelect
                          ariaLabel="对端 Agent"
                          value={s.partnerAgentId || 'codex'}
                          onChange={(nextId) =>
                            onUpdateStep(s.id, (step) => ({
                              ...step,
                              partnerAgentId: nextId,
                              partnerModel: undefined,
                              partnerReasoningEffort: undefined,
                            }))
                          }
                          options={partnerSelectableAgents.map((ag) => ({
                            value: ag.id,
                            label: `${ag.name}${!ag.enabled ? ' (未启用)' : ''}`,
                            icon: (
                              <span
                                className="inline-block h-2 w-2 rounded-full"
                                style={{ backgroundColor: getAgentVisual(ag.id, agents).color }}
                              />
                            ),
                          }))}
                        />
                      </div>
                      <ModelInput
                        agent={partnerAgent}
                        label="对端模型"
                        value={s.partnerModel ?? ''}
                        onChange={(model) =>
                          onUpdateStep(s.id, (step) => ({
                            ...step,
                            partnerModel: model || undefined,
                          }))
                        }
                      />
                      {partnerAgent?.driver === 'codex-cli' && (
                        <div className="min-w-[130px] text-[11px] text-[var(--text-secondary)]">
                          <div className="mb-1">对端思考强度</div>
                          <CustomSelect
                            ariaLabel="对端思考强度"
                            value={s.partnerReasoningEffort ?? ''}
                            onChange={(next) =>
                              onUpdateStep(s.id, (step) => ({
                                ...step,
                                partnerReasoningEffort: (next || undefined) as CodexReasoningEffort | undefined,
                              }))
                            }
                            options={[
                              {
                                value: '',
                                label: partnerAgent.reasoningEffort
                                  ? `默认 (${partnerAgent.reasoningEffort})`
                                  : '跟随配置',
                              },
                              { value: 'low', label: 'Low' },
                              { value: 'medium', label: 'Medium' },
                              { value: 'high', label: 'High' },
                              { value: 'xhigh', label: 'XHigh' },
                            ]}
                          />
                        </div>
                      )}
                    </>
                  );
                })()}

                {s.kind === 'review' && (
                  <>
                    <div className="min-w-[190px] text-[11px] text-[var(--text-secondary)]">
                      <div className="mb-1">
                        {s.retryOnGateFailure ? '返工目标步（前置实现步）' : '打回目标步'}
                      </div>
                      <CustomSelect
                        ariaLabel="打回目标步"
                        value={s.rejectTargetStepId ?? ''}
                        onChange={(nextVal) =>
                          onUpdateStep(s.id, (step) => ({
                            ...step,
                            rejectTargetStepId: nextVal || undefined,
                          }))
                        }
                        options={[
                          {
                            value: '',
                            label: s.retryOnGateFailure
                              ? '请选择前置实现步（必选）'
                              : '自动打回上一棒',
                          },
                          ...earlierSteps.map((prevStep, pIdx) => ({
                            value: prevStep.id,
                            label: `第 ${pIdx + 1} 步 · ${prevStep.name.trim() || '未命名步骤'}${
                              prevStep.kind !== 'handoff' ? ` (${prevStep.kind})` : ''
                            }`,
                          })),
                        ]}
                      />
                    </div>

                    <div className="flex flex-col justify-end pb-1">
                      <label
                        title="开启后：审查通过 [LGTM] 会实测门禁命令；若命令返回普通非零退出码且已开启自动交棒，将自动打回所选前置实现步返工（最多自动返工 1 次，共 2 轮）"
                        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-[11px] font-medium transition ${
                          s.retryOnGateFailure
                            ? 'border-[var(--accent-primary)]/50 bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                            : 'border-[var(--border-default)] bg-[var(--bg-input)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={s.retryOnGateFailure === true}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            onUpdateStep(s.id, (step) => {
                              if (!checked) {
                                return { ...step, retryOnGateFailure: undefined };
                              }
                              const nearestHandoff = [...earlierSteps]
                                .reverse()
                                .find((prev) => prev.kind === 'handoff');
                              const currentTargetValid =
                                Boolean(step.rejectTargetStepId) &&
                                earlierSteps.some(
                                  (prev) =>
                                    prev.id === step.rejectTargetStepId &&
                                    prev.kind === 'handoff',
                                );
                              return {
                                ...step,
                                retryOnGateFailure: true,
                                maxRounds: 2,
                                rejectTargetStepId: currentTargetValid
                                  ? step.rejectTargetStepId
                                  : nearestHandoff?.id ?? step.rejectTargetStepId,
                                ...(step.acceptance?.requireGatePass === false
                                  ? {
                                      acceptance: {
                                        ...step.acceptance,
                                        requireGatePass: true,
                                      },
                                    }
                                  : {}),
                              };
                            });
                          }}
                          className="accent-[var(--accent-primary)]"
                        />
                        <span>门禁失败时打回实现步</span>
                      </label>
                    </div>
                  </>
                )}
              </div>

              {s.kind === 'review' && s.retryOnGateFailure && (
                <div className="space-y-1.5 pl-6">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium text-[var(--text-secondary)]">
                      必测门禁命令（审查 [LGTM] 后由后端在工作区实测）
                    </span>
                    <span className="rounded-full bg-[var(--accent-primary-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent-primary)]">
                      最多自动返工 1 次（共 2 轮）
                    </span>
                  </div>
                  <input
                    type="text"
                    aria-label={`${s.name || `第 ${idx + 1} 步`} 必测门禁命令`}
                    value={s.gateCommand ?? ''}
                    onChange={(e) =>
                      onUpdateStep(s.id, (step) => ({
                        ...step,
                        gateCommand: e.target.value || undefined,
                      }))
                    }
                    placeholder="必填：例如 npm test 或 npm run build"
                    className={`w-full rounded-[var(--radius-sm)] border bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-disabled)] focus:border-[var(--border-focus)] ${
                      !s.gateCommand?.trim()
                        ? 'border-[var(--status-danger)]/60'
                        : 'border-[var(--border-default)]'
                    }`}
                  />
                </div>
              )}

              {isInstructionExpanded && (
                <div className="space-y-2 pl-6">
                  <textarea
                    rows={2}
                    value={s.instruction}
                    onChange={(e) =>
                      onUpdateStep(s.id, (step) => ({
                        ...step,
                        instruction: e.target.value,
                      }))
                    }
                    placeholder="可选：输入本步的细分要求或协议提示（留空则沿用任务总目标或默认审查指令）"
                    className="w-full resize-y rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[11px] leading-relaxed text-[var(--text-primary)] outline-none placeholder:text-[var(--text-disabled)] focus:border-[var(--border-focus)]"
                  />
                  {!(s.kind === 'review' && s.retryOnGateFailure) && (
                    <input
                      type="text"
                      value={s.gateCommand ?? ''}
                      onChange={(e) =>
                        onUpdateStep(s.id, (step) => ({
                          ...step,
                          gateCommand: e.target.value || undefined,
                        }))
                      }
                      placeholder="可选：门禁命令（例如 npm test；配置后当前轮次退出码为 0 才自动交棒）"
                      className="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-disabled)] focus:border-[var(--border-focus)]"
                    />
                  )}
                  <div className="flex flex-wrap items-center gap-4 text-[11px] text-[var(--text-secondary)]">
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={s.optional === true}
                        onChange={(e) =>
                          onUpdateStep(s.id, (step) => ({ ...step, optional: e.target.checked || undefined }))
                        }
                        className="accent-[var(--accent-primary)]"
                      />
                      可选步骤（预检不可用时允许跳过）
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={s.allowAgentSubstitution === true}
                        onChange={(e) =>
                          onUpdateStep(s.id, (step) => ({
                            ...step,
                            allowAgentSubstitution: e.target.checked ? true : undefined,
                          }))
                        }
                        className="accent-[var(--accent-primary)]"
                      />
                      允许预检替换 Agent
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={s.strictModel === true}
                        onChange={(e) =>
                          onUpdateStep(s.id, (step) => ({ ...step, strictModel: e.target.checked || undefined }))
                        }
                        className="accent-[var(--accent-primary)]"
                      />
                      严格锁定指定模型
                    </label>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="mt-2.5 flex items-center justify-between gap-2">
        <button
          type="button"
          disabled={steps.length >= 12}
          onClick={onAddStep}
          className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-dashed border-[var(--accent-primary)]/60 bg-[var(--accent-primary-soft)]/50 px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] transition hover:border-[var(--accent-primary)] hover:bg-[var(--accent-primary-soft)] disabled:cursor-not-allowed disabled:opacity-45"
        >
          <Plus className="h-3.5 w-3.5" />
          添加一步
        </button>
        <span className="text-[11px] text-[var(--text-muted)]">
          支持 1~12 步；可直接改名、调序或删减为精简短流程
        </span>
      </div>
    </div>
  );
}
