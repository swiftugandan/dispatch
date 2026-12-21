import { LayoutGrid, List, Search, X } from 'lucide-react';
import type { PriorityLevel } from '../shared/types';

export type WorkspaceViewMode = 'board' | 'list';

interface WorkspaceToolbarProps {
  viewMode: WorkspaceViewMode;
  onViewModeChange: (mode: WorkspaceViewMode) => void;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  priorityFilter: PriorityLevel | 'all';
  onPriorityFilterChange: (value: PriorityLevel | 'all') => void;
  totalCount: number;
  visibleCount: number;
  hasActiveFilters: boolean;
  onClearFilters: () => void;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
}

const PRIORITY_OPTIONS: Array<{ value: PriorityLevel | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
];

export function WorkspaceToolbar({
  viewMode,
  onViewModeChange,
  searchQuery,
  onSearchChange,
  priorityFilter,
  onPriorityFilterChange,
  totalCount,
  visibleCount,
  hasActiveFilters,
  onClearFilters,
  searchInputRef,
}: WorkspaceToolbarProps) {
  return (
    <div className="px-5 py-2.5 bg-[#F6F7F8] border-b border-[#E5E7EB] flex items-center justify-between gap-3 flex-wrap shrink-0">
      <div className="flex items-center gap-2.5 min-w-0 flex-1 max-w-xl">
        {/* Search input */}
        <div className="relative flex-1 max-w-xs">
          <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search cards or codes…"
            aria-label="Search tasks"
            className="w-full h-8 pl-8 pr-7 text-[12.5px] bg-white border border-[#E2E5E9] rounded-lg text-[#111318] placeholder-[#94A3B8] focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15 transition-shadow"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#334155] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Priority segmented control */}
        <div
          role="group"
          aria-label="Filter by priority"
          className="hidden sm:flex items-center p-0.5 bg-[#EAEDF1] rounded-lg shrink-0"
        >
          {PRIORITY_OPTIONS.map((opt) => {
            const active = priorityFilter === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                onClick={() => onPriorityFilterChange(opt.value)}
                className={`px-2.5 h-7 text-[12px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-white text-[#111318] shadow-xs'
                    : 'text-[#475569] hover:text-[#111318]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {hasActiveFilters && (
          <button
            type="button"
            onClick={onClearFilters}
            className="text-[12px] font-medium text-[#1D4ED8] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
          >
            Reset filters
          </button>
        )}
      </div>

      <div className="flex items-center gap-3 shrink-0">
        {totalCount > 0 && (
          <span className="text-[12px] text-[#64748B] tabular-nums whitespace-nowrap hidden md:inline">
            {hasActiveFilters ? `${visibleCount} of ${totalCount}` : `${totalCount} ${totalCount === 1 ? 'task' : 'tasks'}`}
          </span>
        )}

        {/* Board / List segmented switcher */}
        <div
          role="group"
          aria-label="Workspace view"
          className="flex items-center p-0.5 bg-[#EAEDF1] rounded-lg shrink-0"
        >
          <button
            type="button"
            aria-pressed={viewMode === 'board'}
            onClick={() => onViewModeChange('board')}
            className={`inline-flex items-center gap-1.5 px-2.5 h-7 text-[12px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              viewMode === 'board'
                ? 'bg-white text-[#111318] shadow-xs'
                : 'text-[#475569] hover:text-[#111318]'
            }`}
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            Board
          </button>
          <button
            type="button"
            aria-pressed={viewMode === 'list'}
            onClick={() => onViewModeChange('list')}
            className={`inline-flex items-center gap-1.5 px-2.5 h-7 text-[12px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              viewMode === 'list'
                ? 'bg-white text-[#111318] shadow-xs'
                : 'text-[#475569] hover:text-[#111318]'
            }`}
          >
            <List className="w-3.5 h-3.5" />
            List
          </button>
        </div>
      </div>
    </div>
  );
}
