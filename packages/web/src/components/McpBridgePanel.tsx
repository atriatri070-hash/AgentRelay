import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  FileCode,
  FolderKey,
  Plug,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
  Wrench,
} from 'lucide-react';
import type { AgentConfig, RolePreset } from '@agent-relay/shared';
import { buildStandbyPrompt, isModelId } from '@agent-relay/shared';
import type { McpBridgeConfig } from '../api/client';
import { getAgentVisual } from '../utils/agentStyle';
import { CustomSelect } from './ui/Select';
import { ModelCombobox } from './ui/Combobox';
import { RoleIcon } from './ui/RoleIcon';

interface McpBridgePanelProps {
  config: McpBridgeConfig | null;
  agents: AgentConfig[];
  roles: RolePreset[];
  workspacePath?: string;
  onRefresh: () => Promise<McpBridgeConfig>;
}

export const McpBridgePanel: React.FC<McpBridgePanelProps> = ({
  config,
  agents,
  roles,
  workspacePath,
  onRefresh,
}) => {
  const [selectedAgentId, setSelectedAgentId] = useState<string>('');
  const [selectedRoleId, setSelectedRoleId] = useState<string>('');
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [standbyModel, setStandbyModel] = useState('');

  const availableRoles = useMemo(
    () => (roles.length > 0 ? roles : config?.roles ?? []),
    [roles, config?.roles],
  );

  useEffect(() => {
    if (!config?.clients.length) return;
    if (!selectedAgentId || !config.clients.some((c) => c.agentId === selectedAgentId)) {
      setSelectedAgentId(config.clients[0].agentId);
    }
  }, [config, selectedAgentId]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '获取 MCP 桥接配置失败');
    } finally {
      setRefreshing(false);
    }
  };

  const handleCopy = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1600);
  };

  const activeClient =
    config?.clients.find((c) => c.agentId === selectedAgentId) ??
    config?.clients[0] ??
    null;
  const standbyAgent = agents.find((agent) => agent.id === activeClient?.agentId);
  const standbyModelId = standbyModel.trim();
  const validStandbyModel = !standbyModelId || isModelId(standbyModelId);
  const standbyPrompt = config?.standbyEntryPath && activeClient && workspacePath && validStandbyModel
    ? buildStandbyPrompt({
        entryPath: config.standbyEntryPath,
        serverUrl: config.serverUrl,
        agentId: activeClient.agentId,
        workspacePath,
        tokenFile: config.mcpTokenFile,
        modelTag: standbyModelId,
      })
    : '';

  const activeAgentDefaultRole = useMemo(() => {
    if (!activeClient) return undefined;
    const ag = agents.find((a) => a.id === activeClient.agentId);
    return ag?.defaultRoleId
      ? availableRoles.find((r) => r.id === ag.defaultRoleId)
      : undefined;
  }, [activeClient, agents, availableRoles]);

  const effectiveRole = useMemo(() => {
    if (selectedRoleId) {
      return availableRoles.find((r) => r.id === selectedRoleId);
    }
    return activeAgentDefaultRole;
  }, [selectedRoleId, availableRoles, activeAgentDefaultRole]);

  const effectivePromptSnippet = useMemo(() => {
    if (!activeClient) return '';
    const roleSection = effectiveRole
      ? `\n\n【本轮所戴角色帽子：${effectiveRole.name}】\n${effectiveRole.prompt}`
      : '';
    const governanceSection =
      '\n\n【协作规范与行动简报要求】\n1. 请严格遵循公共区 .agent-hub/public/rules.md 中的项目代码规范与协作公约；\n2. 开始与结束时请清晰汇报「打算干什么（[INTENT: ...]）」和「实际干了什么（[DID: ...]：改了哪些文件、关键取舍与注意事项）」，方便控制塔人类指挥官与下一棒 Agent 无缝衔接。';
    return `${activeClient.promptSnippet}${roleSection}${governanceSection}`;
  }, [activeClient, effectiveRole]);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* 顶栏 */}
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-6 py-4">
        <div className="flex items-center gap-2.5">
          <Plug className="h-4 w-4 text-[var(--accent-primary)]" />
          <h2 className="text-base font-semibold tracking-tight text-[var(--text-primary)]">
            MCP 桥接
          </h2>
        </div>

        <button
          type="button"
          disabled={refreshing}
          onClick={() => void handleRefresh()}
          className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          {refreshing ? '刷新中…' : '刷新配置'}
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
        {/* 简洁连接信息条 */}
        <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 shadow-[var(--shadow-card)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
              <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--status-success)]" />
              <span>本地标准 stdio MCP 桥接 · 仅读写工作区 <code className="font-mono">.agent-hub/</code>，不触碰账号凭证</span>
            </div>
            {config && (
              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                {config.serverUrl}
              </span>
            )}
          </div>
          {config && (
            <div className="mt-1.5 truncate font-mono text-[11px] text-[var(--text-muted)]" title={config.mcpEntryPath}>
              入口：{config.mcpEntryPath}
            </div>
          )}
        </div>

        {error && (
          <div className="rounded-[var(--radius-md)] border border-[var(--status-danger)]/40 bg-[var(--status-danger-soft)] px-4 py-3 text-xs text-[var(--status-danger)]">
            {error}
          </div>
        )}

        {!config ? (
          <div className="rounded-[var(--radius-md)] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] p-8 text-center text-xs text-[var(--text-muted)]">
            暂未获取到 MCP 桥接配置，请确认后端控制塔已启动（端口 4789）后点击右上角「刷新配置」。
          </div>
        ) : (
          <>
            <section className="space-y-2 rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-4">
              <h2 className="text-sm font-semibold">桌面待命</h2>
              <p className="text-xs text-[var(--text-secondary)]">
                先在成员管理为 Antigravity 启用桌面待命。选好桌面会话里的模型后，复制指令发送给该会话。桌面端回传时可通过 <code className="text-[var(--text-primary)]">resultSummary</code> 给界面展示简报，并用 <code className="text-[var(--text-primary)]">verbatimContent</code> 完整传递含方括号的原文给下一棒。
              </p>
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-[220px] text-xs text-[var(--text-secondary)]">
                  <div className="mb-1">当前会话模型标签</div>
                  <ModelCombobox
                    ariaLabel="当前会话模型标签"
                    value={standbyModel}
                    onChange={setStandbyModel}
                    options={standbyAgent?.availableModels ?? []}
                    placeholder="留空则按通用窗口登记"
                  />
                </div>
                <button type="button" disabled={!standbyPrompt} onClick={() => void handleCopy('standby', standbyPrompt)}
                  className="rounded border border-[var(--border-default)] px-3 py-1 text-xs disabled:opacity-45">
                  {copiedKey === 'standby' ? '已复制' : '复制待命指令'}
                </button>
                <button type="button" disabled={!standbyPrompt} onClick={() => void handleCopy('scheduled-claim',
                  `/automation 定时检查本地工作区 ${JSON.stringify(workspacePath)} 的 AgentRelay。调用 relay_read_hub 查看待接棒任务，仅处理 pending 且可用模型匹配的任务，使用 relay_claim_handoff 领取。提交结果时用 relay_ack_handoff（resultSummary 给界面看简报，完整原文与方括号代码用 verbatimContent 传递），遇错用 relay_fail_handoff。为所有 MCP 调用传入此工作区。当前模型标签为 ${standbyModelId || '通用'}；若无法核实当前模型，请跳过要求指定模型的任务。`,
                )} className="rounded border border-[var(--border-default)] px-3 py-1 text-xs disabled:opacity-45">
                  {copiedKey === 'scheduled-claim' ? '已复制' : '复制定时领取指令'}
                </button>
              </div>
            </section>
            {/* 4 个桌面软件切换标签 */}
            <section className="rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-surface)]">
              <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] px-4 py-3">
                {config.clients.map((client) => {
                  const vis = getAgentVisual(client.agentId, agents);
                  const active = activeClient?.agentId === client.agentId;
                  return (
                    <button
                      key={client.agentId}
                      type="button"
                      onClick={() => setSelectedAgentId(client.agentId)}
                      className={`flex items-center gap-2 rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition ${
                        active
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--text-primary)]'
                          : 'border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <span
                        className="flex h-4 w-4 items-center justify-center rounded text-[9px] font-bold text-white"
                        style={{ backgroundColor: vis.color }}
                      >
                        {vis.short}
                      </span>
                      <span>{client.name}</span>
                    </button>
                  );
                })}
              </div>

              {activeClient && (
                <div className="space-y-4 p-4">
                  {/* 配置文件路径提示 */}
                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs">
                      <span className="flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                        <FolderKey className="h-3.5 w-3.5 text-[var(--status-info)]" />
                        桌面端 MCP 配置文件路径参考
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopy(`path-${activeClient.agentId}`, activeClient.configPathHint)}
                        className="inline-flex items-center gap-1 rounded bg-[var(--bg-elevated)] px-2 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        {copiedKey === `path-${activeClient.agentId}` ? (
                          <>
                            <Check className="h-3 w-3 text-[var(--status-success)]" />
                            已复制路径
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            复制路径
                          </>
                        )}
                      </button>
                    </div>
                    <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]">
                      {activeClient.configPathHint}
                    </div>
                  </div>

                  {/* mcpServers JSON 代码块 */}
                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs">
                      <span className="flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                        <FileCode className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                        <code className="font-mono">mcpServers</code> 配置 JSON（粘贴到对应桌面端配置文件）
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopy(`json-${activeClient.agentId}`, activeClient.mcpConfigJson)}
                        className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent-primary)] px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-[var(--accent-primary-hover)]"
                      >
                        {copiedKey === `json-${activeClient.agentId}` ? (
                          <>
                            <Check className="h-3 w-3" />
                            已复制 JSON
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            一键复制
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="max-h-72 overflow-auto rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-code)] p-3.5 font-mono text-xs leading-relaxed text-[var(--text-primary)]">
                      {activeClient.mcpConfigJson}
                    </pre>
                  </div>

                  {/* 一键复制接棒唤醒词 */}
                  <div>
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2">
                      <span className="text-xs font-medium text-[var(--text-primary)]">
                        本轮角色帽子
                      </span>
                      <div className="min-w-[240px] flex-1 sm:flex-initial">
                        <CustomSelect
                          ariaLabel="本轮角色帽子"
                          value={selectedRoleId}
                          onChange={setSelectedRoleId}
                          options={[
                            {
                              value: '',
                              label: activeAgentDefaultRole
                                ? `默认（${activeAgentDefaultRole.name}）`
                                : '默认',
                              icon: activeAgentDefaultRole ? (
                                <RoleIcon
                                  icon={activeAgentDefaultRole.icon}
                                  roleId={activeAgentDefaultRole.id}
                                  className="h-3.5 w-3.5 opacity-80"
                                />
                              ) : undefined,
                            },
                            ...availableRoles.map((role) => ({
                              value: role.id,
                              label: role.name,
                              icon: (
                                <RoleIcon
                                  icon={role.icon}
                                  roleId={role.id}
                                  className="h-3.5 w-3.5 opacity-80"
                                />
                              ),
                              sublabel: role.summary || undefined,
                            })),
                          ]}
                        />
                      </div>
                    </div>

                    <div className="mb-1.5 flex items-center justify-between text-xs">
                      <span className="flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                        <Sparkles className="h-3.5 w-3.5 text-[var(--status-warning)]" />
                        桌面端接棒唤醒词（打开桌面端对话直接发送即可秒切身份）
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopy(`prompt-${activeClient.agentId}`, effectivePromptSnippet)}
                        className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                      >
                        {copiedKey === `prompt-${activeClient.agentId}` ? (
                          <>
                            <Check className="h-3 w-3 text-[var(--status-success)]" />
                            已复制唤醒词
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            一键复制接棒唤醒词
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="whitespace-pre-wrap rounded-[var(--radius-sm)] border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)]/40 px-3.5 py-2.5 font-sans text-xs leading-relaxed text-[var(--text-primary)]">
                      {effectivePromptSnippet}
                    </pre>
                  </div>
                </div>
              )}
            </section>

            {/* 暴露给桌面软件的 MCP 工具卡片 */}
            <section>
              <div className="mb-2.5 flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                <Wrench className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                <span>已向桌面软件暴露的本地 MCP 工具（{config.tools.length} 个）</span>
              </div>
              <div className="grid grid-cols-1 gap-3 @xl:grid-cols-2 @4xl:grid-cols-3">
                {config.tools.map((tool) => (
                  <div
                    key={tool.name}
                    className="rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3.5 transition hover:border-[var(--border-strong)]"
                  >
                    <div className="flex items-center gap-2">
                      <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--status-info)]" />
                      <code className="font-mono text-xs font-semibold text-[var(--text-primary)]">
                        {tool.name}
                      </code>
                    </div>
                    <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      {tool.description}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
};
