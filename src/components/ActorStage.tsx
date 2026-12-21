import { ActorAvatar } from './ActorAvatar';
import { ACTOR_ROSTER, WORKER_IDS, type ActorId, type WorkerActorId } from '../shared/types';
import type { StoredTask } from '../lib/store';

interface ActorStageProps {
  tasks: StoredTask[];
  activeWorkerTaskIds: Record<string, WorkerActorId>;
  liveCaptions: Record<string, string>;
  chiefStreaming: boolean;
  filterActor: ActorId | 'all';
  onFilterActor: (actorId: ActorId | 'all') => void;
  onFocusChief: () => void;
}

export function ActorStage({
  tasks,
  activeWorkerTaskIds,
  liveCaptions,
  chiefStreaming,
  filterActor,
  onFilterActor,
  onFocusChief,
}: ActorStageProps) {
  const statsByActor: Record<
    WorkerActorId,
    { running: number; assigned: number; activeCode?: string; activeTaskId?: string; done: number }
  > = {
    sora: { running: 0, assigned: 0, done: 0 },
    marcus: { running: 0, assigned: 0, done: 0 },
    devon: { running: 0, assigned: 0, done: 0 },
    nadia: { running: 0, assigned: 0, done: 0 },
  };

  for (const task of tasks) {
    if (task.assigneeId === 'none') continue;
    const entry = statsByActor[task.assigneeId];
    if (task.column === 'done') {
      entry.done += 1;
      continue;
    }
    entry.assigned += 1;
    if (activeWorkerTaskIds[task.id] === task.assigneeId) {
      entry.running += 1;
      entry.activeCode = task.code;
      entry.activeTaskId = task.id;
    }
  }

  const backlogCount = tasks.filter((t) => t.column === 'backlog').length;
  const reviewCount = tasks.filter((t) => t.column === 'in_review').length;
  const runningTotal = Object.keys(activeWorkerTaskIds).length;

  return (
    <section
      aria-label="Agent studio roster"
      className="px-5 py-3 bg-white border-b border-[#E2E5E9] flex items-center gap-3 overflow-x-auto kanban-scroll shrink-0"
    >
      {/* Chief of Staff Anchor */}
      <button
        type="button"
        onClick={onFocusChief}
        title="Focus Elena — Chief of Staff (direct channel)"
        className="flex items-center gap-3 pr-4 border-r border-[#E2E5E9] text-left shrink-0 group cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] rounded-lg py-1 pl-1"
      >
        <ActorAvatar actorId="elena" size="md" active={chiefStreaming} />
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 leading-tight">
            <span className="text-[13.5px] font-semibold text-[#111318] group-hover:text-[#1D4ED8] transition-colors whitespace-nowrap">
              Elena
            </span>
            <span className="text-[11.5px] text-[#64748B] whitespace-nowrap">· Chief of Staff</span>
          </div>
          <p
            className={`text-[11.5px] whitespace-nowrap tabular-nums leading-tight mt-0.5 ${
              chiefStreaming ? 'text-[#1D4ED8] font-medium' : 'text-[#64748B]'
            }`}
          >
            {chiefStreaming
              ? 'Coordinating team…'
              : runningTotal > 0
                ? `${runningTotal} running · ${reviewCount} review`
                : `${backlogCount} backlog · ${reviewCount} review`}
          </p>
        </div>
      </button>

      {/* Specialist Agent Roster */}
      <div className="flex items-center gap-2 shrink-0">
        {WORKER_IDS.map((actorId) => {
          const meta = ACTOR_ROSTER[actorId];
          const stat = statsByActor[actorId];
          const isRunning = stat.running > 0;
          const isSelected = filterActor === actorId;
          const liveTicker =
            isRunning && stat.activeTaskId ? liveCaptions[stat.activeTaskId] ?? '' : '';

          const subtitle = isRunning
            ? liveTicker
              ? `${stat.activeCode ?? 'Task'} · ${liveTicker.slice(0, 26)}`
              : `Running ${stat.activeCode ?? 'task'}`
            : stat.assigned > 0
              ? `${stat.assigned} open${stat.done > 0 ? ` · ${stat.done} done` : ''}`
              : stat.done > 0
                ? `Idle · ${stat.done} done`
                : 'Available';

          return (
            <button
              key={actorId}
              type="button"
              onClick={() => onFilterActor(isSelected ? 'all' : actorId)}
              aria-pressed={isSelected}
              title={`${meta.name} (${meta.role}) — ${meta.specialty}`}
              className={`flex items-center gap-2.5 px-3 py-1.5 rounded-lg border text-left transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] max-w-[230px] ${
                isSelected
                  ? 'bg-[#F0F4FF] border-[#93C5FD]'
                  : isRunning
                    ? 'bg-[#FAFCFF] border-[#DBEAFE] hover:border-[#93C5FD]'
                    : 'bg-[#F9FAFB] border-transparent hover:border-[#E2E5E9] hover:bg-white'
              }`}
            >
              <ActorAvatar actorId={actorId} size="sm" active={isRunning} />
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-[#111318] whitespace-nowrap leading-tight flex items-center gap-1">
                  <span>{meta.name}</span>
                  <span className="font-normal text-[11.5px] text-[#64748B]">· {meta.role}</span>
                </div>
                <div
                  className={`text-[11px] whitespace-nowrap truncate tabular-nums leading-tight mt-0.5 ${
                    isRunning ? 'font-mono font-medium' : 'text-[#64748B]'
                  }`}
                  style={isRunning ? { color: meta.accentHex } : undefined}
                >
                  {subtitle}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {filterActor !== 'all' && (
        <button
          type="button"
          onClick={() => onFilterActor('all')}
          className="ml-auto px-2.5 py-1 text-[12px] font-medium text-[#1D4ED8] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
        >
          Show all
        </button>
      )}
    </section>
  );
}
