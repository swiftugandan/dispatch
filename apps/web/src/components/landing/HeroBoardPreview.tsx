import { useState } from 'react';
import { Check, RotateCcw } from 'lucide-react';
import { ACTOR_PORTRAITS } from '../../lib/actors';
import { ACTOR_ROSTER, COLUMN_LABELS, COLUMN_ORDER } from '@dispatch/contracts';
import { PREVIEW_SCENARIOS, type PreviewScenario } from './landingData';

export function HeroBoardPreview() {
  const [activeScenarioId, setActiveScenarioId] = useState<string>(PREVIEW_SCENARIOS[0].id);
  const [selectedCardId, setSelectedCardId] = useState<string>(PREVIEW_SCENARIOS[0].defaultCardId);
  const [mcpDecision, setMcpDecision] = useState<'pending' | 'approved' | 'declined'>('pending');

  const elena = ACTOR_ROSTER.elena;
  const activeScenario =
    PREVIEW_SCENARIOS.find((scenario) => scenario.id === activeScenarioId) ?? PREVIEW_SCENARIOS[0];
  const selectedCard =
    activeScenario.cards.find((card) => card.id === selectedCardId) ?? activeScenario.cards[0];
  const selectedOwner = ACTOR_ROSTER[selectedCard.assignee];

  const handleSelectScenario = (scenario: PreviewScenario) => {
    setActiveScenarioId(scenario.id);
    setSelectedCardId(scenario.defaultCardId);
    setMcpDecision('pending');
  };

  return (
    <div className="border border-[#D5D9E0] bg-[#F6F7F8] rounded-sm overflow-hidden shadow-[0_12px_36px_-18px_rgba(17,19,24,0.14)]">
      {/* Preview Command Strip */}
      <div className="bg-white border-b border-[#E2E5E9] px-4 sm:px-5 py-3 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div
          role="tablist"
          aria-label="Dispatch workflow scenarios"
          className="flex flex-wrap items-center gap-1"
        >
          {PREVIEW_SCENARIOS.map((scenario) => {
            const isActive = scenario.id === activeScenario.id;
            return (
              <button
                key={scenario.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => handleSelectScenario(scenario)}
                className={`px-3 py-1.5 text-[13px] font-medium rounded-sm transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] ${
                  isActive
                    ? 'bg-[#111318] text-white'
                    : 'text-[#4B5563] hover:text-[#111318] hover:bg-[#F3F4F6]'
                }`}
              >
                {scenario.label}
              </button>
            );
          })}
        </div>

        <p className="text-[12.5px] text-[#4B5563] tabular-nums whitespace-nowrap">
          {activeScenario.summary}
        </p>
      </div>

      {/* Main Split: 5-Lane Mini Board + Live Card & Chief Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12">
        {/* 5-Lane Kanban Board */}
        <div className="lg:col-span-8 p-3 sm:p-4 overflow-x-auto kanban-scroll">
          <div className="grid grid-cols-5 gap-2.5 min-w-[660px]">
            {COLUMN_ORDER.map((columnId) => {
              const laneCards = activeScenario.cards.filter((c) => c.column === columnId);
              return (
                <div key={columnId} className="flex flex-col min-w-0">
                  <div className="flex items-baseline justify-between px-1 pb-2 mb-2 border-b border-[#E2E5E9]">
                    <span className="text-[12px] font-semibold text-[#111318] truncate">
                      {COLUMN_LABELS[columnId]}
                    </span>
                    <span className="font-mono text-[11px] text-[#6B7280] tabular-nums">
                      {laneCards.length}
                    </span>
                  </div>

                  <div className="flex flex-col gap-2">
                    {laneCards.map((card) => {
                      const isSelected = card.id === selectedCard.id;
                      const owner = ACTOR_ROSTER[card.assignee];
                      const isMcpCard = Boolean(card.mcpApproval);
                      const resolvedLabel =
                        isMcpCard && mcpDecision === 'approved'
                          ? 'Approved & executed'
                          : isMcpCard && mcpDecision === 'declined'
                            ? 'Write declined'
                            : card.statusLine;

                      return (
                        <button
                          key={card.id}
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => setSelectedCardId(card.id)}
                          className={`w-full text-left p-2.5 rounded-sm border transition-[border-color,background-color,box-shadow] duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] ${
                            isSelected
                              ? 'bg-white border-[#1D4ED8] shadow-[0_2px_8px_rgba(29,78,216,0.10)]'
                              : 'bg-white/95 border-[#E2E5E9] hover:border-[#BFC6D1]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="font-mono text-[10.5px] font-medium text-[#6B7280] tabular-nums">
                              {card.code}
                            </span>
                            <span
                              className={`text-[10.5px] font-medium ${
                                card.priority === 'High' ? 'text-[#1D4ED8]' : 'text-[#6B7280]'
                              }`}
                            >
                              {card.priority}
                            </span>
                          </div>

                          <p className="mt-1.5 text-[12.5px] font-medium leading-[1.35] text-[#111318] line-clamp-2">
                            {card.title}
                          </p>

                          <div className="mt-2.5 pt-2 border-t border-[#F1F5F9] flex items-center gap-1.5 min-w-0">
                            <img
                              src={ACTOR_PORTRAITS[card.assignee]}
                              alt=""
                              referrerPolicy="no-referrer"
                              className="w-4 h-4 rounded-xs object-cover object-top shrink-0"
                            />
                            <span className="text-[11px] font-medium text-[#374151] shrink-0">
                              {owner.name}
                            </span>
                          </div>

                          <p className="mt-1 text-[11px] text-[#6B7280] truncate">{resolvedLabel}</p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Rail: Elena Command Brief + Selected Card Detail */}
        <aside className="lg:col-span-4 bg-white border-t lg:border-t-0 lg:border-l border-[#E2E5E9] p-4 sm:p-5 flex flex-col justify-between gap-5">
          <div>
            {/* Chief of Staff directive */}
            <div className="pb-4 border-b border-[#E2E5E9]">
              <div className="flex items-center gap-2.5">
                <img
                  src={ACTOR_PORTRAITS.elena}
                  alt={elena.name}
                  referrerPolicy="no-referrer"
                  className="w-7 h-7 rounded-xs object-cover object-top shrink-0 border border-[#E2E5E9]"
                />
                <div className="min-w-0">
                  <p className="text-[13px] font-semibold text-[#111318] leading-tight">
                    {elena.name} · {elena.role}
                  </p>
                  <p className="text-[11.5px] text-[#6B7280] leading-tight mt-0.5">
                    Active board brief
                  </p>
                </div>
              </div>
              <p className="mt-2.5 text-[13px] leading-[1.55] text-[#374151]">
                {activeScenario.elenaDirective}
              </p>
            </div>

            {/* Selected Card Inspection */}
            <div className="pt-4">
              <div className="flex items-center justify-between gap-2 text-[12px] text-[#4B5563]">
                <span className="font-mono font-medium text-[#1D4ED8] tabular-nums">
                  {selectedCard.code}
                </span>
                <span>
                  {COLUMN_LABELS[selectedCard.column]} · {selectedOwner.name}
                </span>
              </div>

              <h2 className="mt-1.5 font-display text-[16px] font-semibold tracking-[-0.02em] text-[#111318] leading-snug">
                {selectedCard.title}
              </h2>

              <p className="mt-2 text-[13px] leading-[1.55] text-[#4B5563]">
                {selectedCard.elenaNote}
              </p>

              {/* Artifact / Execution Output Block */}
              <div className="mt-4 bg-[#F6F7F8] border border-[#E2E5E9] rounded-sm p-3">
                <p className="text-[11.5px] font-medium text-[#4B5563] mb-2">
                  {selectedCard.deliverableLabel}
                </p>
                <div className="space-y-1.5 font-mono text-[11.5px] leading-[1.5] text-[#1F2937]">
                  {selectedCard.deliverableLines.map((line) => (
                    <p key={line} className="break-words">
                      {line}
                    </p>
                  ))}
                </div>

                {/* Interactive MCP Write Guardrail Demo */}
                {selectedCard.mcpApproval && (
                  <div className="mt-3 pt-3 border-t border-[#DDE1E6]">
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[#4B5563]">
                      <span>{selectedCard.mcpApproval.tool}</span>
                      <span className="tabular-nums">{selectedCard.mcpApproval.digest}</span>
                    </div>
                    <p className="mt-1.5 font-mono text-[11px] text-[#111318] bg-white border border-[#E2E5E9] px-2.5 py-1.5 rounded-xs break-all">
                      {selectedCard.mcpApproval.payloadPreview}
                    </p>

                    {mcpDecision === 'pending' ? (
                      <div className="mt-2.5 flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setMcpDecision('approved')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-xs transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                        >
                          <Check className="w-3.5 h-3.5" aria-hidden="true" />
                          Approve write
                        </button>
                        <button
                          type="button"
                          onClick={() => setMcpDecision('declined')}
                          className="px-3 py-1.5 text-[12px] font-medium text-[#374151] bg-white border border-[#D1D5DB] hover:bg-[#F3F4F6] rounded-xs transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                        >
                          Decline
                        </button>
                      </div>
                    ) : (
                      <div className="mt-2.5 flex items-center justify-between gap-2">
                        <span className="text-[12px] font-medium text-[#111318]">
                          {mcpDecision === 'approved'
                            ? 'Approved — Linear issue PLAT-419 created.'
                            : 'Declined — Devon halted without writing.'}
                        </span>
                        <button
                          type="button"
                          onClick={() => setMcpDecision('pending')}
                          className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                        >
                          <RotateCcw className="w-3 h-3" aria-hidden="true" />
                          Reset
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-[#E2E5E9] flex items-center justify-between text-[12px] text-[#6B7280]">
            <span>Select any card on the board to inspect</span>
            <span className="font-mono tabular-nums text-[#111318]">
              {activeScenario.cards.length} tasks
            </span>
          </div>
        </aside>
      </div>
    </div>
  );
}
