import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Download,
  Plug,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { ActorAvatar } from './ActorAvatar';
import { McpConnectorsPanel } from './McpConnectorsPanel';
import { Select, type SelectOption } from './Select';
import { useFocusTrap } from '../hooks/useFocusTrap';
import {
  ACTOR_ROSTER,
  DEFAULT_AGENT_INSTRUCTIONS,
  MODEL_CATALOG,
  VALIDATION_LIMITS,
  WORKER_IDS,
  type ActorId,
  type AdminStatusResponse,
  type AgentModelOverride,
  type AgentOverrideDTO,
  type McpAgentScopeMode,
  type McpConnectorDTO,
  type ModelId,
  type PriorityLevel,
  type WorkerActorId,
  type WorkspaceSettingsDTO,
} from '../shared/types';
import { formatBytes } from '../shared/format';

type SettingsTab = 'general' | 'agents' | 'connectors' | 'compute' | 'data';

interface AdminSettingsModalProps {
  open: boolean;
  onClose: () => void;
  userEmail: string | null;
  userId: string;
  userEmailVerified: boolean;
  displayName: string;
  settings: WorkspaceSettingsDTO;
  agentOverrides: Partial<Record<ActorId, AgentOverrideDTO>>;
  mcpConnectors: McpConnectorDTO[];
  taskCount: number;
  doneCount: number;
  messageCount: number;
  getIdToken: () => Promise<string>;
  onSaveSettings: (nextDisplayName: string, nextSettings: WorkspaceSettingsDTO) => Promise<void>;
  onSaveAgentOverride: (override: AgentOverrideDTO) => Promise<void>;
  onResetAgentOverride: (actorId: ActorId) => Promise<void>;
  onSaveMcpConnector: (connector: McpConnectorDTO) => Promise<void>;
  onToggleMcpConnectorEnabled: (connectorId: string, enabled: boolean) => Promise<void>;
  onUpdateMcpConnectorScope: (
    connectorId: string,
    agentScopeMode: McpAgentScopeMode,
    scopedActors: ActorId[],
  ) => Promise<void>;
  onDeleteMcpConnector: (connectorId: string) => Promise<void>;
  onResetConversation: () => Promise<void>;
  onClearDoneTasks: () => Promise<void>;
  onSeedBoard: () => Promise<void>;
  onExportWorkspace: () => void;
}

const TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: 'general', label: 'General' },
  { id: 'agents', label: 'Agents' },
  { id: 'connectors', label: 'Connectors' },
  { id: 'compute', label: 'Compute' },
  { id: 'data', label: 'Data & Access' },
];

const REVISION_OPTIONS: SelectOption<number>[] = [
  { value: 0, label: '0 revisions', description: 'Manual review only' },
  { value: 1, label: '1 revision', description: 'Recommended default' },
  { value: 2, label: '2 revisions', description: 'Up to two auto-retries' },
  { value: 3, label: '3 revisions', description: 'Maximum auto-loop depth' },
];

const PRIORITY_OPTIONS: SelectOption<PriorityLevel>[] = [
  { value: 'low', label: 'Low', description: 'Routine or exploratory work', dotColor: '#9CA3AF' },
  { value: 'medium', label: 'Medium', description: 'Standard backlog priority', dotColor: '#1D4ED8' },
  { value: 'high', label: 'High', description: 'Urgent or blocking items', dotColor: '#B45309' },
];

const MODEL_OPTIONS: SelectOption<ModelId>[] = MODEL_CATALOG.map((m) => ({
  value: m.id,
  label: m.label,
  description: m.description,
}));

function formatUptime(seconds: number): string {
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${seconds % 60}s`;
  return `${seconds}s`;
}

function SettingToggle({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-6 py-5 border-b border-[#E2E5E9]">
      <div className="min-w-0">
        <div className="text-[14px] font-medium text-[#111318]">{label}</div>
        <p className="mt-1 text-[13px] leading-relaxed text-[#6B7280] max-w-[52ch]">
          {description}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border transition-colors cursor-pointer mt-0.5 ${
          checked
            ? 'bg-[#1D4ED8] border-[#1D4ED8]'
            : 'bg-[#E5E7EB] border-[#D1D5DB]'
        }`}
      >
        <span
          className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </button>
    </div>
  );
}

export function AdminSettingsModal({
  open,
  onClose,
  userEmail,
  userId,
  userEmailVerified,
  displayName,
  settings,
  agentOverrides,
  mcpConnectors,
  taskCount,
  doneCount,
  messageCount,
  getIdToken,
  onSaveSettings,
  onSaveAgentOverride,
  onResetAgentOverride,
  onSaveMcpConnector,
  onToggleMcpConnectorEnabled,
  onUpdateMcpConnectorScope,
  onDeleteMcpConnector,
  onResetConversation,
  onClearDoneTasks,
  onSeedBoard,
  onExportWorkspace,
}: AdminSettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('general');
  const [editingActorId, setEditingActorId] = useState<ActorId | null>(null);
  const [draftAgent, setDraftAgent] = useState<AgentOverrideDTO | null>(null);
  const [draftName, setDraftName] = useState(displayName);
  const [draft, setDraft] = useState<WorkspaceSettingsDTO>(settings);
  const [saving, setSaving] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saved' | 'error'>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);

  const [runtimeStatus, setRuntimeStatus] = useState<AdminStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [confirmResetThread, setConfirmResetThread] = useState(false);
  const [confirmClearDone, setConfirmClearDone] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);

  // Sync drafts whenever modal opens or persisted props change
  useEffect(() => {
    if (!open) return;
    setDraftName(displayName);
    setDraft(settings);
    setEditingActorId(null);
    setDraftAgent(null);
    setSaveState('idle');
    setSaveError(null);
    setActionFeedback(null);
    setConfirmResetThread(false);
    setConfirmClearDone(false);
  }, [open, displayName, settings]);

  const openAgentEditor = (actorId: ActorId) => {
    const base = ACTOR_ROSTER[actorId];
    const saved = agentOverrides[actorId];
    setEditingActorId(actorId);
    setDraftAgent({
      actorId,
      role: saved?.role || base.role,
      specialty: saved?.specialty || base.specialty,
      instructions: saved?.instructions || DEFAULT_AGENT_INSTRUCTIONS[actorId],
      model: saved?.model || 'default',
    });
    setSaveState('idle');
    setSaveError(null);
  };

  const trapRef = useFocusTrap(open);
  const [pendingNav, setPendingNav] = useState<{ type: 'tab'; tab: SettingsTab } | { type: 'agents_list' } | { type: 'close' } | null>(null);

  const closeAgentEditor = () => {
    setEditingActorId(null);
    setDraftAgent(null);
    setSaveState('idle');
    setSaveError(null);
    setPendingNav(null);
  };

  const requestCloseRef = useRef<() => void>(() => {});
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  // Escape key respects unsaved-changes guard
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        requestCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const fetchRuntimeStatus = useCallback(async () => {
    setLoadingStatus(true);
    setStatusError(null);
    try {
      const idToken = await getIdToken();
      const resp = await fetch('/api/admin/status', {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const json = (await resp.json()) as AdminStatusResponse & { error?: string };
      if (!resp.ok || !json.ok) {
        throw new Error(json.error || `Request failed (${resp.status}).`);
      }
      setRuntimeStatus(json);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Unable to load runtime status.');
    } finally {
      setLoadingStatus(false);
    }
  }, [getIdToken]);

  useEffect(() => {
    if (open && (activeTab === 'compute' || activeTab === 'data')) {
      void fetchRuntimeStatus();
    }
  }, [open, activeTab, fetchRuntimeStatus]);

  if (!open) return null;

  const isWorkspaceDirty =
    draftName.trim() !== displayName.trim() ||
    draft.autoReportEnabled !== settings.autoReportEnabled ||
    draft.autoDispatchEnabled !== settings.autoDispatchEnabled ||
    draft.maxAutoRevisions !== settings.maxAutoRevisions ||
    draft.defaultPriority !== settings.defaultPriority ||
    draft.chiefModel !== settings.chiefModel ||
    draft.workerModel !== settings.workerModel ||
    draft.chiefCustomGuidance.trim() !== settings.chiefCustomGuidance.trim() ||
    [...draft.disabledActors].sort().join(',') !== [...settings.disabledActors].sort().join(',');

  const currentSavedAgent = editingActorId ? agentOverrides[editingActorId] : undefined;
  const isAgentDirty = Boolean(
    editingActorId &&
      draftAgent &&
      (draftAgent.role.trim() !== (currentSavedAgent?.role || ACTOR_ROSTER[editingActorId].role) ||
        draftAgent.specialty.trim() !==
          (currentSavedAgent?.specialty || ACTOR_ROSTER[editingActorId].specialty) ||
        draftAgent.instructions.trim() !==
          (currentSavedAgent?.instructions || DEFAULT_AGENT_INSTRUCTIONS[editingActorId]) ||
        draftAgent.model !== (currentSavedAgent?.model || 'default') ||
        (editingActorId === 'elena' &&
          draft.chiefCustomGuidance.trim() !== settings.chiefCustomGuidance.trim())),
  );

  const isDirty = editingActorId ? isAgentDirty : isWorkspaceDirty;

  const toggleActorEnabled = (actorId: WorkerActorId) => {
    setSaveState('idle');
    setDraft((prev) => {
      const isPaused = prev.disabledActors.includes(actorId);
      return {
        ...prev,
        disabledActors: isPaused
          ? prev.disabledActors.filter((id) => id !== actorId)
          : [...prev.disabledActors, actorId],
      };
    });
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveState('idle');
    setSaveError(null);
    try {
      if (editingActorId && draftAgent) {
        await onSaveAgentOverride({
          ...draftAgent,
          role: draftAgent.role.trim() || ACTOR_ROSTER[editingActorId].role,
          specialty: draftAgent.specialty.trim().slice(0, VALIDATION_LIMITS.agentSpecialtyMax),
          instructions: draftAgent.instructions
            .trim()
            .slice(0, VALIDATION_LIMITS.agentInstructionsMax),
        });
        if (
          editingActorId === 'elena' &&
          draft.chiefCustomGuidance.trim() !== settings.chiefCustomGuidance.trim()
        ) {
          await onSaveSettings(draftName.trim() || 'Workspace Owner', {
            ...draft,
            chiefCustomGuidance: draft.chiefCustomGuidance.slice(
              0,
              VALIDATION_LIMITS.chiefCustomGuidanceMax,
            ),
          });
        }
      } else {
        await onSaveSettings(draftName.trim() || 'Workspace Owner', {
          ...draft,
          chiefCustomGuidance: draft.chiefCustomGuidance.slice(
            0,
            VALIDATION_LIMITS.chiefCustomGuidanceMax,
          ),
        });
      }
      setSaveState('saved');
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => setSaveState('idle'), 2500);
    } catch (err) {
      setSaveState('error');
      setSaveError(err instanceof Error ? err.message : 'Could not save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleResetAgent = async () => {
    if (!editingActorId) return;
    setActionBusy('agent-reset');
    setSaveError(null);
    try {
      await onResetAgentOverride(editingActorId);
      const base = ACTOR_ROSTER[editingActorId];
      setDraftAgent({
        actorId: editingActorId,
        role: base.role,
        specialty: base.specialty,
        instructions: DEFAULT_AGENT_INSTRUCTIONS[editingActorId],
        model: 'default',
      });
      setSaveState('saved');
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => setSaveState('idle'), 2500);
    } catch (err) {
      setSaveState('error');
      setSaveError(err instanceof Error ? err.message : 'Could not reset agent.');
    } finally {
      setActionBusy(null);
    }
  };

  const handleConfirmResetThread = async () => {
    setActionBusy('thread');
    setActionFeedback(null);
    try {
      await onResetConversation();
      setConfirmResetThread(false);
      setActionFeedback('Elena’s conversation and session checkpoint were cleared.');
    } catch (err) {
      setActionFeedback(err instanceof Error ? err.message : 'Could not reset conversation.');
    } finally {
      setActionBusy(null);
    }
  };

  const handleConfirmClearDone = async () => {
    setActionBusy('done');
    setActionFeedback(null);
    try {
      await onClearDoneTasks();
      setConfirmClearDone(false);
      setActionFeedback('Completed cards and their temporary sandbox files were removed.');
    } catch (err) {
      setActionFeedback(err instanceof Error ? err.message : 'Could not remove completed cards.');
    } finally {
      setActionBusy(null);
    }
  };

  const handleSeed = async () => {
    setActionBusy('seed');
    setActionFeedback(null);
    try {
      await onSeedBoard();
      setActionFeedback('Starter tasks added to Backlog.');
    } catch (err) {
      setActionFeedback(err instanceof Error ? err.message : 'Could not seed starter tasks.');
    } finally {
      setActionBusy(null);
    }
  };

  const requestClose = () => {
    if (isDirty) {
      setPendingNav({ type: 'close' });
      return;
    }
    onClose();
  };
  requestCloseRef.current = requestClose;

  const confirmDiscardNav = () => {
    const action = pendingNav;
    setPendingNav(null);
    if (!action) return;
    if (action.type === 'close') {
      closeAgentEditor();
      onClose();
    } else if (action.type === 'agents_list') {
      closeAgentEditor();
    } else if (action.type === 'tab') {
      setActiveTab(action.tab);
      if (action.tab !== 'agents') closeAgentEditor();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-6 bg-[#111318]/45 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div
        ref={trapRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-settings-title"
        className="w-full sm:max-w-4xl h-[94dvh] sm:h-auto sm:max-h-[88vh] bg-white border-t sm:border border-[#E2E5E9] shadow-2xl rounded-t-2xl sm:rounded-md flex flex-col overflow-hidden"
      >
        <div className="sm:hidden pt-2.5 pb-0.5 flex justify-center shrink-0">
          <span className="w-10 h-1 rounded-full bg-[#D1D5DB]" aria-hidden="true" />
        </div>
        {/* Header */}
        <div className="px-4 sm:px-6 py-3 sm:py-4 border-b border-[#E2E5E9] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-baseline gap-2.5 sm:gap-3 min-w-0">
            <h2
              id="admin-settings-title"
              className="font-display text-[18px] sm:text-[19px] font-semibold tracking-[-0.02em] text-[#111318] whitespace-nowrap"
            >
              Admin Settings
            </h2>
            {runtimeStatus?.isAdmin && (
              <span className="text-[11.5px] sm:text-[12px] font-medium text-[#1D4ED8] whitespace-nowrap">
                Verified Admin
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={requestClose}
            aria-label="Close settings"
            className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center p-1.5 -mr-1.5 sm:mr-0 text-[#6B7280] hover:text-[#111318] hover:bg-[#F3F4F6] rounded-md transition-colors cursor-pointer"
          >
            <X className="w-4.5 h-4.5" />
          </button>
        </div>

        {/* Body: Left Navigation + Content Pane */}
        <div className="flex-1 min-h-0 flex flex-col sm:flex-row overflow-hidden">
          <nav
            role="tablist"
            aria-label="Settings sections"
            className="sm:w-48 shrink-0 border-b sm:border-b-0 sm:border-r border-[#E2E5E9] bg-[#F8F9FA] px-3 py-2 sm:py-3 flex sm:flex-col gap-1 overflow-x-auto no-scrollbar kanban-scroll"
          >
            {TABS.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    if (tab.id === activeTab && !editingActorId) return;
                    if (isDirty) {
                      setPendingNav({ type: 'tab', tab: tab.id });
                      return;
                    }
                    setActiveTab(tab.id);
                    if (tab.id !== 'agents') closeAgentEditor();
                  }}
                  className={`text-left min-h-[40px] sm:min-h-0 px-3 py-2 text-[13.5px] rounded-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-white text-[#111318] font-semibold border border-[#E2E5E9]'
                      : 'text-[#4B5563] hover:text-[#111318] border border-transparent'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>

          <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-5 sm:py-6 kanban-scroll">
            {/* TAB: GENERAL */}
            {activeTab === 'general' && (
              <div>
                <h3 className="font-display text-[16px] font-semibold text-[#111318]">
                  Workspace & automation
                </h3>
                <p className="mt-1 text-[13px] text-[#6B7280]">
                  Configure your profile label, new-card defaults, and how Elena coordinates finished work.
                </p>

                <div className="mt-6 pb-5 border-b border-[#E2E5E9]">
                  <label
                    htmlFor="settings-display-name"
                    className="block text-[13px] font-medium text-[#111318] mb-2"
                  >
                    Display name
                  </label>
                  <input
                    id="settings-display-name"
                    type="text"
                    maxLength={VALIDATION_LIMITS.displayNameMax}
                    value={draftName}
                    onChange={(e) => {
                      setDraftName(e.target.value);
                      setSaveState('idle');
                    }}
                    className="w-full max-w-md min-h-[44px] sm:min-h-0 px-3.5 py-2 text-[16px] sm:text-[14px] text-[#111318] bg-white border border-[#D1D5DB] rounded-sm focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                <SettingToggle
                  label="Automatic worker handoff reports"
                  description="When a specialist finishes a deliverable or hits a blocker, report automatically to Elena so she reviews it and briefs you."
                  checked={draft.autoReportEnabled}
                  onChange={(next) => {
                    setDraft((p) => ({ ...p, autoReportEnabled: next }));
                    setSaveState('idle');
                  }}
                />

                <SettingToggle
                  label="Auto-dispatch assigned tasks"
                  description="Allow Elena to start specialists immediately upon assignment. When off, tasks are staged in Assigned until you trigger them."
                  checked={draft.autoDispatchEnabled}
                  onChange={(next) => {
                    setDraft((p) => ({ ...p, autoDispatchEnabled: next }));
                    setSaveState('idle');
                  }}
                />

                <div className="py-5 border-b border-[#E2E5E9] grid grid-cols-1 sm:grid-cols-2 gap-6">
                  <div>
                    <label
                      htmlFor="settings-max-revisions"
                      className="block text-[13.5px] font-medium text-[#111318] mb-1.5"
                    >
                      Max automatic revisions
                    </label>
                    <p className="text-[12.5px] text-[#6B7280] mb-3">
                      Cap how many times Elena may send a deliverable back automatically.
                    </p>
                    <Select
                      id="settings-max-revisions"
                      value={draft.maxAutoRevisions}
                      options={REVISION_OPTIONS}
                      onChange={(nextVal) => {
                        setDraft((p) => ({ ...p, maxAutoRevisions: nextVal }));
                        setSaveState('idle');
                      }}
                      className="w-full sm:max-w-[240px]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="settings-default-priority"
                      className="block text-[13.5px] font-medium text-[#111318] mb-1.5"
                    >
                      Default priority for new cards
                    </label>
                    <p className="text-[12.5px] text-[#6B7280] mb-3">
                      Pre-selected priority whenever you open New task.
                    </p>
                    <Select
                      id="settings-default-priority"
                      value={draft.defaultPriority}
                      options={PRIORITY_OPTIONS}
                      onChange={(nextVal) => {
                        setDraft((p) => ({ ...p, defaultPriority: nextVal }));
                        setSaveState('idle');
                      }}
                      className="w-full sm:max-w-[240px]"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* TAB: AGENTS (Calm list -> focused drill-down editor) */}
            {activeTab === 'agents' && !editingActorId && (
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
                      onChange={(nextModel) => {
                        setDraft((p) => ({ ...p, chiefModel: nextModel }));
                        setSaveState('idle');
                      }}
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
                      onChange={(nextModel) => {
                        setDraft((p) => ({ ...p, workerModel: nextModel }));
                        setSaveState('idle');
                      }}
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
                          onClick={() => openAgentEditor(actorId)}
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
                              <span className="text-[12.5px] text-[#6B7280] truncate">
                                {effectiveRole}
                              </span>
                              {isCustomized && (
                                <span className="text-[11.5px] font-medium text-[#1D4ED8] whitespace-nowrap">
                                  · Custom
                                </span>
                              )}
                            </div>
                            <p className="text-[12.5px] text-[#6B7280] truncate">
                              {effectiveSpecialty}
                            </p>
                          </div>
                        </button>

                        <div className="flex items-center gap-2 shrink-0">
                          {isWorker && (
                            <button
                              type="button"
                              aria-pressed={!isPaused}
                              aria-label={`${isPaused ? 'Resume' : 'Pause'} ${actor.name}`}
                              onClick={() => toggleActorEnabled(actorId)}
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
                            onClick={() => openAgentEditor(actorId)}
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
                      Deletes the direct message thread and saved session checkpoint ({messageCount} messages).
                    </p>
                  </div>
                  {!confirmResetThread ? (
                    <button
                      type="button"
                      onClick={() => setConfirmResetThread(true)}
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
                        onClick={handleConfirmResetThread}
                        className="px-3.5 py-2 text-[13px] font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-sm transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {actionBusy === 'thread' ? 'Clearing…' : 'Confirm reset'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmResetThread(false)}
                        className="px-3 py-2 text-[13px] text-[#4B5563] hover:text-[#111318] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB: AGENTS — Focused Single-Agent Editor */}
            {activeTab === 'agents' && editingActorId && draftAgent && (() => {
              const baseActor = ACTOR_ROSTER[editingActorId];
              const isCustomized = Boolean(agentOverrides[editingActorId]);
              const defaultModelId =
                editingActorId === 'elena' ? draft.chiefModel : draft.workerModel;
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
                      onClick={() => {
                        if (isAgentDirty) {
                          setPendingNav({ type: 'agents_list' });
                          return;
                        }
                        closeAgentEditor();
                      }}
                      className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#4B5563] hover:text-[#111318] transition-colors cursor-pointer"
                    >
                      <ArrowLeft className="w-4 h-4" />
                      All agents
                    </button>

                    {isCustomized && (
                      <button
                        type="button"
                        disabled={actionBusy === 'agent-reset'}
                        onClick={() => void handleResetAgent()}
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
                      <p className="text-[13px] text-[#6B7280]">
                        {draftAgent.role || baseActor.role}
                      </p>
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
                          onChange={(e) => {
                            setDraftAgent((p) => (p ? { ...p, role: e.target.value } : p));
                            setSaveState('idle');
                          }}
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
                          onChange={(nextModel) => {
                            setDraftAgent((p) => (p ? { ...p, model: nextModel } : p));
                            setSaveState('idle');
                          }}
                        />
                      </div>
                    </div>

                    <div>
                      <div className="flex items-baseline justify-between gap-2 mb-1.5">
                        <label
                          htmlFor="agent-specialty"
                          className="text-[13px] font-medium text-[#111318]"
                        >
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
                        onChange={(e) => {
                          setDraftAgent((p) => (p ? { ...p, specialty: e.target.value } : p));
                          setSaveState('idle');
                        }}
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
                        onChange={(e) => {
                          setDraftAgent((p) => (p ? { ...p, instructions: e.target.value } : p));
                          setSaveState('idle');
                        }}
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
                          onChange={(e) => {
                            setDraft((p) => ({ ...p, chiefCustomGuidance: e.target.value }));
                            setSaveState('idle');
                          }}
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
                          onClick={() => {
                            if (isAgentDirty) {
                              setPendingNav({ type: 'tab', tab: 'connectors' });
                              return;
                            }
                            closeAgentEditor();
                            setActiveTab('connectors');
                          }}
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
                                setSaveState('error');
                                setSaveError(
                                  err instanceof Error
                                    ? err.message
                                    : 'Could not update connector scope.',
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
            })()}

            {/* TAB: CONNECTORS */}
            {activeTab === 'connectors' && (
              <McpConnectorsPanel
                connectors={mcpConnectors}
                getIdToken={getIdToken}
                onSaveConnector={onSaveMcpConnector}
                onToggleConnectorEnabled={onToggleMcpConnectorEnabled}
                onDeleteConnector={onDeleteMcpConnector}
              />
            )}

            {/* TAB: COMPUTE */}
            {activeTab === 'compute' && (
              <div>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h3 className="font-display text-[16px] font-semibold text-[#111318]">
                      Compute & runtime limits
                    </h3>
                    <p className="mt-1 text-[13px] text-[#6B7280]">
                      Live server status fetched using your verified Firebase session token.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={loadingStatus}
                    onClick={() => void fetchRuntimeStatus()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium text-[#374151] border border-[#D1D5DB] hover:border-[#111318] rounded-sm transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingStatus ? 'animate-spin' : ''}`} />
                    Refresh
                  </button>
                </div>

                {statusError && (
                  <p className="mt-4 text-[13px] text-[#B91C1C]">{statusError}</p>
                )}

                {loadingStatus && !runtimeStatus ? (
                  <p className="mt-6 text-[13.5px] text-[#6B7280]">Checking runtime status…</p>
                ) : runtimeStatus ? (
                  <div className="mt-6">
                    <div className="grid grid-cols-2 sm:grid-cols-4 border border-[#E2E5E9] bg-[#F8F9FA]">
                      <div className="p-4 border-b sm:border-b-0 border-r border-[#E2E5E9]">
                        <div className="text-[11.5px] text-[#6B7280]">Elena model (saved)</div>
                        <div className="mt-1 font-mono text-[12.5px] font-medium text-[#111318] truncate" title={settings.chiefModel}>
                          {settings.chiefModel}
                        </div>
                      </div>
                      <div className="p-4 border-b sm:border-b-0 sm:border-r border-[#E2E5E9]">
                        <div className="text-[11.5px] text-[#6B7280]">Worker model (saved)</div>
                        <div className="mt-1 font-mono text-[12.5px] font-medium text-[#111318] truncate" title={settings.workerModel}>
                          {settings.workerModel}
                        </div>
                      </div>
                      <div className="p-4 border-r border-[#E2E5E9]">
                        <div className="text-[11.5px] text-[#6B7280]">Active workers</div>
                        <div className="mt-1 font-mono text-[13px] font-medium text-[#111318] tabular-nums">
                          {runtimeStatus.activeWorkerCount}
                        </div>
                      </div>
                      <div className="p-4">
                        <div className="text-[11.5px] text-[#6B7280]">Server uptime</div>
                        <div className="mt-1 font-mono text-[13px] font-medium text-[#111318] tabular-nums">
                          {formatUptime(runtimeStatus.uptimeSeconds)}
                        </div>
                      </div>
                    </div>
                    <p className="mt-3 text-[12px] text-[#6B7280]">
                      Orchestrator: <span className="font-mono text-[#111318]">libfx {runtimeStatus.libfxBackend}</span> · API key managed server-side in <span className="font-medium text-[#111318]">Settings → Secrets</span>.
                    </p>

                    <div className="mt-6 pt-5 border-t border-[#E2E5E9]">
                      <h4 className="text-[13.5px] font-semibold text-[#111318] mb-3">
                        Per-task sandbox quotas
                      </h4>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-[13px]">
                        <div>
                          <div className="text-[#6B7280]">Max file write</div>
                          <div className="font-mono font-medium text-[#111318] tabular-nums mt-0.5">
                            {formatBytes(runtimeStatus.computeSandbox.maxFileWriteBytes)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[#6B7280]">Max workspace size</div>
                          <div className="font-mono font-medium text-[#111318] tabular-nums mt-0.5">
                            {formatBytes(runtimeStatus.computeSandbox.maxTotalBytes)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[#6B7280]">Max files / card</div>
                          <div className="font-mono font-medium text-[#111318] tabular-nums mt-0.5">
                            {runtimeStatus.computeSandbox.maxFiles}
                          </div>
                        </div>
                        <div>
                          <div className="text-[#6B7280]">Command timeout</div>
                          <div className="font-mono font-medium text-[#111318] tabular-nums mt-0.5">
                            {runtimeStatus.computeSandbox.maxTimeoutMs / 1000}s max
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="mt-6 pt-5 border-t border-[#E2E5E9]">
                      <h4 className="text-[13.5px] font-semibold text-[#111318] mb-1.5">
                        Allowed sandbox commands
                      </h4>
                      <p className="text-[12.5px] text-[#6B7280] mb-3">
                        Executed with <span className="font-mono text-[#111318]">shell: false</span> and scrubbed environment variables.
                      </p>
                      <p className="font-mono text-[12px] leading-relaxed text-[#374151]">
                        {runtimeStatus.computeSandbox.allowedCommands.join(' · ')}
                      </p>
                    </div>

                    {runtimeStatus.isAdmin && runtimeStatus.activeWorkerTaskIds.length > 0 && (
                      <div className="mt-6 pt-5 border-t border-[#E2E5E9]">
                        <h4 className="text-[13.5px] font-semibold text-[#111318] mb-2">
                          Running task IDs (admin view)
                        </h4>
                        <p className="font-mono text-[12px] text-[#374151]">
                          {runtimeStatus.activeWorkerTaskIds.join(', ')}
                        </p>
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            )}

            {/* TAB: DATA & ACCESS */}
            {activeTab === 'data' && (
              <div>
                <h3 className="font-display text-[16px] font-semibold text-[#111318]">
                  Account access & workspace data
                </h3>
                <p className="mt-1 text-[13px] text-[#6B7280]">
                  Inspect your verified identity, export board records, or clean up completed cards.
                </p>

                <div className="mt-6 border border-[#E2E5E9] bg-[#F8F9FA] p-5 space-y-3 text-[13px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[#6B7280]">Signed-in email</span>
                    <span className="font-medium text-[#111318]">{userEmail || 'Unknown'}</span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#E2E5E9]">
                    <span className="text-[#6B7280]">Verification & role</span>
                    <span className="inline-flex items-center gap-1.5 font-medium text-[#111318]">
                      <ShieldCheck className="w-4 h-4 text-[#1D4ED8]" />
                      {userEmailVerified ? 'Verified email' : 'Unverified'}
                      {runtimeStatus?.isAdmin ? ' · Admin' : ' · Workspace Owner'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#E2E5E9]">
                    <span className="text-[#6B7280]">User ID</span>
                    <span className="font-mono text-[12px] text-[#374151]">{userId}</span>
                  </div>
                </div>

                <div className="mt-6 border-t border-[#E2E5E9]">
                  <div className="py-5 border-b border-[#E2E5E9] flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="text-[13.5px] font-medium text-[#111318]">
                        Export workspace JSON
                      </div>
                      <p className="text-[12.5px] text-[#6B7280] mt-0.5 tabular-nums">
                        Download all {taskCount} cards, {messageCount} messages, and current settings locally.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        try {
                          onExportWorkspace();
                          setActionFeedback('Workspace export downloaded.');
                        } catch {
                          setActionFeedback('Could not export workspace.');
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-[#111318] border border-[#D1D5DB] hover:border-[#111318] rounded-sm transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Export JSON
                    </button>
                  </div>

                  {taskCount === 0 && (
                    <div className="py-5 border-b border-[#E2E5E9] flex flex-wrap items-center justify-between gap-4">
                      <div>
                        <div className="text-[13.5px] font-medium text-[#111318]">
                          Load starter tasks
                        </div>
                        <p className="text-[12.5px] text-[#6B7280] mt-0.5">
                          Populate Backlog with four sample cards if you haven’t seeded yet.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={actionBusy === 'seed'}
                        onClick={handleSeed}
                        className="px-3.5 py-2 text-[13px] font-medium text-[#111318] border border-[#D1D5DB] hover:border-[#111318] rounded-sm transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                      >
                        {actionBusy === 'seed' ? 'Loading…' : 'Seed starter board'}
                      </button>
                    </div>
                  )}

                  <div className="py-5 border-b border-[#E2E5E9] flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="text-[13.5px] font-medium text-[#111318]">
                        Delete completed cards
                      </div>
                      <p className="text-[12.5px] text-[#6B7280] mt-0.5 tabular-nums">
                        Permanently remove {doneCount} card{doneCount === 1 ? '' : 's'} in Done and clear their temporary sandbox folders.
                      </p>
                    </div>

                    {!confirmClearDone ? (
                      <button
                        type="button"
                        disabled={doneCount === 0}
                        onClick={() => setConfirmClearDone(true)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-[#B91C1C] border border-[#FECACA] hover:bg-[#FEF2F2] rounded-sm transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Clear Done
                      </button>
                    ) : (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={actionBusy === 'done'}
                          onClick={handleConfirmClearDone}
                          className="px-3.5 py-2 text-[13px] font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-sm transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {actionBusy === 'done' ? 'Removing…' : 'Confirm delete'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmClearDone(false)}
                          className="px-3 py-2 text-[13px] text-[#4B5563] hover:text-[#111318] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <p className="mt-5 text-[12.5px] text-[#6B7280] leading-relaxed">
                  All records are strictly scoped to your authenticated user path in Cloud Firestore, API keys remain server-side only, and sandbox endpoints verify your signed ID token before serving files.
                </p>
              </div>
            )}

            {actionFeedback && (
              <p className="mt-5 text-[13px] font-medium text-[#1D4ED8]">{actionFeedback}</p>
            )}
          </div>
        </div>

        {pendingNav && (
          <div className="px-4 sm:px-6 py-2.5 bg-[#FFFBEB] border-t border-[#FDE68A] flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-[#92400E] shrink-0">
            <span>You have unsaved changes. Discard them and continue?</span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setPendingNav(null)}
                className="px-2.5 py-1 font-medium text-[#4B5563] hover:text-[#111318] cursor-pointer"
              >
                Keep editing
              </button>
              <button
                type="button"
                onClick={confirmDiscardNav}
                className="px-2.5 py-1 font-medium text-white bg-[#B45309] hover:bg-[#92400E] rounded-sm cursor-pointer"
              >
                Discard
              </button>
            </div>
          </div>
        )}

        {/* Footer Save Bar */}
        <div className="px-4 sm:px-6 pt-3 pb-[max(0.875rem,env(safe-area-inset-bottom))] bg-[#F8F9FA] border-t border-[#E2E5E9] flex items-center justify-between gap-3 shrink-0">
          <div className="text-[12.5px] min-h-[18px] truncate">
            {saveState === 'saved' && (
              <span className="inline-flex items-center gap-1.5 text-[#15803D] font-medium">
                <Check className="w-3.5 h-3.5" />
                Settings saved
              </span>
            )}
            {saveState === 'error' && (
              <span className="text-[#B91C1C]">{saveError || 'Failed to save.'}</span>
            )}
            {saveState === 'idle' && isDirty && (
              <span className="text-[#6B7280]">Unsaved changes</span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={requestClose}
              className="min-h-[42px] sm:min-h-0 px-3.5 sm:px-4 py-2 text-[13px] font-medium text-[#4B5563] hover:text-[#111318] transition-colors cursor-pointer"
            >
              Close
            </button>
            {activeTab !== 'connectors' && (
              <button
                type="button"
                disabled={saving || !isDirty}
                onClick={handleSave}
                className="min-h-[42px] sm:min-h-0 px-4 py-2 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-sm transition-colors cursor-pointer disabled:opacity-45 whitespace-nowrap"
              >
                {saving
                  ? 'Saving…'
                  : editingActorId
                  ? `Save ${ACTOR_ROSTER[editingActorId].name}`
                  : 'Save changes'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
