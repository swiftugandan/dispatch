import { lazy, Suspense, useMemo } from 'react';
import { LogOut, MessageSquare, PanelRightOpen, Plus, Settings } from 'lucide-react';
import { ActorStage } from './components/ActorStage';
import { ChiefDock } from './components/ChiefDock';
import { ErrorBoundary } from './components/ErrorBoundary';
import { KanbanBoard } from './components/KanbanBoard';
import { LandingPage } from './components/LandingPage';
import { TaskListView } from './components/TaskListView';
import { WorkspaceToolbar } from './components/WorkspaceToolbar';
import { ExecutionProvider, useExecution } from './contexts/ExecutionContext';
import { McpGovernanceProvider, useMcpGovernance } from './contexts/McpGovernanceContext';
import { ToastProvider, useToast } from './contexts/ToastContext';
import { WorkspaceDataProvider, useWorkspaceData } from './contexts/WorkspaceDataContext';
import { useWorkspaceUi } from './hooks/useWorkspaceUi';
import { getEffectiveActorRole } from './shared/format';
import { MODEL_CATALOG, type ModelId } from './shared/types';

const AdminSettingsModal = lazy(() =>
  import('./components/AdminSettingsModal').then((m) => ({ default: m.AdminSettingsModal })),
);
const NewTaskModal = lazy(() =>
  import('./components/TaskModals').then((m) => ({ default: m.NewTaskModal })),
);
const TaskInspectorDrawer = lazy(() =>
  import('./components/TaskModals').then((m) => ({ default: m.TaskInspectorDrawer })),
);

function WorkspaceShell() {
  const { pushToast } = useToast();
  const data = useWorkspaceData();
  const governance = useMcpGovernance();
  const exec = useExecution();

  const ui = useWorkspaceUi({
    isAuthenticated: Boolean(data.user),
    tasks: data.tasks,
    tasksRef: data.tasksRef,
    onSetChiefDraft: exec.setChiefDraft,
  });

  const selectedTaskPendingApprovals = useMemo(
    () =>
      ui.selectedTask
        ? governance.pendingMcpApprovals.filter((a) => a.taskId === ui.selectedTask!.id)
        : [],
    [governance.pendingMcpApprovals, ui.selectedTask],
  );

  const selectedTaskPendingStepUps = useMemo(
    () =>
      ui.selectedTask
        ? governance.pendingMcpStepUps.filter((s) => s.taskId === ui.selectedTask!.id)
        : [],
    [governance.pendingMcpStepUps, ui.selectedTask],
  );

  const effectiveChiefModelId: ModelId =
    data.agentOverrides.elena?.model && data.agentOverrides.elena.model !== 'default'
      ? data.agentOverrides.elena.model
      : data.workspaceSettings.chiefModel;
  const chiefModelLabel =
    MODEL_CATALOG.find((m) => m.id === effectiveChiefModelId)?.label ?? effectiveChiefModelId;
  const chiefRoleLabel = getEffectiveActorRole('elena', data.agentOverrides);

  const handleSignInClick = async () => {
    const ok = await data.signInWithGoogle();
    if (ok) ui.setShowLanding(false);
  };

  const handleResetThread = () => {
    void exec.resetChiefThread().catch((err) =>
      pushToast('error', err instanceof Error ? err.message : 'Could not clear thread.'),
    );
  };

  if (!data.authReady) {
    return (
      <div className="min-h-screen bg-[#F6F7F8] flex items-center justify-center">
        <p className="text-sm text-[#6B7280]">Loading Dispatch…</p>
      </div>
    );
  }

  if (!data.user || ui.showLanding) {
    return (
      <LandingPage
        isSignedIn={Boolean(data.user)}
        signingIn={data.signingIn}
        authError={data.authError}
        onSignIn={() => void handleSignInClick()}
      />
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

          <button
            type="button"
            onClick={() => void data.signOutUser()}
            aria-label="Sign out"
            title="Sign out"
            className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center p-2 text-[#6B7280] hover:text-[#111318] hover:bg-[#F3F4F6] rounded-lg transition-colors shrink-0 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Split Workspace: Actor Stage + Toolbar + Board/List | Chief of Staff Command Dock */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
          <ActorStage
            tasks={data.tasks}
            activeWorkerTaskIds={exec.activeWorkerTaskIds}
            liveCaptions={exec.liveCaptions}
            chiefStreaming={exec.chiefBusy}
            filterActor={ui.filterActor}
            agentOverrides={data.agentOverrides}
            disabledActors={data.workspaceSettings.disabledActors}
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
            totalCount={data.tasks.length}
            visibleCount={ui.filteredTasks.length}
            hasActiveFilters={ui.hasActiveFilters}
            onClearFilters={ui.clearFilters}
            searchInputRef={ui.searchInputRef}
          />

          <ErrorBoundary>
            {ui.viewMode === 'board' ? (
              <KanbanBoard
                tasks={ui.filteredTasks}
                totalTaskCount={data.tasks.length}
                activeWorkerTaskIds={exec.activeWorkerTaskIds}
                pendingApprovalTaskIds={governance.pendingApprovalTaskIds}
                liveStreams={exec.liveCaptions}
                hasActiveFilters={ui.hasActiveFilters}
                loading={data.loadingBoard}
                hasSeeded={Boolean(data.profile?.seeded)}
                seeding={data.seeding}
                onSelectTask={(task) => ui.setSelectedTaskId(task.id)}
                onMoveTask={(taskId, col) => void data.moveTask(taskId, col)}
                onOpenNewTask={() => ui.setNewTaskOpen(true)}
                onLoadSampleBoard={() => void data.loadSampleBoard()}
                onClearFilters={ui.clearFilters}
                onAskChiefToTriage={() =>
                  void exec.sendToChief('Triage the backlog and assign the team.')
                }
                onAskChiefToSteer={(task) =>
                  ui.askElenaAboutTask(`Please steer ${task.code} (${task.title}): `)
                }
                onStopWorker={exec.stopWorker}
                onResumeWorker={exec.resumeWorker}
              />
            ) : (
              <TaskListView
                tasks={ui.filteredTasks}
                activeWorkerTaskIds={exec.activeWorkerTaskIds}
                liveCaptions={exec.liveCaptions}
                hasActiveFilters={ui.hasActiveFilters}
                onSelectTask={(task) => ui.setSelectedTaskId(task.id)}
                onOpenNewTask={() => ui.setNewTaskOpen(true)}
                onClearFilters={ui.clearFilters}
              />
            )}
          </ErrorBoundary>
        </main>

        {/* Desktop Chief of Staff Dock */}
        {!ui.chiefDockCollapsed && (
          <div className="hidden lg:flex h-full shrink-0">
            <ErrorBoundary>
              <ChiefDock
                messages={data.messages}
                tasks={data.tasks}
                activeWorkerCount={activeWorkerCount}
                streamingText={exec.chiefStreamText}
                activeTools={exec.chiefActiveTools}
                busy={exec.chiefBusy}
                errorText={exec.chiefError}
                draftPrompt={exec.chiefDraft}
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
                  exec.lastFailedChiefText
                    ? () => void exec.sendToChief(exec.lastFailedChiefText!)
                    : undefined
                }
                onStopStreaming={exec.stopChiefStreaming}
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
                  <ChiefDock
                    messages={data.messages}
                    tasks={data.tasks}
                    activeWorkerCount={activeWorkerCount}
                    streamingText={exec.chiefStreamText}
                    activeTools={exec.chiefActiveTools}
                    busy={exec.chiefBusy}
                    errorText={exec.chiefError}
                    draftPrompt={exec.chiefDraft}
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
                      exec.lastFailedChiefText
                        ? () => void exec.sendToChief(exec.lastFailedChiefText!)
                        : undefined
                    }
                    onStopStreaming={exec.stopChiefStreaming}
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
            userEmailVerified={data.user.emailVerified}
            displayName={data.profile?.displayName || data.user.displayName || 'Workspace Owner'}
            settings={data.workspaceSettings}
            agentOverrides={data.agentOverrides}
            mcpConnectors={data.mcpConnectorDTOs}
            taskCount={data.tasks.length}
            doneCount={doneCount}
            messageCount={data.messages.length}
            getIdToken={data.getIdToken}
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
          <TaskInspectorDrawer
            task={ui.selectedTask}
            userId={data.user.uid}
            getIdToken={data.getIdToken}
            isRunning={Boolean(exec.activeWorkerTaskIds[ui.selectedTask.id])}
            liveStreamText={exec.liveTranscripts[ui.selectedTask.id] ?? ''}
            activeWorkerId={exec.activeWorkerTaskIds[ui.selectedTask.id]}
            logRefreshKey={data.taskLogRefreshMap[ui.selectedTask.id] ?? 0}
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
