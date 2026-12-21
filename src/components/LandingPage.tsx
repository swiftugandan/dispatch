import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowRight, ArrowUpRight, Menu, ShieldCheck, Terminal, GitBranch, Search, X } from 'lucide-react';
import heroStudioImage from '../assets/images/hero_dispatch_studio_1797842706909.jpg';
import craftDetailImage from '../assets/images/dispatch_craft_detail_1797842707777.jpg';
import { ACTOR_PORTRAITS } from '../lib/actors';
import {
  ACTOR_ROSTER,
  COLUMN_LABELS,
  COLUMN_ORDER,
  WORKER_IDS,
  type ActorId,
  type ColumnId,
} from '../shared/types';

const EASE_LONDON: [number, number, number, number] = [0.22, 1, 0.36, 1];

interface LandingPageProps {
  isSignedIn?: boolean;
  signingIn: boolean;
  authError: string | null;
  onSignIn: () => void;
}

const MODEL_STEPS = [
  {
    index: '01',
    title: 'Brief Elena, never the queue',
    body: 'Drop cards into Backlog or speak directly with Elena. She clarifies intent, sets priority, defines acceptance criteria, and selects the right specialist.',
  },
  {
    index: '02',
    title: 'Specialists execute in parallel',
    body: 'Sora researches live sources, Marcus maps system architecture, Devon produces drafts and runs code in an isolated workspace, and Nadia audits quality.',
  },
  {
    index: '03',
    title: 'Automatic handoffs back to command',
    body: 'When a task finishes or hits a blocker, the worker reports straight back to Elena. She reviews the deliverable, triggers targeted revisions when needed, and closes the loop.',
  },
];

const LANE_OWNERSHIP: Record<ColumnId, { owner: string; note: string }> = {
  backlog: {
    owner: 'You & Elena',
    note: 'Incoming ideas, raw briefs, and unscheduled tasks awaiting triage.',
  },
  assigned: {
    owner: 'Elena',
    note: 'Scoped with priorities, clear notes, and a named specialist owner.',
  },
  in_progress: {
    owner: 'Specialists',
    note: 'Active research, drafting, and sandboxed code execution with live steering.',
  },
  in_review: {
    owner: 'Elena & Nadia',
    note: 'Submitted deliverables awaiting automated handoff review and sign-off.',
  },
  done: {
    owner: 'Approved',
    note: 'Completed work with full activity logs, checkpoints, and downloadable files.',
  },
};

const WORKER_FOCUS: Record<Exclude<ActorId, 'elena'>, string> = {
  sora: 'Web search, source reading, competitive synthesis, and structured research briefs.',
  marcus: 'System outlines, data schemas, architectural trade-offs, and technical specifications.',
  devon: 'Concrete implementation, copy, scripts, and verified sandbox execution in Python, Node, Bun, or GCC.',
  nadia: 'Critical review for gaps, clarity, risk, edge cases, and acceptance criteria.',
};

function EditorialImage({
  src,
  alt,
  className = '',
  imgClassName = '',
  fallbackLabel,
  priority = false,
}: {
  src: string;
  alt: string;
  className?: string;
  imgClassName?: string;
  fallbackLabel: string;
  priority?: boolean;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  return (
    <div className={`relative overflow-hidden bg-[#EAECEF] ${className}`}>
      {!failed ? (
        <img
          src={src}
          alt={alt}
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          fetchPriority={priority ? 'high' : 'auto'}
          onError={() => setFailed(true)}
          className={`absolute inset-0 w-full h-full object-cover ${imgClassName}`}
        />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center bg-[#E5E7EB] text-[#4B5563] text-sm font-medium tracking-tight p-6 text-center">
          {fallbackLabel}
        </div>
      )}
    </div>
  );
}

export function LandingPage({ isSignedIn = false, signingIn, authError, onSignIn }: LandingPageProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const elena = ACTOR_ROSTER.elena;
  const primaryActionLabel = isSignedIn
    ? 'Open your workspace'
    : signingIn
    ? 'Opening Google Sign-In…'
    : 'Open your workspace';
  const navActionLabel = isSignedIn
    ? 'Workspace'
    : signingIn
    ? 'Signing in…'
    : 'Sign in';

  return (
    <div id="top" className="min-h-screen w-full overflow-x-clip bg-[#F6F7F8] text-[#111318] flex flex-col">
        {/* Top Bar Contract: strictly 3 balanced zones, single line, zero clutter */}
        <header className="sticky top-0 z-40 h-14 sm:h-16 bg-white/92 backdrop-blur-md border-b border-[#E2E5E9]">
          <div className="max-w-[1380px] mx-auto h-full px-4 sm:px-6 md:px-10 lg:px-12 flex items-center justify-between gap-4 md:gap-8">
            <a
              href="#top"
              className="font-display text-[17px] sm:text-[18px] font-bold tracking-[-0.035em] text-[#111318] whitespace-nowrap shrink-0"
            >
              Dispatch
            </a>

            <nav
              aria-label="Primary navigation"
              className="hidden md:flex items-center gap-8 text-[13.5px] font-medium text-[#4B5563]"
            >
              <a
                href="#model"
                className="hover:text-[#111318] transition-colors whitespace-nowrap shrink-0 py-1 border-b border-transparent hover:border-[#111318]"
              >
                Model
              </a>
              <a
                href="#team"
                className="hover:text-[#111318] transition-colors whitespace-nowrap shrink-0 py-1 border-b border-transparent hover:border-[#111318]"
              >
                Team
              </a>
              <a
                href="#capabilities"
                className="hover:text-[#111318] transition-colors whitespace-nowrap shrink-0 py-1 border-b border-transparent hover:border-[#111318]"
              >
                Capabilities
              </a>
              <a
                href="#safeguards"
                className="hover:text-[#111318] transition-colors whitespace-nowrap shrink-0 py-1 border-b border-transparent hover:border-[#111318]"
              >
                Safeguards
              </a>
            </nav>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={!isSignedIn && signingIn}
                onClick={onSignIn}
                className="min-h-[40px] sm:min-h-0 px-3.5 sm:px-4 py-2 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-sm transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer"
              >
                {navActionLabel}
              </button>

              <button
                type="button"
                onClick={() => setMobileMenuOpen((prev) => !prev)}
                aria-expanded={mobileMenuOpen}
                aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
                className="md:hidden w-10 h-10 -mr-1.5 flex items-center justify-center text-[#111318] hover:bg-[#F3F4F6] rounded-sm transition-colors cursor-pointer"
              >
                {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
              </button>
            </div>
          </div>

          <AnimatePresence>
            {mobileMenuOpen && (
              <motion.nav
                aria-label="Mobile navigation"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.16, ease: EASE_LONDON }}
                className="md:hidden bg-white border-b border-[#E2E5E9] shadow-lg px-4 py-2"
              >
                {[
                  { href: '#model', label: 'Model' },
                  { href: '#team', label: 'Team' },
                  { href: '#capabilities', label: 'Capabilities' },
                  { href: '#safeguards', label: 'Safeguards' },
                ].map((item) => (
                  <a
                    key={item.href}
                    href={item.href}
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex items-center min-h-[44px] text-[15px] font-medium text-[#111318] border-b border-[#F1F5F9] last:border-b-0"
                  >
                    {item.label}
                  </a>
                ))}
              </motion.nav>
            )}
          </AnimatePresence>
        </header>

        <main className="flex-1">
          {/* Section 1: Architectural Hero */}
          <section className="bg-[#F6F7F8] pt-8 sm:pt-12 md:pt-16 lg:pt-20 pb-12 sm:pb-14 lg:pb-20">
            <div className="max-w-[1380px] mx-auto px-4 sm:px-6 md:px-10 lg:px-12">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-8 lg:gap-12 items-end">
                <motion.div
                  initial={{ opacity: 0, y: 18 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.65, ease: EASE_LONDON }}
                  className="lg:col-span-7"
                >
                  <p className="text-[12px] sm:text-[12.5px] font-medium tracking-[0.04em] uppercase text-[#4B5563] mb-3.5 sm:mb-5">
                    Agent Operations Board
                  </p>
                  <h1
                    className="font-display font-semibold tracking-[-0.04em] text-[#111318]"
                    style={{
                      fontSize: 'clamp(2.15rem, 5.1vw, 4.65rem)',
                      lineHeight: 1.04,
                      textWrap: 'balance',
                    }}
                  >
                    One Chief of Staff. A disciplined studio of agents.
                  </h1>
                </motion.div>

                <motion.div
                  initial={{ opacity: 0, y: 16 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.65, delay: 0.08, ease: EASE_LONDON }}
                  className="lg:col-span-5 lg:pb-1.5"
                >
                  <p className="text-[15px] sm:text-[15.5px] md:text-[16.5px] leading-[1.62] text-[#374151] max-w-[46ch]">
                    Place work into Backlog and speak only with Elena. She delegates to four
                    specialist agents, collects their reports automatically, and keeps every
                    deliverable and checkpoint in one calm board.
                  </p>

                  <div className="mt-6 sm:mt-7 flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-3.5 sm:gap-5">
                    <button
                      type="button"
                      disabled={!isSignedIn && signingIn}
                      onClick={onSignIn}
                      className="inline-flex items-center justify-center gap-2.5 min-h-[48px] sm:min-h-0 px-6 py-3 text-[14px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <span>{primaryActionLabel}</span>
                      <ArrowRight className="w-4 h-4 shrink-0" />
                    </button>

                    <a
                      href="#model"
                      className="inline-flex items-center justify-center sm:justify-start gap-1.5 min-h-[44px] sm:min-h-0 text-[14px] font-medium text-[#111318] hover:text-[#1D4ED8] transition-colors whitespace-nowrap shrink-0 py-1 sm:border-b sm:border-[#111318]/25 hover:border-[#1D4ED8]"
                    >
                      <span>Explore the model</span>
                    </a>
                  </div>

                  {authError && (
                    <p
                      role="alert"
                      className="mt-3 text-[13px] text-[#B91C1C] max-w-md leading-snug"
                    >
                      {authError}
                    </p>
                  )}
                </motion.div>
              </div>

              {/* Commanding Studio Visual */}
              <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.75, delay: 0.14, ease: EASE_LONDON }}
                className="mt-8 sm:mt-12 lg:mt-14"
              >
                <div className="border border-[#DDE1E6] bg-white">
                  <EditorialImage
                    src={heroStudioImage}
                    alt="Five unprinted cotton folios arranged in sequence along a pale oak table in a north-lit London studio"
                    className="w-full aspect-[4/3] sm:aspect-[16/9] lg:aspect-[21/9] max-h-[600px]"
                    imgClassName="object-center"
                    fallbackLabel="Dispatch Studio — Five-stage agent workflow"
                    priority
                  />
                </div>

                <div className="mt-4 pt-3.5 border-t border-[#E2E5E9] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[12.5px] text-[#4B5563]">
                  <span className="font-medium text-[#111318]">
                    Elena · Sora · Marcus · Devon · Nadia
                  </span>
                  <span className="font-mono text-[11.5px] text-[#6B7280] tracking-[-0.01em]">
                    Backlog → Assigned → In Progress → In Review → Done
                  </span>
                </div>
              </motion.div>
            </div>
          </section>

          {/* Section 2: Operating Model */}
          <section id="model" className="bg-white border-t border-[#E2E5E9] py-14 sm:py-20 lg:py-28 scroll-mt-16">
            <div className="max-w-[1380px] mx-auto px-4 sm:px-6 md:px-10 lg:px-12">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-16">
                <motion.div
                  initial={{ opacity: 0, y: 16 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true, amount: 'some' }}
                  transition={{ duration: 0.55, ease: EASE_LONDON }}
                  className="lg:col-span-4"
                >
                  <p className="text-[12px] font-medium tracking-[0.06em] uppercase text-[#6B7280] mb-4">
                    Operating model
                  </p>
                  <h2
                    className="font-display font-semibold tracking-[-0.03em] text-[#111318]"
                    style={{
                      fontSize: 'clamp(1.85rem, 3vw, 2.75rem)',
                      lineHeight: 1.08,
                      textWrap: 'balance',
                    }}
                  >
                    A single human channel.
                  </h2>
                  <p className="mt-5 text-[15px] leading-[1.65] text-[#4B5563] max-w-[38ch]">
                    Managing five autonomous threads by hand breaks down fast. Dispatch removes
                    coordination overhead by routing every brief, status update, and revision
                    through Elena.
                  </p>
                </motion.div>

                <div className="lg:col-span-8 border-t border-[#E2E5E9]">
                  {MODEL_STEPS.map((step, idx) => (
                    <motion.div
                      key={step.index}
                      initial={{ opacity: 0, y: 14 }}
                      whileInView={{ opacity: 1, y: 0 }}
                      viewport={{ once: true, amount: 'some' }}
                      transition={{ duration: 0.5, delay: idx * 0.06, ease: EASE_LONDON }}
                      className="grid grid-cols-1 sm:grid-cols-12 gap-4 sm:gap-8 py-8 border-b border-[#E2E5E9] items-baseline"
                    >
                      <span className="sm:col-span-2 font-mono text-[13px] font-medium text-[#1D4ED8] tabular-nums">
                        {step.index}
                      </span>
                      <div className="sm:col-span-10">
                        <h3 className="font-display text-[20px] font-semibold tracking-[-0.02em] text-[#111318]">
                          {step.title}
                        </h3>
                        <p className="mt-2.5 text-[15px] leading-[1.65] text-[#4B5563] max-w-[58ch]">
                          {step.body}
                        </p>
                      </div>
                    </motion.div>
                  ))}
                </div>
              </div>

              {/* Quiet Editorial 5-Stage Board Architecture */}
              <motion.div
                initial={{ opacity: 0, y: 18 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, amount: 'some' }}
                transition={{ duration: 0.6, ease: EASE_LONDON }}
                className="mt-16 lg:mt-20 pt-10 border-t border-[#E2E5E9]"
              >
                <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 mb-8">
                  <h3 className="font-display text-[17px] font-semibold tracking-[-0.015em] text-[#111318]">
                    The five-stage board lifecycle
                  </h3>
                  <span className="text-[13px] text-[#6B7280]">
                    Drag cards directly, switch to sortable List view, or let Elena manage transitions
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 border border-[#E2E5E9] bg-[#F6F7F8]">
                  {COLUMN_ORDER.map((col, idx) => {
                    const detail = LANE_OWNERSHIP[col];
                    return (
                      <div
                        key={col}
                        className={`p-5 lg:p-6 bg-white flex flex-col justify-between gap-6 ${
                          idx === 4 ? 'sm:col-span-2 lg:col-span-1' : ''
                        } ${
                          idx < COLUMN_ORDER.length - 1 ? 'border-b lg:border-b-0 lg:border-r border-[#E2E5E9]' : ''
                        } ${idx % 2 === 0 && idx < 4 ? 'sm:border-r' : ''}`}
                      >
                        <div>
                          <div className="flex items-center justify-between gap-2 mb-4">
                            <span className="font-mono text-[11.5px] text-[#6B7280] tabular-nums">
                              0{idx + 1}
                            </span>
                            <span className="text-[11.5px] font-medium text-[#4B5563]">
                              {detail.owner}
                            </span>
                          </div>
                          <div className="font-display text-[16px] font-semibold tracking-[-0.015em] text-[#111318]">
                            {COLUMN_LABELS[col]}
                          </div>
                          <p className="mt-2 text-[13.5px] leading-[1.55] text-[#4B5563]">
                            {detail.note}
                          </p>
                        </div>
                        <div className="h-[2px] w-full bg-[#E2E5E9]">
                          <div
                            className="h-full bg-[#111318]"
                            style={{ width: `${(idx + 1) * 20}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </motion.div>
            </div>
          </section>

          {/* Section 3: The Team Roster */}
          <section id="team" className="bg-[#F6F7F8] border-t border-[#E2E5E9] py-14 sm:py-20 lg:py-28 scroll-mt-16">
            <div className="max-w-[1380px] mx-auto px-4 sm:px-6 md:px-10 lg:px-12">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-end mb-10 sm:mb-12 lg:mb-16">
                <div className="lg:col-span-7">
                  <p className="text-[12px] font-medium tracking-[0.06em] uppercase text-[#6B7280] mb-4">
                    The team
                  </p>
                  <h2
                    className="font-display font-semibold tracking-[-0.03em] text-[#111318]"
                    style={{
                      fontSize: 'clamp(1.85rem, 3vw, 2.75rem)',
                      lineHeight: 1.08,
                      textWrap: 'balance',
                    }}
                  >
                    Five distinct roles. Zero overlap.
                  </h2>
                </div>
                <p className="lg:col-span-5 text-[15px] leading-[1.6] text-[#4B5563] max-w-[46ch] lg:justify-self-end">
                  Each actor operates with focused instructions and tool boundaries, coordinated
                  through Elena so briefs stay tight and accountability stays legible.
                </p>
              </div>

              {/* Lead Chief of Staff Feature */}
              <motion.article
                initial={{ opacity: 0, y: 16 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, amount: 'some' }}
                transition={{ duration: 0.55, ease: EASE_LONDON }}
                className="grid grid-cols-1 md:grid-cols-12 bg-white border border-[#E2E5E9] mb-6"
              >
                <div className="md:col-span-4 lg:col-span-3">
                  <EditorialImage
                    src={ACTOR_PORTRAITS.elena}
                    alt={`${elena.name}, ${elena.role}`}
                    className="w-full aspect-[4/3] sm:aspect-[16/10] md:aspect-[4/5] md:h-full"
                    imgClassName="object-top"
                    fallbackLabel={elena.name}
                  />
                </div>
                <div className="md:col-span-8 lg:col-span-9 p-5 sm:p-7 md:p-10 lg:p-12 flex flex-col justify-between gap-6 sm:gap-8">
                  <div>
                    <div className="flex flex-wrap items-baseline justify-between gap-3 mb-5 pb-4 border-b border-[#E2E5E9]">
                      <div>
                        <h3 className="font-display text-[26px] md:text-[30px] font-semibold tracking-[-0.03em] text-[#111318]">
                          {elena.name}
                        </h3>
                        <p className="text-[14px] font-medium text-[#1D4ED8] mt-0.5">
                          {elena.role} · Primary Point of Contact
                        </p>
                      </div>
                      <span className="font-mono text-[12px] text-[#6B7280] tabular-nums">
                        Lead
                      </span>
                    </div>
                    <p className="text-[16px] leading-[1.65] text-[#374151] max-w-[60ch]">
                      {elena.specialty} She is the only agent you need to message directly: she
                      creates cards, assigns specialists, redirects active runs mid-turn, and
                      reviews incoming worker handoffs before reporting back to you.
                    </p>
                  </div>

                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-5 pt-5 border-t border-[#E2E5E9] text-[13px] text-[#374151]">
                    <div>
                      <div className="font-medium text-[#111318]">Backlog triage</div>
                      <div className="text-[#6B7280] mt-1">Scopes briefs & priorities</div>
                    </div>
                    <div>
                      <div className="font-medium text-[#111318]">Live steering</div>
                      <div className="text-[#6B7280] mt-1">Guides running tasks</div>
                    </div>
                    <div>
                      <div className="font-medium text-[#111318]">Handoff review</div>
                      <div className="text-[#6B7280] mt-1">Receives worker reports</div>
                    </div>
                    <div>
                      <div className="font-medium text-[#111318]">Revision loop</div>
                      <div className="text-[#6B7280] mt-1">Approves or requests edits</div>
                    </div>
                  </div>
                </div>
              </motion.article>

              {/* Four Specialists Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 border border-[#E2E5E9] bg-white">
                {WORKER_IDS.map((workerId, idx) => {
                  const actor = ACTOR_ROSTER[workerId];
                  return (
                    <motion.article
                      key={workerId}
                      initial={{ opacity: 0, y: 16 }}
                      whileInView={{ opacity: 1, y: 0 }}
                      viewport={{ once: true, amount: 'some' }}
                      transition={{ duration: 0.5, delay: idx * 0.06, ease: EASE_LONDON }}
                      className={`group flex flex-col ${
                        idx < 2
                          ? 'border-b lg:border-b-0 lg:border-r border-[#E2E5E9]'
                          : idx === 2
                          ? 'border-b sm:border-b-0 lg:border-r border-[#E2E5E9]'
                          : ''
                      } ${idx % 2 === 0 ? 'sm:border-r border-[#E2E5E9]' : ''}`}
                    >
                      <div className="overflow-hidden border-b border-[#E2E5E9]">
                        <EditorialImage
                          src={ACTOR_PORTRAITS[workerId]}
                          alt={`${actor.name}, ${actor.role}`}
                          className="w-full aspect-[4/4]"
                          imgClassName="object-top transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:scale-[1.03]"
                          fallbackLabel={actor.name}
                        />
                      </div>
                      <div className="p-6 flex-1 flex flex-col justify-between gap-4">
                        <div>
                          <div className="flex items-baseline justify-between gap-2 mb-1.5">
                            <h3 className="font-display text-[19px] font-semibold tracking-[-0.02em] text-[#111318] group-hover:text-[#1D4ED8] transition-colors">
                              {actor.name}
                            </h3>
                            <span className="font-mono text-[11.5px] text-[#6B7280] tabular-nums">
                              0{idx + 1}
                            </span>
                          </div>
                          <p className="text-[13px] font-medium text-[#4B5563]">
                            {actor.role}
                          </p>
                          <p className="mt-3 text-[13.5px] leading-[1.6] text-[#4B5563]">
                            {WORKER_FOCUS[workerId]}
                          </p>
                        </div>
                      </div>
                    </motion.article>
                  );
                })}
              </div>
            </div>
          </section>

          {/* Section 4: Capabilities & Safeguards */}
          <section id="capabilities" className="bg-white border-t border-[#E2E5E9] py-14 sm:py-20 lg:py-28 scroll-mt-16">
            <div className="max-w-[1380px] mx-auto px-4 sm:px-6 md:px-10 lg:px-12">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-16 items-start">
                {/* Editorial Craft Visual */}
                <motion.div
                  initial={{ opacity: 0, y: 16 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true, amount: 'some' }}
                  transition={{ duration: 0.6, ease: EASE_LONDON }}
                  className="lg:col-span-5 lg:sticky lg:top-24"
                >
                  <p className="text-[12px] font-medium tracking-[0.06em] uppercase text-[#6B7280] mb-4">
                    Infrastructure & craft
                  </p>
                  <h2
                    className="font-display font-semibold tracking-[-0.03em] text-[#111318]"
                    style={{
                      fontSize: 'clamp(1.85rem, 3vw, 2.65rem)',
                      lineHeight: 1.08,
                      textWrap: 'balance',
                    }}
                  >
                    Built for real deliverables, not chat transcripts.
                  </h2>
                  <p className="mt-4 text-[15px] leading-[1.65] text-[#4B5563] max-w-[42ch]">
                    Every card can research the web, draft structured documents, write and run
                    code inside an isolated folder, and export verified files directly from the
                    task inspector.
                  </p>

                  <div className="mt-8 border border-[#E2E5E9]">
                    <EditorialImage
                      src={craftDetailImage}
                      alt="Layered cotton drafting cards and matte slate divider tabs resting beside a drafting pen on pale limestone"
                      className="w-full aspect-[4/3]"
                      fallbackLabel="Isolated per-task workspace architecture"
                    />
                  </div>
                  <p className="mt-3 text-[12.5px] text-[#6B7280] leading-relaxed">
                    Per-task sandboxed directories keep generated scripts, data files, and
                    drafts isolated from host credentials and from other cards.
                  </p>
                </motion.div>

                {/* Hairline-Ruled Capabilities & Safeguards Index */}
                <div className="lg:col-span-7 border-t border-[#E2E5E9]">
                  <div className="py-8 border-b border-[#E2E5E9] grid grid-cols-1 sm:grid-cols-12 gap-4 sm:gap-6">
                    <div className="sm:col-span-1 text-[#1D4ED8] pt-1">
                      <Search className="w-4.5 h-4.5" strokeWidth={1.75} />
                    </div>
                    <div className="sm:col-span-11">
                      <h3 className="font-display text-[19px] font-semibold tracking-[-0.02em] text-[#111318]">
                        Live web research and article reading
                      </h3>
                      <p className="mt-2 text-[14.5px] leading-[1.65] text-[#4B5563] max-w-[58ch]">
                        Specialists query live news and technical discussions and read full pages
                        through an SSRF-guarded fetcher, grounding every brief in verifiable
                        external material.
                      </p>
                    </div>
                  </div>

                  <div className="py-8 border-b border-[#E2E5E9] grid grid-cols-1 sm:grid-cols-12 gap-4 sm:gap-6">
                    <div className="sm:col-span-1 text-[#1D4ED8] pt-1">
                      <Terminal className="w-4.5 h-4.5" strokeWidth={1.75} />
                    </div>
                    <div className="sm:col-span-11">
                      <h3 className="font-display text-[19px] font-semibold tracking-[-0.02em] text-[#111318]">
                        Isolated compute workspace per card
                      </h3>
                      <p className="mt-2 text-[14.5px] leading-[1.65] text-[#4B5563] max-w-[58ch]">
                        Workers create, inspect, and delete files and execute Node.js, Python 3,
                        Bun, or GCC inside dedicated temporary directories with scrubbed
                        environment variables, execution timeouts, and file quotas. Preview,
                        copy, or download every generated artifact from the card’s Files tab.
                      </p>
                    </div>
                  </div>

                  <div className="py-8 border-b border-[#E2E5E9] grid grid-cols-1 sm:grid-cols-12 gap-4 sm:gap-6">
                    <div className="sm:col-span-1 text-[#1D4ED8] pt-1">
                      <GitBranch className="w-4.5 h-4.5" strokeWidth={1.75} />
                    </div>
                    <div className="sm:col-span-11">
                      <h3 className="font-display text-[19px] font-semibold tracking-[-0.02em] text-[#111318]">
                        Checkpoints, live steering, and prefix caching
                      </h3>
                      <p className="mt-2 text-[14.5px] leading-[1.65] text-[#4B5563] max-w-[58ch]">
                        Built on <span className="font-mono text-[13px] text-[#111318]">libfx</span>{' '}
                        with persistent Cloud Firestore session checkpoints. Redirect active
                        agents mid-run without losing context, while static system prefixes and
                        change-only board snapshots keep recurring turns lean.
                      </p>
                    </div>
                  </div>

                  <div
                    id="safeguards"
                    className="py-8 border-b border-[#E2E5E9] grid grid-cols-1 sm:grid-cols-12 gap-4 sm:gap-6 scroll-mt-24"
                  >
                    <div className="sm:col-span-1 text-[#1D4ED8] pt-1">
                      <ShieldCheck className="w-4.5 h-4.5" strokeWidth={1.75} />
                    </div>
                    <div className="sm:col-span-11">
                      <h3 className="font-display text-[19px] font-semibold tracking-[-0.02em] text-[#111318]">
                        Authentication and execution safeguards
                      </h3>
                      <p className="mt-2 text-[14.5px] leading-[1.65] text-[#4B5563] max-w-[58ch]">
                        Protected by Google Sign-In, server-side RS256 ID token verification on
                        workspace APIs, and owner-scoped Firestore rules. File access enforces
                        canonical path resolution against symlink escapes, and sandboxed commands
                        run with <span className="font-mono text-[13px] text-[#111318]">shell: false</span>{' '}
                        against an explicit runtime allowlist.
                      </p>
                    </div>
                  </div>

                  {/* Clean Technical Summary Strip */}
                  <div className="pt-8 grid grid-cols-2 sm:grid-cols-3 gap-6 text-[13px]">
                    <div>
                      <div className="text-[#6B7280] mb-1">Orchestration</div>
                      <div className="font-medium text-[#111318]">libfx native backend</div>
                    </div>
                    <div>
                      <div className="text-[#6B7280] mb-1">Auth & persistence</div>
                      <div className="font-medium text-[#111318]">Firebase & Firestore</div>
                    </div>
                    <div className="col-span-2 sm:col-span-1">
                      <div className="text-[#6B7280] mb-1">Workspace runtimes</div>
                      <div className="font-medium text-[#111318]">Node · Python · Bun · GCC</div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Section 5: Architectural Closing Band */}
          <section className="bg-[#111318] text-white py-16 sm:py-20 lg:py-28">
            <div className="max-w-[1380px] mx-auto px-4 sm:px-6 md:px-10 lg:px-12">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-end">
                <div className="lg:col-span-8">
                  <p className="text-[12px] font-medium tracking-[0.06em] uppercase text-[#9CA3AF] mb-4">
                    Ready when you are
                  </p>
                  <h2
                    className="font-display font-semibold tracking-[-0.035em] text-white"
                    style={{
                      fontSize: 'clamp(2.1rem, 4.4vw, 3.85rem)',
                      lineHeight: 1.04,
                      textWrap: 'balance',
                    }}
                  >
                    Put the board to work.
                  </h2>
                  <p className="mt-4 sm:mt-5 text-[15.5px] sm:text-[16px] leading-[1.6] text-[#D1D5DB] max-w-[48ch]">
                    Sign in with Google to open your private workspace, brief Elena, and watch
                    your first card move from Backlog to Done.
                  </p>
                </div>

                <div className="lg:col-span-4 lg:justify-self-end flex flex-col items-stretch sm:items-start lg:items-end gap-3">
                  <button
                    type="button"
                    disabled={!isSignedIn && signingIn}
                    onClick={onSignIn}
                    className="inline-flex items-center justify-center gap-2.5 min-h-[48px] px-7 py-3.5 text-[14.5px] font-medium text-[#111318] bg-white hover:bg-[#E5E7EB] rounded-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    <span>{primaryActionLabel}</span>
                    <ArrowUpRight className="w-4 h-4 shrink-0" />
                  </button>
                  {authError && (
                    <p className="text-[12.5px] text-[#FCA5A5] max-w-xs lg:text-right">
                      {authError}
                    </p>
                  )}
                </div>
              </div>
            </div>
          </section>
        </main>

        {/* Quiet Editorial Footer */}
        <footer className="bg-white border-t border-[#E2E5E9] pt-8 sm:pt-10 pb-[max(2rem,env(safe-area-inset-bottom))]">
          <div className="max-w-[1380px] mx-auto px-4 sm:px-6 md:px-10 lg:px-12 flex flex-col md:flex-row md:items-center justify-between gap-5 sm:gap-6">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <a
                href="#top"
                className="font-display text-[16px] font-bold tracking-[-0.03em] text-[#111318]"
              >
                Dispatch
              </a>
              <span className="text-[12.5px] text-[#6B7280]">
                © {new Date().getFullYear()} Dispatch · MIT License
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-[13.5px] sm:text-[13px] text-[#4B5563]">
              <a href="#model" className="py-1.5 hover:text-[#111318] transition-colors">
                Model
              </a>
              <a href="#team" className="py-1.5 hover:text-[#111318] transition-colors">
                Team
              </a>
              <a href="#capabilities" className="py-1.5 hover:text-[#111318] transition-colors">
                Capabilities
              </a>
              <a href="#safeguards" className="py-1.5 hover:text-[#111318] transition-colors">
                Safeguards
              </a>
              <button
                type="button"
                disabled={!isSignedIn && signingIn}
                onClick={onSignIn}
                className="py-1.5 font-medium text-[#1D4ED8] hover:text-[#1E40AF] transition-colors cursor-pointer disabled:opacity-50"
              >
                {navActionLabel}
              </button>
            </div>
          </div>
        </footer>
      </div>
  );
}
