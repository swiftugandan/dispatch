import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WorkspaceViewMode } from '../components/WorkspaceToolbar';
import type { StoredTask } from '../lib/store';
import { COLUMN_ORDER, type ActorId, type PriorityLevel } from '@dispatch/contracts';

export const WORKSPACE_PATH = '/workspace';

const normalizedPath = () => window.location.pathname.replace(/\/+$/, '') || '/';
const isWorkspacePath = () => normalizedPath() === WORKSPACE_PATH;

export function useWorkspaceUi(options: {
  isAuthenticated: boolean;
  tasks: StoredTask[];
  /** The owner's default project, which holds every card without a project of its own. */
  defaultProjectId: string | null;
  tasksRef: { current: StoredTask[] };
  onSetChiefDraft: (prompt: string) => void;
}) {
  const { isAuthenticated, tasks, defaultProjectId, tasksRef, onSetChiefDraft } = options;

  // The URL is the source of truth: "/" is the landing page and "/workspace" is the board,
  // so a browser refresh stays on the page the user was viewing.
  const [showLanding, setShowLandingState] = useState(() => !isWorkspacePath());
  const setShowLanding = useCallback((next: boolean, opts?: { replace?: boolean }) => {
    setShowLandingState(next);
    const target = next ? '/' : WORKSPACE_PATH;
    if (normalizedPath() === target) return;
    // `replace` is for redirects, so Back does not return to a page that would redirect again.
    if (opts?.replace) window.history.replaceState(null, '', target);
    else window.history.pushState(null, '', target);
  }, []);
  useEffect(() => {
    const onPopState = () => setShowLandingState(!isWorkspacePath());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [filterActor, setFilterActor] = useState<ActorId | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<PriorityLevel | 'all'>('all');
  const [projectFilter, setProjectFilter] = useState<string | 'all'>('all');
  const [viewMode, setViewMode] = useState<WorkspaceViewMode>('board');
  const [chiefDockCollapsed, setChiefDockCollapsed] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [mobileDockOpen, setMobileDockOpen] = useState(false);

  const chiefInputRef = useRef<HTMLTextAreaElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const focusChiefDock = useCallback(() => {
    setChiefDockCollapsed(false);
    setMobileDockOpen(true);
    window.setTimeout(() => chiefInputRef.current?.focus(), 60);
  }, []);

  const askElenaAboutTask = useCallback(
    (prompt: string) => {
      onSetChiefDraft(prompt);
      focusChiefDock();
    },
    [onSetChiefDraft, focusChiefDock],
  );

  const openTaskByRef = useCallback(
    (refText: string) => {
      const normalized = refText.trim().toLowerCase();
      const match = tasksRef.current.find(
        (t) => t.id.toLowerCase() === normalized || t.code.toLowerCase() === normalized,
      );
      if (match) {
        setSelectedTaskId(match.id);
      }
    },
    [tasksRef],
  );

  const clearFilters = useCallback(() => {
    setFilterActor('all');
    setSearchQuery('');
    setPriorityFilter('all');
    setProjectFilter('all');
  }, []);

  const filteredTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tasks.filter((t) => {
      if (filterActor !== 'all' && filterActor !== 'elena' && t.assigneeId !== filterActor) {
        return false;
      }
      if (priorityFilter !== 'all' && t.priority !== priorityFilter) {
        return false;
      }
      if (projectFilter !== 'all' && (t.projectId ?? defaultProjectId) !== projectFilter) {
        return false;
      }
      if (q) {
        const hay = `${t.code} ${t.title} ${t.description}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tasks, filterActor, priorityFilter, projectFilter, defaultProjectId, searchQuery]);

  const orderedNavTasks = useMemo(() => {
    return [...filteredTasks].sort((a, b) => {
      const colDiff = COLUMN_ORDER.indexOf(a.column) - COLUMN_ORDER.indexOf(b.column);
      return colDiff !== 0 ? colDiff : a.order - b.order;
    });
  }, [filteredTasks]);

  const hasActiveFilters =
    filterActor !== 'all' ||
    priorityFilter !== 'all' ||
    projectFilter !== 'all' ||
    searchQuery.trim().length > 0;

  const selectedTask = selectedTaskId ? tasks.find((t) => t.id === selectedTaskId) ?? null : null;
  const selectedIndex = selectedTask
    ? orderedNavTasks.findIndex((t) => t.id === selectedTask.id)
    : -1;

  // Global keyboard shortcuts: Cmd/Ctrl+K search, Cmd/Ctrl+/ toggle Elena dock, N new task, Esc mobile dock
  useEffect(() => {
    if (!isAuthenticated) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inField =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable;

      if (e.key === 'Escape' && mobileDockOpen) {
        setMobileDockOpen(false);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === '/') {
        e.preventDefault();
        setChiefDockCollapsed((prev) => !prev);
        return;
      }
      if (!inField && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'n') {
        if (!newTaskOpen && !selectedTaskId) {
          e.preventDefault();
          setNewTaskOpen(true);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isAuthenticated, newTaskOpen, selectedTaskId, mobileDockOpen]);

  return {
    showLanding,
    setShowLanding,
    settingsOpen,
    setSettingsOpen,
    filterActor,
    setFilterActor,
    searchQuery,
    setSearchQuery,
    priorityFilter,
    setPriorityFilter,
    projectFilter,
    setProjectFilter,
    viewMode,
    setViewMode,
    chiefDockCollapsed,
    setChiefDockCollapsed,
    selectedTaskId,
    setSelectedTaskId,
    newTaskOpen,
    setNewTaskOpen,
    mobileDockOpen,
    setMobileDockOpen,
    chiefInputRef,
    searchInputRef,
    focusChiefDock,
    askElenaAboutTask,
    openTaskByRef,
    clearFilters,
    filteredTasks,
    orderedNavTasks,
    hasActiveFilters,
    selectedTask,
    selectedIndex,
  };
}
