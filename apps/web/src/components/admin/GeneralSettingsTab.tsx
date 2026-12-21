import { Select, type SelectOption } from '../Select';
import {
  VALIDATION_LIMITS,
  type PriorityLevel,
  type WorkspaceSettingsDTO,
} from '@dispatch/contracts';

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
          checked ? 'bg-[#1D4ED8] border-[#1D4ED8]' : 'bg-[#E5E7EB] border-[#D1D5DB]'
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

interface GeneralSettingsTabProps {
  draftName: string;
  draft: WorkspaceSettingsDTO;
  onChangeName: (name: string) => void;
  onChangeDraft: (updater: (prev: WorkspaceSettingsDTO) => WorkspaceSettingsDTO) => void;
}

export function GeneralSettingsTab({
  draftName,
  draft,
  onChangeName,
  onChangeDraft,
}: GeneralSettingsTabProps) {
  return (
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
          onChange={(e) => onChangeName(e.target.value)}
          className="w-full max-w-md min-h-[44px] sm:min-h-0 px-3.5 py-2 text-[16px] sm:text-[14px] text-[#111318] bg-white border border-[#D1D5DB] rounded-sm focus:outline-none focus:border-[#1D4ED8]"
        />
      </div>

      <SettingToggle
        label="Automatic worker handoff reports"
        description="When a specialist finishes a deliverable or hits a blocker, report automatically to Elena so she reviews it and briefs you."
        checked={draft.autoReportEnabled}
        onChange={(next) => onChangeDraft((p) => ({ ...p, autoReportEnabled: next }))}
      />

      <SettingToggle
        label="Auto-dispatch assigned tasks"
        description="Allow Elena to start specialists immediately upon assignment. When off, tasks are staged in Assigned until you trigger them."
        checked={draft.autoDispatchEnabled}
        onChange={(next) => onChangeDraft((p) => ({ ...p, autoDispatchEnabled: next }))}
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
            onChange={(nextVal) => onChangeDraft((p) => ({ ...p, maxAutoRevisions: nextVal }))}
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
            onChange={(nextVal) => onChangeDraft((p) => ({ ...p, defaultPriority: nextVal }))}
            className="w-full sm:max-w-[240px]"
          />
        </div>
      </div>
    </div>
  );
}
