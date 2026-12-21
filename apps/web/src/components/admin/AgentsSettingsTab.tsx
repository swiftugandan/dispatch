import { ArrowLeft, ChevronRight, Plug, RotateCcw } from 'lucide-react';
import { ActorAvatar } from '../ActorAvatar';
import { Select, type SelectOption } from '../Select';
import {
  ACTOR_ROSTER,
  MODEL_CATALOG,
  VALIDATION_LIMITS,
  WORKER_IDS,
  type ActorId,
  type AgentModelOverride,
  type AgentOverrideDTO,
  type McpAgentScopeMode,
  type McpConnectorDTO,
  type ModelId,
  type WorkerActorId,
  type WorkspaceSettingsDTO,
} from '@dispatch/contracts';

const MODEL_OPTIONS: SelectOption<ModelId>[] = MODEL_CATALOG.map((m) => ({
  value: m.id,
  label: m.label,
  description: m.description,
}));

interface AgentsSettingsTabProps {
  draft: WorkspaceSettingsDTO;
  agentOverrides: Partial<Record<ActorId, AgentOverrideDTO>>;
  mcpConnectors: McpConnectorDTO[];
  messageCount: number;
  editingActorId: ActorId | null;
  draftAgent: AgentOverrideDTO | null;
  isAgentDirty: boolean;
  confirmResetThread: boolean;
  actionBusy: string | null;
  onChangeDraft: (updater: (prev: WorkspaceSettingsDTO) => WorkspaceSettingsDTO) => void;
  onChangeDraftAgent: (updater: (prev: AgentOverrideDTO | null) => AgentOverrideDTO | null) => void;
  onToggleActorEnabled: (actorId: WorkerActorId) => void;
  onOpenAgentEditor: (actorId: ActorId) => void;
  onRequestBackToList: () => void;
  onResetAgent: () => Promise<void>;
  onNavigateToConnectors: () => void;
  onUpdateMcpConnectorScope: (
    connectorId: string,
    agentScopeMode: McpAgentScopeMode,
    scopedActors: ActorId[],
  ) => Promise<void>;
  onScopeError: (message: string) => void;
  onSetConfirmResetThread: (open: boolean) => void;
  onConfirmResetThread: () => Promise<void>;
}

export function AgentsSettingsTab({
  draft,
  agentOverrides,
  mcpConnectors,
  messageCount,
  editingActorId,
  draftAgent,
  confirmResetThread,
  actionBusy,
  onChangeDraft,
  onChangeDraftAgent,
  onToggleActorEnabled,
  onOpenAgentEditor,
  onRequestBackToList,
  onResetAgent,
  onNavigateToConnectors,
  onUpdateMcpConnectorScope,
  onScopeError,
  onSetConfirmResetThread,
  onConfirmResetThread,
}: AgentsSettingsTabProps) {
  if (editingActorId && draftAgent) {
    const baseActor = ACTOR_ROSTER[editingActorId];
    const isCustomized = Boolean(agentOverrides[editingActorId]);
    const defaultModelId = editingActorId === 'elena' ? draft.chiefModel : draft.workerModel;
    const defaultModelMeta = MODEL_CATALOG.find((m) => m.id === defaultModelId);
    const perAgentModelOptions: SelectOption<AgentModelOverride>[] = [
      {
        value: 'default',
        label: `Workspace default (${defaultModelMeta?.label ?? defaultModelId})`,
        description:
          editingActorId === 'elena'
            ? 'Inherits Elena default model'
            : 'Inherits Specialists default model',
      },
      ...MODEL_CATALOG.map((m) => ({
        value: m.id as AgentModelOverride,
        label: m.label,
        description: m.description,
      })),
    ];

    return (
      <div>
        <div className="flex items-center justify-between gap-4 pb-4 border-b border-[#E2E5E9]">
          <button
            type="button"
            onClick={onRequestBackToList}
            className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#4B5563] hover:text-[#111318] transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            All agents
          </button>

          {isCustomized && (
            <button
              type="button"
              disabled={actionBusy === 'agent-reset'}
              onClick={() => void onResetAgent()}
              className="text-[12.5px] font-medium text-[#6B7280] hover:text-[#B91C1C] transition-colors cursor-pointer disabled:opacity-50"
            >
              {actionBusy === 'agent-reset' ? 'Resetting…' : 'Reset to default'}
            </button>
          )}
        </div>

        <div className="mt-5 flex items-center gap-3.5">
          <ActorAvatar actorId={editingActorId} size="md" />
          <div>
            <h3 className="font-display text-[18px] font-semibold tracking-[-0.015em] text-[#111318]">
              {baseActor.name}
            </h3>
            <p className="text-[13px] text-[#6B7280]">{draftAgent.role || baseActor.role}</p>
          </div>
        </div>

        <div className="mt-6 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div>
              <label
                htmlFor="agent-role"
                className="block text-[13px] font-medium text-[#111318] mb-1.5"
              >
                Role title
              </label>
              <input
                id="agent-role"
                type="text"
                maxLength={VALIDATION_LIMITS.agentRoleMax}
                value={draftAgent.role}
                onChange={(e) =>
                  onChangeDraftAgent((p) => (p ? { ...p, role: e.target.value } : p))
                }
                className="w-full min-h-[44px] sm:min-h-0 px-3.5 py-2 text-[16px] sm:text-[13.5px] text-[#111318] bg-white border border-[#D1D5DB] rounded-md focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15"
              />
            </div>

            <div>
              <label
                htmlFor="agent-model"
                className="block text-[13px] font-medium text-[#111318] mb-1.5"
              >
                Model
              </label>
              <Select
                id="agent-model"
                value={draftAgent.model}
                options={perAgentModelOptions}
                onChange={(nextModel) =>
                  onChangeDraftAgent((p) => (p ? { ...p, model: nextModel } : p))
                }
              />
            </div>
          </div>

          <div>
            <div className="flex items-baseline justify-between gap-2 mb-1.5">
              <label htmlFor="agent-specialty" className="text-[13px] font-medium text-[#111318]">
                Specialty
              </label>
              <span className="font-mono text-[11px] text-[#6B7280] tabular-nums">
                {draftAgent.specialty.length} / {VALIDATION_LIMITS.agentSpecialtyMax}
              </span>
            </div>
            <input
              id="agent-specialty"
              type="text"
              maxLength={VALIDATION_LIMITS.agentSpecialtyMax}
              value={draftAgent.specialty}
              onChange={(e) =>
                onChangeDraftAgent((p) => (p ? { ...p, specialty: e.target.value } : p))
              }
              className="w-full min-h-[44px] sm:min-h-0 px-3.5 py-2 text-[16px] sm:text-[13.5px] text-[#111318] bg-white border border-[#D1D5DB] rounded-md focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15"
            />
          </div>

          <div>
            <div className="flex items-baseline justify-between gap-2 mb-1.5">
              <label
                htmlFor="agent-instructions"
                className="text-[13px] font-medium text-[#111318]"
              >
                Instructions
              </label>
              <span className="font-mono text-[11px] text-[#6B7280] tabular-nums">
                {draftAgent.instructions.length} / {VALIDATION_LIMITS.agentInstructionsMax}
              </span>
            </div>
            <textarea
              id="agent-instructions"
              rows={7}
              maxLength={VALIDATION_LIMITS.agentInstructionsMax}
              value={draftAgent.instructions}
              onChange={(e) =>
                onChangeDraftAgent((p) => (p ? { ...p, instructions: e.target.value } : p))
              }
              className="w-full px-3.5 py-2.5 text-[16px] sm:text-[13.5px] leading-relaxed text-[#111318] bg-white border border-[#D1D5DB] rounded-md focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15 resize-y"
            />
            <p className="mt-1.5 text-[12px] text-[#6B7280]">
              Core tool access, safety guards, and board reporting rules stay active automatically.
            </p>
          </div>

          {editingActorId === 'elena' && (
            <div className="pt-4 border-t border-[#E2E5E9]">
              <div className="flex items-baseline justify-between gap-2 mb-1.5">
                <label
                  htmlFor="settings-guidance"
                  className="text-[13px] font-medium text-[#111318]"
                >
                  House guidance
                </label>
                <span className="font-mono text-[11px] text-[#6B7280] tabular-nums">
                  {draft.chiefCustomGuidance.length} / {VALIDATION_LIMITS.chiefCustomGuidanceMax}
                </span>
              </div>
              <textarea
                id="settings-guidance"
                rows={3}
                maxLength={VALIDATION_LIMITS.chiefCustomGuidanceMax}
                value={draft.chiefCustomGuidance}
                onChange={(e) =>
                  onChangeDraft((p) => ({ ...p, chiefCustomGuidance: e.target.value }))
                }
                placeholder="Optional workspace rules appended each turn without disturbing prompt caching."
                className="w-full px-3.5 py-2.5 text-[16px] sm:text-[13.5px] leading-relaxed text-[#111318] bg-white border border-[#D1D5DB] rounded-md focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15 resize-y"
              />
            </div>
          )}

          {/* Per-agent External MCP Connectors scoping */}
          <div className="pt-4 border-t border-[#E2E5E9]">
            <div className="flex items-baseline justify-between gap-2 mb-2">
              <div>
                <div className="text-[13px] font-medium text-[#111318]">
                  External MCP connectors
                </div>
                <p className="text-[12px] text-[#6B7280] mt-0.5">
                  Choose which enabled HTTP MCP servers {baseActor.name} can invoke.
                </p>
              </div>
              <button
                type="button"
                onClick={onNavigateToConnectors}
                className="text-[12px] font-medium text-[#1D4ED8] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
              >
                Manage connectors
              </button>
            </div>

            {mcpConnectors.length === 0 ? (
              <div className="rounded-md border border-dashed border-[#D1D5DB] bg-[#F8F9FA] px-3.5 py-3 flex items-center justify-between gap-3">
                <span className="text-[12.5px] text-[#6B7280] inline-flex items-center gap-2">
                  <Plug className="w-3.5 h-3.5 text-[#9CA3AF]" />
                  No online MCP connectors added yet.
                </span>
              </div>
            ) : (
              <div className="divide-y divide-[#E2E5E9] border border-[#E2E5E9] rounded-md bg-white">
                {mcpConnectors.map((connector) => {
                  const allActorsList: ActorId[] = ['elena', ...WORKER_IDS];
                  const assigned =
                    connector.agentScopeMode === 'all' ||
                    connector.scopedActors.includes(editingActorId);
                  const handleToggleForAgent = async () => {
                    const currentActors =
                      connector.agentScopeMode === 'all'
                        ? [...allActorsList]
                        : [...connector.scopedActors];
                    const nextActors = assigned
                      ? currentActors.filter((id) => id !== editingActorId)
                      : Array.from(new Set([...currentActors, editingActorId]));
                    const nextMode: McpAgentScopeMode =
                      nextActors.length === allActorsList.length ? 'all' : 'selected';
                    try {
                      await onUpdateMcpConnectorScope(
                        connector.id,
                        nextMode,
                        nextMode === 'all' ? [] : nextActors,
                      );
                    } catch (err) {
                      onScopeError(
                        err instanceof Error ? err.message : 'Could not update connector scope.',
                      );
                    }
                  };

                  return (
                    <div
                      key={connector.id}
                      className="px-3.5 py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-[13px] font-medium text-[#111318] truncate">
                            {connector.name}
                          </span>
                          <span
                            className={`text-[11px] font-medium whitespace-nowrap ${
                              connector.enabled ? 'text-[#16A34A]' : 'text-[#6B7280]'
                            }`}
                          >
                            {connector.enabled ? 'Enabled' : 'Disabled workspace-wide'}
                          </span>
                        </div>
                        <p className="text-[11.5px] font-mono text-[#6B7280] truncate">
                          {connector.allowedTools.length} allowed{' '}
                          {connector.allowedTools.length === 1 ? 'tool' : 'tools'} ·{' '}
                          {connector.writePolicy === 'confirm'
                            ? 'Write approval required'
                            : connector.writePolicy === 'block'
                              ? 'Read-only'
                              : 'Writes allowed'}
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={assigned}
                        aria-label={`Allow ${baseActor.name} to use ${connector.name}`}
                        disabled={!connector.enabled}
                        onClick={() => void handleToggleForAgent()}
                        className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                          assigned
                            ? 'bg-[#1D4ED8] border-[#1D4ED8]'
                            : 'bg-[#E5E7EB] border-[#D1D5DB]'
                        }`}
                      >
                        <span
                          className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                            assigned ? 'translate-x-4' : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <h3 className="font-display text-[16px] font-semibold text-[#111318]">
        Agents & default models
      </h3>
      <p className="mt-1 text-[13px] text-[#6B7280]">
        Select any agent to customize its role, specialty, instructions, or model.
      </p>

      <div className="mt-6 pb-6 border-b border-[#E2E5E9] grid grid-cols-1 sm:grid-cols-2 gap-6">
        <div>
          <label
            htmlFor="settings-chief-model"
            className="block text-[13.5px] font-medium text-[#111318] mb-1.5"
          >
            Elena default model
          </label>
          <p className="text-[12.5px] text-[#6B7280] mb-3">
            Used for triage, delegation, and review.
          </p>
          <Select
            id="settings-chief-model"
            value={draft.chiefModel}
            options={MODEL_OPTIONS}
            onChange={(nextModel) => onChangeDraft((p) => ({ ...p, chiefModel: nextModel }))}
          />
        </div>

        <div>
          <label
            htmlFor="settings-worker-model"
            className="block text-[13.5px] font-medium text-[#111318] mb-1.5"
          >
            Specialists default model
          </label>
          <p className="text-[12.5px] text-[#6B7280] mb-3">
            Default for Sora, Marcus, Devon, and Nadia.
          </p>
          <Select
            id="settings-worker-model"
            value={draft.workerModel}
            options={MODEL_OPTIONS}
            onChange={(nextModel) => onChangeDraft((p) => ({ ...p, workerModel: nextModel }))}
          />
        </div>
      </div>

      <div className="mt-2">
        {(['elena', ...WORKER_IDS] as ActorId[]).map((actorId) => {
          const actor = ACTOR_ROSTER[actorId];
          const override = agentOverrides[actorId];
          const isWorker = actorId !== 'elena';
          const isPaused = isWorker && draft.disabledActors.includes(actorId);
          const effectiveRole = override?.role || actor.role;
          const effectiveSpecialty = override?.specialty || actor.specialty;
          const isCustomized = Boolean(override);

          return (
            <div
              key={actorId}
              className="group -mx-2 px-2 py-2.5 rounded-md border-b border-[#E2E5E9] hover:bg-[#F8F9FA] transition-colors flex items-center justify-between gap-3"
            >
              <button
                type="button"
                onClick={() => onOpenAgentEditor(actorId)}
                className="flex-1 flex items-center gap-3.5 min-w-0 text-left py-1 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]/30 rounded"
              >
                <ActorAvatar
                  actorId={actorId}
                  size="sm"
                  className={isPaused ? 'opacity-45 grayscale' : ''}
                />
                <div className="min-w-0">
                  <div className="flex items-baseline gap-2 min-w-0">
                    <span className="text-[14px] font-semibold text-[#111318] group-hover:text-[#1D4ED8] transition-colors">
                      {actor.name}
                    </span>
                    <span className="text-[12.5px] text-[#6B7280] truncate">{effectiveRole}</span>
                    {isCustomized && (
                      <span className="text-[11.5px] font-medium text-[#1D4ED8] whitespace-nowrap">
                        · Custom
                      </span>
                    )}
                  </div>
                  <p className="text-[12.5px] text-[#6B7280] truncate">{effectiveSpecialty}</p>
                </div>
              </button>

              <div className="flex items-center gap-2 shrink-0">
                {isWorker && (
                  <button
                    type="button"
                    aria-pressed={!isPaused}
                    aria-label={`${isPaused ? 'Resume' : 'Pause'} ${actor.name}`}
                    onClick={() => onToggleActorEnabled(actorId)}
                    className={`px-2.5 py-1 text-[12px] font-medium rounded-sm border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      isPaused
                        ? 'bg-[#F3F4F6] text-[#4B5563] border-[#D1D5DB] hover:bg-[#E5E7EB]'
                        : 'bg-white text-[#111318] border-[#D1D5DB] hover:border-[#111318]'
                    }`}
                  >
                    {isPaused ? 'Paused' : 'Active'}
                  </button>
                )}
                <button
                  type="button"
                  aria-label={`Configure ${actor.name}`}
                  onClick={() => onOpenAgentEditor(actorId)}
                  className="p-1 text-[#6B7280] group-hover:text-[#111318] transition-colors cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-6 pt-5 border-t border-[#E2E5E9] flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-[13.5px] font-medium text-[#111318]">
            Reset Elena’s conversation
          </div>
          <p className="text-[12.5px] text-[#6B7280] mt-0.5">
            Deletes the direct message thread and saved session checkpoint ({messageCount}{' '}
            messages).
          </p>
        </div>
        {!confirmResetThread ? (
          <button
            type="button"
            onClick={() => onSetConfirmResetThread(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-[#374151] border border-[#D1D5DB] hover:border-[#111318] rounded-sm transition-colors whitespace-nowrap cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset thread
          </button>
        ) : (
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={actionBusy === 'thread'}
              onClick={() => void onConfirmResetThread()}
              className="px-3.5 py-2 text-[13px] font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-sm transition-colors cursor-pointer disabled:opacity-50"
            >
              {actionBusy === 'thread' ? 'Clearing…' : 'Confirm reset'}
            </button>
            <button
              type="button"
              onClick={() => onSetConfirmResetThread(false)}
              className="px-3 py-2 text-[13px] text-[#4B5563] hover:text-[#111318] cursor-pointer"
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
