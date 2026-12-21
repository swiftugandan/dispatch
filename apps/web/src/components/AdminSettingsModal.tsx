import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { McpConnectorsPanel } from './McpConnectorsPanel';
import { GeneralSettingsTab } from './admin/GeneralSettingsTab';
import { AgentsSettingsTab } from './admin/AgentsSettingsTab';
import { ComputeSettingsTab } from './admin/ComputeSettingsTab';
import { ProjectsSettingsTab } from './admin/ProjectsSettingsTab';
import { DataAccessTab } from './admin/DataAccessTab';
import { useFocusTrap } from '../hooks/useFocusTrap';
import {
  ACTOR_ROSTER,
  DEFAULT_AGENT_INSTRUCTIONS,
  VALIDATION_LIMITS,
  type ActorId,
  type AdminStatusResponse,
  type AgentOverrideDTO,
  type McpAgentScopeMode,
  type McpConnectorDTO,
  type WorkerActorId,
  type WorkspaceSettingsDTO,
} from '@dispatch/contracts';

type SettingsTab = 'general' | 'projects' | 'agents' | 'connectors' | 'compute' | 'data';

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
  { id: 'projects', label: 'Projects' },
  { id: 'agents', label: 'Agents' },
  { id: 'connectors', label: 'Connectors' },
  { id: 'compute', label: 'Compute' },
  { id: 'data', label: 'Data & Access' },
];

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

  const trapRef = useFocusTrap(open);
  const [pendingNav, setPendingNav] = useState<
    { type: 'tab'; tab: SettingsTab } | { type: 'agents_list' } | { type: 'close' } | null
  >(null);

  const requestCloseRef = useRef<() => void>(() => {});
  const saveTimerRef = useRef<number | null>(null);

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

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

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
      const resp = await fetch('/api/admin/status', {
        credentials: 'same-origin',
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
  }, []);

  useEffect(() => {
    if (open && (activeTab === 'compute' || activeTab === 'data')) {
      void fetchRuntimeStatus();
    }
  }, [open, activeTab, fetchRuntimeStatus]);

  if (!open) return null;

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

  const closeAgentEditor = () => {
    setEditingActorId(null);
    setDraftAgent(null);
    setSaveState('idle');
    setSaveError(null);
    setPendingNav(null);
  };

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
      setActionFeedback('Done cards were removed.');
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
            {activeTab === 'general' && (
              <GeneralSettingsTab
                draftName={draftName}
                draft={draft}
                onChangeName={(name) => {
                  setDraftName(name);
                  setSaveState('idle');
                }}
                onChangeDraft={(updater) => {
                  setDraft(updater);
                  setSaveState('idle');
                }}
              />
            )}

            {activeTab === 'agents' && (
              <AgentsSettingsTab
                draft={draft}
                agentOverrides={agentOverrides}
                mcpConnectors={mcpConnectors}
                messageCount={messageCount}
                editingActorId={editingActorId}
                draftAgent={draftAgent}
                isAgentDirty={isAgentDirty}
                confirmResetThread={confirmResetThread}
                actionBusy={actionBusy}
                onChangeDraft={(updater) => {
                  setDraft(updater);
                  setSaveState('idle');
                }}
                onChangeDraftAgent={(updater) => {
                  setDraftAgent(updater);
                  setSaveState('idle');
                }}
                onToggleActorEnabled={toggleActorEnabled}
                onOpenAgentEditor={openAgentEditor}
                onRequestBackToList={() => {
                  if (isAgentDirty) {
                    setPendingNav({ type: 'agents_list' });
                    return;
                  }
                  closeAgentEditor();
                }}
                onResetAgent={handleResetAgent}
                onNavigateToConnectors={() => {
                  if (isAgentDirty) {
                    setPendingNav({ type: 'tab', tab: 'connectors' });
                    return;
                  }
                  closeAgentEditor();
                  setActiveTab('connectors');
                }}
                onUpdateMcpConnectorScope={onUpdateMcpConnectorScope}
                onScopeError={(msg) => {
                  setSaveState('error');
                  setSaveError(msg);
                }}
                onSetConfirmResetThread={setConfirmResetThread}
                onConfirmResetThread={handleConfirmResetThread}
              />
            )}

            {activeTab === 'projects' && <ProjectsSettingsTab />}

            {activeTab === 'connectors' && (
              <McpConnectorsPanel
                connectors={mcpConnectors}
                onSaveConnector={onSaveMcpConnector}
                onToggleConnectorEnabled={onToggleMcpConnectorEnabled}
                onDeleteConnector={onDeleteMcpConnector}
              />
            )}

            {activeTab === 'compute' && (
              <ComputeSettingsTab
                settings={settings}
                runtimeStatus={runtimeStatus}
                loadingStatus={loadingStatus}
                statusError={statusError}
                onRefresh={() => void fetchRuntimeStatus()}
              />
            )}

            {activeTab === 'data' && (
              <DataAccessTab
                userEmail={userEmail}
                userId={userId}
                userEmailVerified={userEmailVerified}
                runtimeStatus={runtimeStatus}
                taskCount={taskCount}
                doneCount={doneCount}
                messageCount={messageCount}
                confirmClearDone={confirmClearDone}
                actionBusy={actionBusy}
                onExportWorkspace={onExportWorkspace}
                onSetActionFeedback={setActionFeedback}
                onSeedBoard={handleSeed}
                onSetConfirmClearDone={setConfirmClearDone}
                onConfirmClearDone={handleConfirmClearDone}
              />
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
            {activeTab !== 'connectors' && activeTab !== 'projects' && (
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
