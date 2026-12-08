import React from 'react';
import type { AgentConfig, RolePreset, StepExecution } from '@agent-relay/shared';
import { supportsModelSelection } from '@agent-relay/shared';
import { ModelCombobox } from '../ui/Combobox';
import { RoleIcon } from '../ui/RoleIcon';
import { CODEX_MODELS } from './missionUtils';

export function ModelInput({ agent, value, onChange, label, defaultModel }: {
  agent?: AgentConfig; value: string; onChange: (value: string) => void; label: string; defaultModel?: string;
}) {
  if (!agent || !supportsModelSelection(agent)) return null;
  const choices = agent.availableModels?.length ? agent.availableModels
    : agent.driver === 'codex-cli' ? CODEX_MODELS.map(([modelId]) => modelId) : [];
  return (
    <div className="min-w-[190px] text-[11px] text-[var(--text-secondary)]">
      <div className="mb-1">{label}</div>
      <ModelCombobox
        ariaLabel={label}
        value={value}
        onChange={onChange}
        options={choices}
        placeholder={defaultModel || agent.model || '跟随默认模型'}
      />
    </div>
  );
}

export const ToggleSwitch: React.FC<{
  checked: boolean;
  onChange: (val: boolean) => void;
  label: string;
  hint: string;
}> = ({ checked, onChange, label, hint }) => (
  <label title={hint} className="group relative flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      title={hint}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition ${
        checked ? 'bg-[var(--accent-primary)]' : 'bg-[var(--bg-active)]'
      }`}
    >
      <span
        className={`inline-block h-3 w-3 transform rounded-full bg-white transition ${
          checked ? 'translate-x-3.5' : 'translate-x-0.5'
        }`}
      />
    </button>
    <span className="font-medium text-[var(--text-primary)]">{label}</span>
  </label>
);

export const StepRoleBadge: React.FC<{
  step?: StepExecution;
  roles: RolePreset[];
  meta?: Record<string, unknown>;
}> = ({ step, roles, meta }) => {
  const metaRoleId = typeof meta?.roleId === 'string' ? meta.roleId : undefined;
  const roleId = step?.roleId || metaRoleId;
  const matched = roleId ? roles.find((r) => r.id === roleId) : undefined;
  const icon =
    step?.roleIcon ||
    (typeof meta?.roleIcon === 'string' ? meta.roleIcon : undefined) ||
    matched?.icon;
  const name =
    step?.roleName ||
    (typeof meta?.roleName === 'string' ? meta.roleName : undefined) ||
    matched?.name;

  if (!icon && !name) return null;

  return (
    <span className="inline-flex items-center gap-1 rounded bg-[var(--accent-primary-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-primary)]">
      {(icon || roleId) && <RoleIcon icon={icon} roleId={roleId} className="h-2.5 w-2.5 shrink-0" />}
      {name && <span>{name}</span>}
    </span>
  );
};
