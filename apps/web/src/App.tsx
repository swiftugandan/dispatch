import { lazy, Suspense, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { LogOut, MessageSquare, PanelRightOpen, Plus, Settings } from 'lucide-react';
import { ActorStage } from './components/ActorStage';
import { ChiefDock } from './components/ChiefDock';
import { ErrorBoundary } from './components/ErrorBoundary';
import { KanbanBoard } from './components/KanbanBoard';
import { LandingPage } from './components/LandingPage';
import { LocalAuthModal } from './components/LocalAuthModal';
import { TaskListView } from './components/TaskListView';
import { WorkspaceToolbar } from './components/WorkspaceToolbar';
import {
  ExecutionProvider,
  useChiefStream,
  useExecutionActions,
  useWorkerStream,
} from './contexts/ExecutionContext';
import { McpGovernanceProvider, useMcpGovernance } from './contexts/McpGovernanceContext';
import { ToastProvider, useToast } from './contexts/ToastContext';
import { WorkspaceDataProvider, useWorkspaceData } from './contexts/WorkspaceDataContext';
import { useWorkspaceUi } from './hooks/useWorkspaceUi';
import type { StoredTask } from './lib/store';
import { getEffectiveActorRole } from '@dispatch/contracts';
import { MODEL_CATALOG, type ActorId, type ModelId } from '@dispatch/contracts';

const AdminSettingsModal = lazy(() =>
  import('./components/AdminSettingsModal').then((m) => ({ default: m.AdminSettingsModal })),
);
const NewTaskModal = lazy(() =>
  import('./components/tasks/NewTaskModal').then((m) => ({ default: m.NewTaskModal })),
);
const TaskInspectorDrawer = lazy(() =>
  import('./components/tasks/TaskInspectorDrawer').then((m) => ({
    default: m.TaskInspectorDrawer,
  })),
);

/** Leaf wrapper subscribing to WorkerStreamContext so WorkspaceShell never re-renders on worker tokens. */
function ConnectedActorStage({
  filterActor,
  onFilterActor,
  onFocusChief,
}: {
  filterActor: ActorId | 'all';
  onFilterActor: (actor: ActorId | 'all') => void;
  onFocusChief: () => void;
}) {
  const data = useWorkspaceData();
  const exec = useExecutionActions();
  const { liveCaptions } = useWorkerStream();

  return (
    <ActorStage
      tasks={data.tasks}
      activeWorkerTaskIds={exec.activeWorkerTaskIds}
      liveCaptions={liveCaptions}
      chiefStreaming={exec.chiefBusy}
      filterActor={filterActor}
      agentOverrides={data.agentOverrides}
      disabledActors={data.workspaceSettings.disabledActors}
      onFilterActor={onFilterActor}
      onFocusChief={onFocusChief}
    />
  );
}

/** Leaf wrapper subscribing to WorkerStreamContext for Board / List views. */
function ConnectedBoardSurface({
  viewMode,
  filteredTasks,
  hasActiveFilters,
  showProjects,
  onSelectTask,
  onOpenNewTask,
  onClearFilters,
  onAskChiefToSteer,
}: {
  viewMode: 'board' | 'list';
  filteredTasks: StoredTask[];
  hasActiveFilters: boolean;
  /** Label each card with its project: all projects are on screen and there is more than one. */
  showProjects: boolean;
  onSelectTask: (task: StoredTask) => void;
  onOpenNewTask: () => void;
  onClearFilters: () => void;
  onAskChiefToSteer: (task: StoredTask) => void;
}) {
  const data = useWorkspaceData();
  const governance = useMcpGovernance();
  const exec = useExecutionActions();
  const { liveCaptions } = useWorkerStream();

  if (viewMode === 'board') {
    return (
      <KanbanBoard
        tasks={filteredTasks}
        allTasks={data.tasks}
        projectNames={
          showProjects && data.projects.length > 1
            ? Object.fromEntries(data.projects.map((p) => [p.id, p.name]))
            : null
        }
        defaultProjectId={data.projects.find((p) => p.isDefault)?.id ?? null}
        totalTaskCount={data.tasks.length}
        activeWorkerTaskIds={exec.activeWorkerTaskIds}
        pendingApprovalTaskIds={governance.pendingApprovalTaskIds}
        liveStreams={liveCaptions}
        hasActiveFilters={hasActiveFilters}
        loading={data.loadingBoard}
        hasSeeded={Boolean(data.profile?.seeded)}
        seeding={data.seeding}
        onSelectTask={onSelectTask}
        onMoveTask={(taskId, col) => void data.moveTask(taskId, col)}
        onOpenNewTask={onOpenNewTask}
        onLoadSampleBoard={() => void data.loadSampleBoard()}
        onClearFilters={onClearFilters}
        onAskChiefToTriage={() => void exec.sendToChief('Triage the backlog and assign the team.')}
        onAskChiefToSteer={onAskChiefToSteer}
        onStopWorker={exec.stopWorker}
        onResumeWorker={exec.resumeWorker}
        onClearDone={data.clearDoneTasks}
      />
    );
  }

  return (
    <TaskListView
      tasks={filteredTasks}
      activeWorkerTaskIds={exec.activeWorkerTaskIds}
      liveCaptions={liveCaptions}
      hasActiveFilters={hasActiveFilters}
      onSelectTask={onSelectTask}
      onOpenNewTask={onOpenNewTask}
      onClearFilters={onClearFilters}
    />
  );
}

/** Leaf wrapper subscribing to ChiefStreamContext so Elena's token stream stays isolated to the dock. */
function ConnectedChiefDock({
  chiefModelLabel,
  chiefRoleLabel,
  onResetThread,
  onOpenTaskByRef,
  onCollapseDesktop,
  onCloseMobile,
  inputRef,
}: {
  chiefModelLabel: string;
  chiefRoleLabel: string;
  onResetThread: () => void;
  onOpenTaskByRef: (ref: string) => void;
  onCollapseDesktop?: () => void;
  onCloseMobile?: () => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const data = useWorkspaceData();
  const governance = useMcpGovernance();
  const exec = useExecutionActions();
  const chief = useChiefStream();
  const activeWorkerCount = Object.keys(exec.activeWorkerTaskIds).length;

  return (
    <ChiefDock
      messages={data.messages}
      tasks={data.tasks}
      activeWorkerCount={activeWorkerCount}
      streamingText={chief.chiefStreamText}
      activeTools={chief.chiefActiveTools}
      busy={chief.chiefBusy}
      errorText={chief.chiefError}
      draftPrompt={chief.chiefDraft}
      chiefModelLabel={chiefModelLabel}
      chiefRoleLabel={chiefRoleLabel}
      pendingApprovals={governance.chiefPendingApprovals}
      pendingStepUps={governance.chiefPendingStepUps}
      onRespondMcpApproval={governance.respondApproval}
      onAuthorizeMcpStepUp={governance.authorizeStepUp}
      onDismissMcpStepUp={governance.dismissStepUp}
      onDraftChange={exec.setChiefDraft}
      onSend={exec.sendToChief}
      onRetryLast={
        chief.lastFailedChiefText
          ? () => void exec.sendToChief(chief.lastFailedChiefText!)
          : undefined
      }
      onStopStreaming={exec.stopChiefStreaming}
      onResetThread={onResetThread}
      onOpenTaskByRef={onOpenTaskByRef}
      onCollapseDesktop={onCollapseDesktop}
      onCloseMobile={onCloseMobile}
      inputRef={inputRef}
    />
  );
}

/** Leaf wrapper subscribing to WorkerStreamContext for the active task inspector drawer. */
function ConnectedTaskInspector({
  task,
  hasPrev,
  hasNext,
  onSelectPrev,
  onSelectNext,
  onOpenTask,
  onClose,
  onAskElena,
}: {
  task: StoredTask;
  hasPrev: boolean;
  hasNext: boolean;
  onSelectPrev: () => void;
  onSelectNext: () => void;
  onOpenTask: (taskId: string) => void;
  onClose: () => void;
  onAskElena: (prompt: string) => void;
}) {
  const data = useWorkspaceData();
  const governance = useMcpGovernance();
  const exec = useExecutionActions();
  const { liveTranscripts } = useWorkerStream();

  const selectedTaskPendingApprovals = useMemo(
    () => governance.pendingMcpApprovals.filter((a) => a.taskId === task.id),
    [governance.pendingMcpApprovals, task.id],
  );
  const selectedTaskPendingStepUps = useMemo(
    () => governance.pendingMcpStepUps.filter((s) => s.taskId === task.id),
    [governance.pendingMcpStepUps, task.id],
  );

  if (!data.user) return null;

  return (
    <TaskInspectorDrawer
      task={task}
      userId={data.user.uid}
      isRunning={Boolean(exec.activeWorkerTaskIds[task.id])}
      liveStreamText={liveTranscripts[task.id] ?? ''}
      activeWorkerId={exec.activeWorkerTaskIds[task.id]}
      logRefreshKey={data.taskLogRefreshMap[task.id] ?? 0}
      hasPrev={hasPrev}
      hasNext={hasNext}
      onSelectPrev={onSelectPrev}
      onSelectNext={onSelectNext}
      onOpenTask={onOpenTask}
      runningTaskIds={exec.activeWorkerTaskIds}
      onClose={onClose}
      onAskElena={onAskElena}
      onMoveTask={data.moveTask}
      onUpdateDetails={data.updateTask}
      onStopWorker={exec.stopWorker}
      onResumeWorker={exec.resumeWorker}
      pendingApprovals={selectedTaskPendingApprovals}
      pendingStepUps={selectedTaskPendingStepUps}
      onRespondMcpApproval={governance.respondApproval}
      onAuthorizeMcpStepUp={governance.authorizeStepUp}
      onDismissMcpStepUp={governance.dismissStepUp}
      onDelete={data.deleteTask}
    />
  );
}

function WorkspaceShell() {
  const { pushToast } = useToast();
  const data = useWorkspaceData();
  const exec = useExecutionActions();

  const ui = useWorkspaceUi({
    isAuthenticated: Boolean(data.user),
    tasks: data.tasks,
    defaultProjectId: data.projects.find((p) => p.isDefault)?.id ?? null,
    tasksRef: data.tasksRef,
    onSetChiefDraft: exec.setChiefDraft,
  });

  const effectiveChiefModelId: ModelId =
    data.agentOverrides.elena?.model && data.agentOverrides.elena.model !== 'default'
      ? data.agentOverrides.elena.model
      : data.workspaceSettings.chiefModel;
  const chiefModelLabel =
    MODEL_CATALOG.find((m) => m.id === effectiveChiefModelId)?.label ?? effectiveChiefModelId;
  const chiefRoleLabel = getEffectiveActorRole('elena', data.agentOverrides);

  const [authModalOpen, setAuthModalOpen] = useState(false);

  const handleOpenWorkspaceClick = async () => {
    if (data.user) {
      ui.setShowLanding(false);
      return;
    }
    if (!data.databaseReady || data.authMode === 'local_password') {
      setAuthModalOpen(true);
      return;
    }
    const ok = await data.refreshAuth();
    if (ok) {
      ui.setShowLanding(false);
    } else {
      setAuthModalOpen(true);
    }
  };

  const handleResetThread = () => {
    void exec.resetChiefThread().catch((err) =>
      pushToast('error', err instanceof Error ? err.message : 'Could not clear thread.'),
    );
  };

  // Opening /workspace directly (for example after a refresh) while signed out: sign in
  // automatically in local_owner mode, otherwise prompt. This runs once per page load, so a
  // later sign out does not reopen the dialog.
  const autoSignInAttemptedRef = useRef(false);
  const needsSignInOnLoad = !ui.showLanding && data.authReady && !data.user;
  useEffect(() => {
    if (!needsSignInOnLoad || autoSignInAttemptedRef.current) return;
    autoSignInAttemptedRef.current = true;
    handleOpenWorkspaceClick().catch(() => setAuthModalOpen(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsSignInOnLoad]);

  if (!data.authReady) {
    return (
      <div className="min-h-screen bg-[#F6F7F8] flex items-center justify-center">
        <p className="text-sm text-[#6B7280]">Loading Dispatch…</p>
      </div>
    );
  }

  if (!data.user || ui.showLanding) {
    return (
      <>
        <LandingPage
          isSignedIn={Boolean(data.user)}
          signingIn={data.signingIn}
          authError={data.authError}
          onSignIn={() => void handleOpenWorkspaceClick()}
        />
        <LocalAuthModal
          open={authModalOpen}
          databaseReady={data.databaseReady}
          hasUsers={data.hasUsers}
          signingIn={data.signingIn}
          authError={data.authError}
          onClose={() => {
            setAuthModalOpen(false);
            // Dismissing sign-in leaves the workspace route; go back to the landing page.
            ui.setShowLanding(true, { replace: true });
          }}
          onLogin={async (email, password) => {
            const ok = await data.loginLocal(email, password);
            if (ok) ui.setShowLanding(false);
            return ok;
          }}
          onRegister={async (email, displayName, password) => {
            const ok = await data.registerLocal(email, displayName, password);
            if (ok) ui.setShowLanding(false);
            return ok;
          }}
          onRetryConnection={async () => {
            const ok = await data.refreshAuth();
            if (ok) ui.setShowLanding(false);
            return ok;
          }}
        />
      </>
    );
  }

  const activeWorkerCount = Object.keys(exec.activeWorkerTaskIds).length;
  const doneCount = data.tasks.filter((t) => t.column === 'done').length;

  return (
    <div className="h-[100dvh] flex flex-col bg-[#F6F7F8] overflow-hidden">
      {/* Top Bar Contract: single clean row, 3 balanced zones */}
      <header className="px-4 sm:px-5 h-14 bg-white border-b border-[#E2E5E9] flex items-center justify-between gap-3 sm:gap-8 shrink-0">
        <button
          type="button"
          onClick={() => {
            ui.setShowLanding(true);
            window.scrollTo({ top: 0 });
          }}
          title="View landing page"
          className="font-display text-[17px] font-bold tracking-tight text-[#111318] hover:text-[#1D4ED8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          Dispatch
        </button>

        <div className="hidden md:flex items-center gap-6 text-[13px] text-[#6B7280] tabular-nums">
          <span className="whitespace-nowrap shrink-0">
            {data.tasks.length} {data.tasks.length === 1 ? 'card' : 'cards'}
          </span>
          <span className="whitespace-nowrap shrink-0">{activeWorkerCount} active</span>
          <span className="whitespace-nowrap shrink-0">{doneCount} done</span>
        </div>

        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
          {ui.chiefDockCollapsed && (
            <button
              type="button"
              onClick={() => ui.setChiefDockCollapsed(false)}
              title="Open Elena panel (Cmd/Ctrl + /)"
              className="hidden lg:inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-[#1D4ED8] bg-[#EFF6FF] hover:bg-[#DBEAFE] rounded-lg whitespace-nowrap shrink-0 transition-colors cursor-pointer"
            >
              <PanelRightOpen className="w-3.5 h-3.5" />
              Elena
            </button>
          )}

          <button
            type="button"
            onClick={() => ui.setMobileDockOpen(true)}
            className="lg:hidden inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 text-[13px] font-medium text-[#1D4ED8] bg-[#EFF6FF] hover:bg-[#DBEAFE] rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
          >
            <MessageSquare className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
            <span>Elena</span>
          </button>

          <button
            type="button"
            onClick={() => ui.setNewTaskOpen(true)}
            aria-label="New task"
            title="New task (N)"
            className="inline-flex items-center justify-center gap-1.5 min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 px-2.5 sm:px-3.5 py-1.5 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span className="hidden sm:inline">New task</span>
          </button>

          <button
            type="button"
            onClick={() => ui.setSettingsOpen(true)}
            aria-label="Admin settings"
            title="Admin settings"
            className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center p-2 text-[#6B7280] hover:text-[#111318] hover:bg-[#F3F4F6] rounded-lg transition-colors shrink-0 cursor-pointer"
          >
            <Settings className="w-4 h-4" />
          </button>

          {data.authMode === 'local_password' && (
            <button
              type="button"
              onClick={() => {
                void data.signOutUser();
                ui.setShowLanding(true);
              }}
              aria-label="Sign out"
              title="Sign out"
              className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center p-2 text-[#6B7280] hover:text-[#111318] hover:bg-[#F3F4F6] rounded-lg transition-colors shrink-0 cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          )}
        </div>
      </header>

      {/* Main Split Workspace: Actor Stage + Toolbar + Board/List | Chief of Staff Command Dock */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
          <ConnectedActorStage
            filterActor={ui.filterActor}
            onFilterActor={ui.setFilterActor}
            onFocusChief={ui.focusChiefDock}
          />

          <WorkspaceToolbar
            viewMode={ui.viewMode}
            onViewModeChange={ui.setViewMode}
            searchQuery={ui.searchQuery}
            onSearchChange={ui.setSearchQuery}
            priorityFilter={ui.priorityFilter}
            onPriorityFilterChange={ui.setPriorityFilter}
            projects={data.projects}
            projectFilter={ui.projectFilter}
            onProjectFilterChange={ui.setProjectFilter}
            totalCount={data.tasks.length}
            visibleCount={ui.filteredTasks.length}
            hasActiveFilters={ui.hasActiveFilters}
            onClearFilters={ui.clearFilters}
            searchInputRef={ui.searchInputRef}
          />

          <ErrorBoundary>
            <ConnectedBoardSurface
              viewMode={ui.viewMode}
              filteredTasks={ui.filteredTasks}
              hasActiveFilters={ui.hasActiveFilters}
              showProjects={ui.projectFilter === 'all'}
              onSelectTask={(task) => ui.setSelectedTaskId(task.id)}
              onOpenNewTask={() => ui.setNewTaskOpen(true)}
              onClearFilters={ui.clearFilters}
              onAskChiefToSteer={(task) =>
                ui.askElenaAboutTask(`Please steer ${task.code} (${task.title}): `)
              }
            />
          </ErrorBoundary>
        </main>

        {/* Desktop Chief of Staff Dock */}
        {!ui.chiefDockCollapsed && (
          <div className="hidden lg:flex h-full shrink-0">
            <ErrorBoundary>
              <ConnectedChiefDock
                chiefModelLabel={chiefModelLabel}
                chiefRoleLabel={chiefRoleLabel}
                onResetThread={handleResetThread}
                onOpenTaskByRef={ui.openTaskByRef}
                onCollapseDesktop={() => ui.setChiefDockCollapsed(true)}
                inputRef={ui.chiefInputRef}
              />
            </ErrorBoundary>
          </div>
        )}

        {/* Mobile Bottom Sheet / Tablet Slide-Over Chief of Staff Dock */}
        {ui.mobileDockOpen && (
          <div
            className="lg:hidden fixed inset-0 z-40 bg-[#111318]/40 backdrop-blur-[1px] flex items-end sm:items-stretch sm:justify-end"
            onClick={(e) => {
              if (e.target === e.currentTarget) ui.setMobileDockOpen(false);
            }}
          >
            <div className="w-full sm:max-w-md h-[92dvh] sm:h-full bg-white shadow-2xl rounded-t-2xl sm:rounded-none overflow-hidden flex flex-col">
              <div className="sm:hidden pt-2.5 pb-1 flex justify-center bg-white shrink-0">
                <span className="w-10 h-1 rounded-full bg-[#D1D5DB]" aria-hidden="true" />
              </div>
              <div className="flex-1 min-h-0">
                <ErrorBoundary>
                  <ConnectedChiefDock
                    chiefModelLabel={chiefModelLabel}
                    chiefRoleLabel={chiefRoleLabel}
                    onResetThread={handleResetThread}
                    onOpenTaskByRef={ui.openTaskByRef}
                    onCloseMobile={() => ui.setMobileDockOpen(false)}
                    inputRef={ui.chiefInputRef}
                  />
                </ErrorBoundary>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Add Backlog Task Modal */}
      {ui.newTaskOpen && (
        <Suspense fallback={null}>
          <NewTaskModal
            open={ui.newTaskOpen}
            defaultPriority={data.workspaceSettings.defaultPriority}
            projects={data.projects}
            defaultProjectId={ui.projectFilter === 'all' ? null : ui.projectFilter}
            onClose={() => ui.setNewTaskOpen(false)}
            onSubmit={data.addBacklogTask}
          />
        </Suspense>
      )}

      {/* Admin Settings Modal */}
      {ui.settingsOpen && (
        <Suspense fallback={null}>
          <AdminSettingsModal
            open={ui.settingsOpen}
            onClose={() => ui.setSettingsOpen(false)}
            userEmail={data.user.email}
            userId={data.user.uid}
            userEmailVerified={true}
            displayName={data.profile?.displayName || data.user.displayName || 'Workspace Owner'}
            settings={data.workspaceSettings}
            agentOverrides={data.agentOverrides}
            mcpConnectors={data.mcpConnectorDTOs}
            taskCount={data.tasks.length}
            doneCount={doneCount}
            messageCount={data.messages.length}
            onSaveSettings={data.saveSettings}
            onSaveAgentOverride={data.saveOverride}
            onResetAgentOverride={data.resetOverride}
            onSaveMcpConnector={data.saveConnector}
            onToggleMcpConnectorEnabled={data.toggleConnectorEnabled}
            onUpdateMcpConnectorScope={data.updateConnectorScope}
            onDeleteMcpConnector={data.removeConnector}
            onResetConversation={exec.resetChiefThread}
            onClearDoneTasks={data.clearDoneTasks}
            onSeedBoard={data.seedBoard}
            onExportWorkspace={data.exportWorkspace}
          />
        </Suspense>
      )}

      {/* Task & Actor Deliverable Inspector */}
      {ui.selectedTask && (
        <Suspense fallback={null}>
          <ConnectedTaskInspector
            task={ui.selectedTask}
            onOpenTask={ui.setSelectedTaskId}
            hasPrev={ui.selectedIndex > 0}
            hasNext={ui.selectedIndex >= 0 && ui.selectedIndex < ui.orderedNavTasks.length - 1}
            onSelectPrev={() => {
              if (ui.selectedIndex > 0) {
                ui.setSelectedTaskId(ui.orderedNavTasks[ui.selectedIndex - 1].id);
              }
            }}
            onSelectNext={() => {
              if (ui.selectedIndex >= 0 && ui.selectedIndex < ui.orderedNavTasks.length - 1) {
                ui.setSelectedTaskId(ui.orderedNavTasks[ui.selectedIndex + 1].id);
              }
            }}
            onClose={() => ui.setSelectedTaskId(null)}
            onAskElena={ui.askElenaAboutTask}
          />
        </Suspense>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <WorkspaceDataProvider>
          <McpGovernanceProvider>
            <ExecutionProvider>
              <WorkspaceShell />
            </ExecutionProvider>
          </McpGovernanceProvider>
        </WorkspaceDataProvider>
      </ToastProvider>
    </ErrorBoundary>
  );
}
