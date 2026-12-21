import { Download, ShieldCheck, Trash2 } from 'lucide-react';
import type { AdminStatusResponse } from '@dispatch/contracts';

interface DataAccessTabProps {
  userEmail: string | null;
  userId: string;
  userEmailVerified: boolean;
  runtimeStatus: AdminStatusResponse | null;
  taskCount: number;
  doneCount: number;
  messageCount: number;
  confirmClearDone: boolean;
  actionBusy: string | null;
  onExportWorkspace: () => void;
  onSetActionFeedback: (msg: string | null) => void;
  onSeedBoard: () => Promise<void>;
  onSetConfirmClearDone: (open: boolean) => void;
  onConfirmClearDone: () => Promise<void>;
}

export function DataAccessTab({
  userEmail,
  userId,
  userEmailVerified,
  runtimeStatus,
  taskCount,
  doneCount,
  messageCount,
  confirmClearDone,
  actionBusy,
  onExportWorkspace,
  onSetActionFeedback,
  onSeedBoard,
  onSetConfirmClearDone,
  onConfirmClearDone,
}: DataAccessTabProps) {
  return (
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
            <div className="text-[13.5px] font-medium text-[#111318]">Export workspace JSON</div>
            <p className="text-[12.5px] text-[#6B7280] mt-0.5 tabular-nums">
              Download all {taskCount} cards, {messageCount} messages, and current settings locally.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              try {
                onExportWorkspace();
                onSetActionFeedback('Workspace export downloaded.');
              } catch {
                onSetActionFeedback('Could not export workspace.');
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
              <div className="text-[13.5px] font-medium text-[#111318]">Load starter tasks</div>
              <p className="text-[12.5px] text-[#6B7280] mt-0.5">
                Populate Backlog with four sample cards if you haven’t seeded yet.
              </p>
            </div>
            <button
              type="button"
              disabled={actionBusy === 'seed'}
              onClick={() => void onSeedBoard()}
              className="px-3.5 py-2 text-[13px] font-medium text-[#111318] border border-[#D1D5DB] hover:border-[#111318] rounded-sm transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              {actionBusy === 'seed' ? 'Loading…' : 'Seed starter board'}
            </button>
          </div>
        )}

        <div className="py-5 border-b border-[#E2E5E9] flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="text-[13.5px] font-medium text-[#111318]">Delete completed cards</div>
            <p className="text-[12.5px] text-[#6B7280] mt-0.5 tabular-nums">
              Permanently remove {doneCount} card{doneCount === 1 ? '' : 's'} in Done and clear
              their temporary sandbox folders.
            </p>
          </div>

          {!confirmClearDone ? (
            <button
              type="button"
              disabled={doneCount === 0}
              onClick={() => onSetConfirmClearDone(true)}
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
                onClick={() => void onConfirmClearDone()}
                className="px-3.5 py-2 text-[13px] font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-sm transition-colors cursor-pointer disabled:opacity-50"
              >
                {actionBusy === 'done' ? 'Removing…' : 'Confirm delete'}
              </button>
              <button
                type="button"
                onClick={() => onSetConfirmClearDone(false)}
                className="px-3 py-2 text-[13px] text-[#4B5563] hover:text-[#111318] cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      <p className="mt-5 text-[12.5px] text-[#6B7280] leading-relaxed">
        All records are strictly scoped to your authenticated workspace owner ID in PostgreSQL,
        secrets remain server-side only, and project files are read from the code host only after
        your signed session is verified.
      </p>
    </div>
  );
}
