import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ArrowRight, ArrowUpRight, Menu, X } from 'lucide-react';
import craftDetailImage from '../assets/images/dispatch_craft_detail_1797842707777.jpg';
import { ACTOR_PORTRAITS } from '../lib/actors';
import {
  ACTOR_ROSTER,
  COLUMN_LABELS,
  COLUMN_ORDER,
  WORKER_IDS,
  type ColumnId,
  type WorkerActorId,
} from '../shared/types';
import { HeroBoardPreview } from './landing/HeroBoardPreview';
import {
  CAPABILITIES,
  EASE_STUDIO,
  LANE_OWNERSHIP,
  MODEL_STEPS,
  TECH_SPECS,
  WORKER_DETAILS,
} from './landing/landingData';

interface LandingPageProps {
  isSignedIn?: boolean;
  signingIn: boolean;
  authError: string | null;
  onSignIn: () => void;
}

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
          referrerPolicy="no-referrer"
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

export function LandingPage({
  isSignedIn = false,
  signingIn,
  authError,
  onSignIn,
}: LandingPageProps) {
  const prefersReducedMotion = useReducedMotion();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [activeStage, setActiveStage] = useState<ColumnId>('in_progress');
  const [selectedWorker, setSelectedWorker] = useState<WorkerActorId | null>(null);

  const elena = ACTOR_ROSTER.elena;

  const primaryActionLabel = isSignedIn
    ? 'Open your workspace'
    : signingIn
      ? 'Opening Google Sign-In…'
      : 'Open your workspace';

  const navActionLabel = isSignedIn ? 'Workspace' : signingIn ? 'Signing in…' : 'Sign in';

  const revealInitial = prefersReducedMotion ? { opacity: 1, y: 0 } : { opacity: 0, y: 14 };
  const revealAnimate = { opacity: 1, y: 0 };
  const revealTransition = (delay = 0) =>
    prefersReducedMotion ? { duration: 0 } : { duration: 0.45, delay, ease: EASE_STUDIO };

  return (
    <div
      id="top"
      className="min-h-screen w-full overflow-x-clip bg-[#F6F7F8] text-[#111318] flex flex-col"
    >
      {/* Top Bar */}
      <header className="sticky top-0 z-40 h-14 sm:h-16 bg-white/94 backdrop-blur-md border-b border-[#E2E5E9]">
        <div className="max-w-[1380px] mx-auto h-full px-4 sm:px-6 md:px-10 lg:px-12 flex items-center justify-between gap-4 md:gap-8">
          <a
            href="#top"
            className="font-display text-[17px] sm:text-[18px] font-bold tracking-[-0.035em] text-[#111318] whitespace-nowrap shrink-0 rounded-xs focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8]"
          >
            Dispatch
          </a>

          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-8 text-[13.5px] font-medium text-[#4B5563]"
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
                className="hover:text-[#111318] transition-colors duration-150 whitespace-nowrap shrink-0 py-1 border-b border-transparent hover:border-[#111318] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8] rounded-xs"
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={!isSignedIn && signingIn}
              onClick={onSignIn}
              className="min-h-[40px] sm:min-h-0 px-3.5 sm:px-4 py-2 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] active:scale-[0.99] rounded-sm transition-[background-color,transform] duration-150 whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
            >
              {navActionLabel}
            </button>

            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-expanded={mobileMenuOpen}
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              className="md:hidden w-10 h-10 -mr-1.5 flex items-center justify-center text-[#111318] hover:bg-[#F3F4F6] rounded-sm transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        <AnimatePresence>
          {mobileMenuOpen && (
            <motion.nav
              aria-label="Mobile navigation"
              initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
              transition={{ duration: prefersReducedMotion ? 0 : 0.16, ease: EASE_STUDIO }}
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
                  className="flex items-center min-h-[44px] text-[15px] font-medium text-[#111318] border-b border-[#F1F5F9] last:border-b-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                >
                  {item.label}
                </a>
              ))}
            </motion.nav>
          )}
        </AnimatePresence>
      </header>

      <main className="flex-1">
        {/* SECTION 1 — ARCHITECTURAL HERO + INTERACTIVE BOARD SHOWCASE */}
        <section className="bg-white border-b border-[#E2E5E9]">
          <div className="max-w-[1380px] mx-auto px-4 sm:px-6 md:px-10 lg:px-12 pt-10 sm:pt-14 md:pt-20 pb-14 sm:pb-20 md:pb-24">
            <motion.div
              initial={revealInitial}
              animate={revealAnimate}
              transition={revealTransition(0)}
              className="grid grid-cols-1 lg:grid-cols-12 gap-y-6 lg:gap-x-12 items-end"
            >
              <div className="lg:col-span-7">
                <p className="text-[13px] font-medium text-[#1D4ED8] mb-3.5 sm:mb-4">
                  Agent operations board
                </p>
                <h1 className="font-display font-semibold tracking-[-0.04em] text-[#111318] text-[clamp(2.35rem,4.7vw,4.4rem)] leading-[1.03] text-balance">
                  Give one brief.
                  <br />
                  Watch the board deliver.
                </h1>
              </div>

              <div className="lg:col-span-5 lg:pb-1.5">
                <p className="text-[15.5px] sm:text-[16.5px] leading-[1.6] text-[#4B5563] max-w-[44ch]">
                  Speak to Elena, your Chief of Staff. She breaks goals into scoped cards,
                  dispatches four specialists across five lanes, runs sandboxed code and guarded
                  HTTP MCP tools, and signs off on every deliverable.
                </p>

                <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
                  <button
                    type="button"
                    disabled={!isSignedIn && signingIn}
                    onClick={onSignIn}
                    className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 text-[14px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] active:scale-[0.99] rounded-sm transition-[background-color,transform] duration-150 disabled:opacity-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                  >
                    <span>{primaryActionLabel}</span>
                    <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
                  </button>

                  <a
                    href="#model"
                    className="inline-flex items-center min-h-[44px] text-[14px] font-medium text-[#111318] border-b border-[#D1D5DB] hover:border-[#111318] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8]"
                  >
                    See how it works
                  </a>
                </div>

                {authError && (
                  <p
                    role="alert"
                    className="mt-4 text-[13px] text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] px-3.5 py-2.5 rounded-sm"
                  >
                    {authError}
                  </p>
                )}
              </div>
            </motion.div>

            <motion.div
              initial={revealInitial}
              animate={revealAnimate}
              transition={revealTransition(0.1)}
              className="mt-10 sm:mt-14"
            >
              <HeroBoardPreview />
            </motion.div>
          </div>
        </section>

        {/* SECTION 2 — OPERATING MODEL & INTERACTIVE FIVE-STAGE LIFECYCLE */}
        <section id="model" className="scroll-mt-20 py-16 sm:py-24 md:py-28">
          <div className="max-w-[1380px] mx-auto px-4 sm:px-6 md:px-10 lg:px-12">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-y-10 lg:gap-x-12">
              <div className="lg:col-span-4">
                <p className="text-[13px] font-medium text-[#1D4ED8] mb-3">Operating model</p>
                <h2 className="font-display font-semibold tracking-[-0.03em] text-[#111318] text-[clamp(1.85rem,3vw,2.65rem)] leading-[1.1] text-balance">
                  One commander.
                  <br />
                  Four specialists.
                  <br />
                  Zero busywork.
                </h2>
                <p className="mt-4 text-[15px] leading-[1.6] text-[#4B5563] max-w-[36ch]">
                  Instead of juggling disconnected chat threads, every objective lives on a
                  structured board with clear ownership, observable state, and deterministic
                  handoffs.
                </p>
              </div>

              <div className="lg:col-span-8">
                <div className="border-t border-[#DDE1E6] divide-y divide-[#DDE1E6]">
                  {MODEL_STEPS.map((step, idx) => (
                    <motion.div
                      key={step.index}
                      initial={revealInitial}
                      whileInView={revealAnimate}
                      viewport={{ once: true, amount: 0.25 }}
                      transition={revealTransition(idx * 0.05)}
                      className="py-7 sm:py-8 grid grid-cols-1 sm:grid-cols-12 gap-3 sm:gap-6 items-baseline"
                    >
                      <span className="sm:col-span-2 font-mono text-[13px] font-medium text-[#1D4ED8] tabular-nums">
                        {step.index}.
                      </span>
                      <div className="sm:col-span-10">
                        <h3 className="font-display text-[19px] sm:text-[21px] font-semibold tracking-[-0.02em] text-[#111318]">
                          {step.title}
                        </h3>
                        <p className="mt-2 text-[15px] leading-[1.65] text-[#4B5563] max-w-[58ch]">
                          {step.body}
                        </p>
                      </div>
                    </motion.div>
                  ))}
                </div>
              </div>
            </div>

            {/* Interactive Five-Stage Lifecycle Strip */}
            <div className="mt-14 sm:mt-20 border border-[#E2E5E9] bg-white rounded-sm overflow-hidden">
              <div className="px-5 sm:px-6 py-4 border-b border-[#E2E5E9] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <h3 className="font-display text-[15px] font-semibold tracking-[-0.015em] text-[#111318]">
                  Five-stage board lifecycle
                </h3>
                <p className="text-[13px] text-[#4B5563]">
                  Select a lane to inspect its entry trigger and handoff rule
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 bg-[#E2E5E9] gap-px">
                {COLUMN_ORDER.map((columnId, index) => {
                  const stage = LANE_OWNERSHIP[columnId];
                  const isActive = activeStage === columnId;

                  return (
                    <button
                      key={columnId}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => setActiveStage(columnId)}
                      className={`text-left p-5 transition-colors duration-150 flex flex-col justify-between cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#1D4ED8] ${
                        isActive ? 'bg-[#F8FAFF]' : 'bg-white hover:bg-[#FAFBFC]'
                      }`}
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`font-mono text-[12px] tabular-nums ${
                              isActive ? 'text-[#1D4ED8] font-medium' : 'text-[#6B7280]'
                            }`}
                          >
                            0{index + 1}
                          </span>
                          <span className="text-[12px] font-medium text-[#4B5563]">
                            {stage.owner}
                          </span>
                        </div>

                        <p className="mt-3 font-display text-[16px] font-semibold tracking-[-0.02em] text-[#111318]">
                          {COLUMN_LABELS[columnId]}
                        </p>
                        <p className="mt-2 text-[13.5px] leading-[1.55] text-[#4B5563]">
                          {stage.note}
                        </p>
                      </div>

                      <div className="mt-5 h-[2px] w-full bg-[#E5E7EB]">
                        <div
                          className={`h-full transition-colors duration-150 ${stage.widthClass} ${
                            isActive ? 'bg-[#1D4ED8]' : 'bg-[#111318]'
                          }`}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="px-5 sm:px-6 py-4 bg-[#F8F9FA] border-t border-[#E2E5E9] grid grid-cols-1 md:grid-cols-3 gap-4 text-[13px]">
                <div>
                  <span className="text-[#6B7280]">Selected stage</span>
                  <p className="mt-0.5 font-medium text-[#111318]">
                    {COLUMN_LABELS[activeStage]} · {LANE_OWNERSHIP[activeStage].owner}
                  </p>
                </div>
                <div>
                  <span className="text-[#6B7280]">Entry trigger</span>
                  <p className="mt-0.5 font-medium text-[#111318]">
                    {LANE_OWNERSHIP[activeStage].trigger}
                  </p>
                </div>
                <div>
                  <span className="text-[#6B7280]">Handoff rule</span>
                  <p className="mt-0.5 font-medium text-[#111318]">
                    {LANE_OWNERSHIP[activeStage].handoff}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 3 — THE TEAM ROSTER */}
        <section
          id="team"
          className="scroll-mt-20 bg-white border-y border-[#E2E5E9] py-16 sm:py-24 md:py-28"
        >
          <div className="max-w-[1380px] mx-auto px-4 sm:px-6 md:px-10 lg:px-12">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-y-5 lg:gap-x-12 items-end">
              <div className="lg:col-span-7">
                <p className="text-[13px] font-medium text-[#1D4ED8] mb-3">The team</p>
                <h2 className="font-display font-semibold tracking-[-0.03em] text-[#111318] text-[clamp(1.85rem,3.2vw,2.85rem)] leading-[1.08] text-balance">
                  Five distinct minds.
                  <br />
                  One shared board.
                </h2>
              </div>
              <div className="lg:col-span-5">
                <p className="text-[15px] leading-[1.6] text-[#4B5563] max-w-[42ch]">
                  Every actor has a bounded specialty, dedicated memory thread, and explicit tool
                  permissions—coordinated under Elena so work stays sharp from intake to approval.
                </p>
              </div>
            </div>

            {/* Lead Spotlight: Elena */}
            <motion.article
              initial={revealInitial}
              whileInView={revealAnimate}
              viewport={{ once: true, amount: 0.2 }}
              transition={revealTransition(0)}
              className="mt-10 sm:mt-14 border border-[#E2E5E9] bg-[#F8F9FA] rounded-sm overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch"
            >
              <div className="lg:col-span-5">
                <EditorialImage
                  src={ACTOR_PORTRAITS.elena}
                  alt="Elena — Chief of Staff"
                  fallbackLabel="Elena — Chief of Staff"
                  className="aspect-[4/3] lg:aspect-auto lg:h-full w-full min-h-[260px]"
                  imgClassName="object-top"
                />
              </div>

              <div className="lg:col-span-7 p-6 sm:p-8 lg:p-10 flex flex-col justify-between">
                <div>
                  <p className="text-[13px] font-medium text-[#1D4ED8]">00 · {elena.role}</p>
                  <h3 className="mt-2 font-display text-[28px] sm:text-[34px] font-semibold tracking-[-0.03em] text-[#111318] leading-[1.08]">
                    {elena.name}
                  </h3>
                  <p className="mt-4 text-[15.5px] leading-[1.65] text-[#374151] max-w-[54ch]">
                    {elena.specialty} She reads the entire board before replying, converts
                    open-ended requests into structured cards, steers specialists mid-run when
                    requirements shift, and audits deliverables before closing them out.
                  </p>
                </div>

                <div className="mt-8 pt-6 border-t border-[#E2E5E9] grid grid-cols-2 sm:grid-cols-4 gap-5">
                  {[
                    { label: 'Triage', detail: 'Scopes backlog & priority' },
                    { label: 'Delegation', detail: 'Matches work to owners' },
                    { label: 'Steering', detail: 'Redirects runs live' },
                    { label: 'Sign-off', detail: 'Reviews final handoffs' },
                  ].map((item) => (
                    <div key={item.label}>
                      <p className="text-[13px] font-semibold text-[#111318]">{item.label}</p>
                      <p className="mt-1 text-[12.5px] leading-[1.45] text-[#4B5563]">
                        {item.detail}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </motion.article>

            {/* Four Specialists Hairline Grid */}
            <div className="mt-6 border border-[#E2E5E9] rounded-sm overflow-hidden bg-[#E2E5E9] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-px">
              {WORKER_IDS.map((workerId) => {
                const actor = ACTOR_ROSTER[workerId];
                const details = WORKER_DETAILS[workerId];
                const isExpanded = selectedWorker === workerId;

                return (
                  <article
                    key={workerId}
                    className="bg-white flex flex-col justify-between transition-colors duration-150 hover:bg-[#FAFBFD]"
                  >
                    <div>
                      <EditorialImage
                        src={ACTOR_PORTRAITS[workerId]}
                        alt={`${actor.name} — ${actor.role}`}
                        fallbackLabel={`${actor.name} — ${actor.role}`}
                        className="aspect-[4/3] w-full border-b border-[#E2E5E9]"
                        imgClassName="object-top"
                      />

                      <div className="p-5 sm:p-6">
                        <div className="flex items-baseline justify-between gap-2">
                          <h3 className="font-display text-[20px] font-semibold tracking-[-0.02em] text-[#111318]">
                            {actor.name}
                          </h3>
                          <span className="font-mono text-[12px] text-[#6B7280] tabular-nums">
                            {details.index}
                          </span>
                        </div>

                        <p className="mt-0.5 text-[13px] font-medium text-[#1D4ED8]">{actor.role}</p>

                        <p className="mt-3 text-[14px] leading-[1.6] text-[#4B5563]">
                          {details.focus}
                        </p>
                      </div>
                    </div>

                    <div className="px-5 sm:px-6 pb-5 sm:pb-6 pt-3 border-t border-[#F1F5F9]">
                      <p className="font-mono text-[11.5px] leading-[1.5] text-[#4B5563]">
                        {details.tools}
                      </p>

                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() =>
                          setSelectedWorker((prev) => (prev === workerId ? null : workerId))
                        }
                        className="mt-3 text-[12.5px] font-medium text-[#111318] border-b border-[#D1D5DB] hover:border-[#111318] transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8]"
                      >
                        {isExpanded ? 'Hide working boundary' : 'Working boundary'}
                      </button>

                      <AnimatePresence initial={false}>
                        {isExpanded && (
                          <motion.p
                            initial={
                              prefersReducedMotion ? { opacity: 1 } : { opacity: 0, height: 0 }
                            }
                            animate={{ opacity: 1, height: 'auto' }}
                            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
                            transition={{
                              duration: prefersReducedMotion ? 0 : 0.18,
                              ease: EASE_STUDIO,
                            }}
                            className="mt-2.5 text-[13px] leading-[1.55] text-[#374151] overflow-hidden"
                          >
                            {details.boundary}
                          </motion.p>
                        )}
                      </AnimatePresence>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        {/* SECTION 4 — CAPABILITIES, MCP CONNECTORS & SAFEGUARDS */}
        <section id="capabilities" className="scroll-mt-20 py-16 sm:py-24 md:py-28">
          <div className="max-w-[1380px] mx-auto px-4 sm:px-6 md:px-10 lg:px-12">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-y-12 lg:gap-x-12 items-start">
              <div className="lg:col-span-5 lg:sticky lg:top-24">
                <p className="text-[13px] font-medium text-[#1D4ED8] mb-3">
                  Capabilities & infrastructure
                </p>
                <h2 className="font-display font-semibold tracking-[-0.03em] text-[#111318] text-[clamp(1.85rem,3vw,2.65rem)] leading-[1.1] text-balance">
                  Built for real execution, not chat transcripts.
                </h2>
                <p className="mt-4 text-[15px] leading-[1.6] text-[#4B5563] max-w-[42ch]">
                  Dispatch pairs stateful actor orchestration with real compute, live web sources,
                  and governed external MCP integrations—without leaking secrets or losing track of
                  changes.
                </p>

                <figure className="mt-8 border border-[#E2E5E9] bg-white p-2 rounded-sm">
                  <EditorialImage
                    src={craftDetailImage}
                    alt="Architectural detail representing structured workspace precision"
                    fallbackLabel="Dispatch infrastructure craft"
                    className="aspect-[4/3] w-full rounded-xs"
                  />
                  <figcaption className="px-2 pt-2.5 pb-1 text-[12px] text-[#6B7280] flex items-center justify-between gap-2">
                    <span>Deterministic workspaces & explicit guardrails</span>
                    <span className="font-mono tabular-nums text-[#4B5563]">01—05</span>
                  </figcaption>
                </figure>
              </div>

              <div className="lg:col-span-7 border-t border-[#DDE1E6] divide-y divide-[#DDE1E6]">
                {CAPABILITIES.map((cap) => (
                  <div
                    key={cap.index}
                    id={cap.id}
                    className="scroll-mt-24 py-7 sm:py-8 grid grid-cols-1 sm:grid-cols-12 gap-3 sm:gap-6 items-baseline"
                  >
                    <span className="sm:col-span-2 font-mono text-[13px] font-medium text-[#1D4ED8] tabular-nums">
                      {cap.index}.
                    </span>

                    <div className="sm:col-span-10">
                      <h3 className="font-display text-[19px] sm:text-[21px] font-semibold tracking-[-0.02em] text-[#111318]">
                        {cap.title}
                      </h3>
                      <p className="mt-2.5 text-[15px] leading-[1.65] text-[#4B5563] max-w-[58ch]">
                        {cap.body}
                      </p>
                      <p className="mt-3.5 font-mono text-[12px] leading-[1.55] text-[#374151]">
                        {cap.spec}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="mt-14 sm:mt-20 border border-[#E2E5E9] rounded-sm overflow-hidden bg-[#E2E5E9] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-px">
              {TECH_SPECS.map((item) => (
                <div key={item.label} className="bg-white p-5 sm:p-6">
                  <p className="text-[13px] font-semibold text-[#111318]">{item.label}</p>
                  <p className="mt-2 text-[13.5px] leading-[1.55] text-[#4B5563]">{item.detail}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* SECTION 5 — DARK ARCHITECTURAL CLOSING BAND */}
        <section className="bg-[#111318] text-white">
          <div className="max-w-[1380px] mx-auto px-4 sm:px-6 md:px-10 lg:px-12 py-16 sm:py-22 md:py-24">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-y-8 lg:gap-x-12 items-end">
              <div className="lg:col-span-7">
                <p className="text-[13px] font-medium text-[#93C5FD] mb-3.5">Ready when you are</p>
                <h2 className="font-display font-semibold tracking-[-0.03em] text-white text-[clamp(2rem,3.8vw,3.3rem)] leading-[1.06] text-balance">
                  Move from one-off prompts to a managed board.
                </h2>
                <p className="mt-4 text-[15.5px] leading-[1.65] tracking-[0.01em] text-[#D1D5DB] max-w-[48ch]">
                  Sign in with Google to open your private Dispatch workspace. Elena and her four
                  specialists are ready for your first brief.
                </p>
              </div>

              <div className="lg:col-span-5 lg:flex lg:flex-col lg:items-end">
                <button
                  type="button"
                  disabled={!isSignedIn && signingIn}
                  onClick={onSignIn}
                  className="inline-flex items-center justify-center gap-2 min-h-[46px] px-6 py-3 text-[14.5px] font-medium text-[#111318] bg-white hover:bg-[#F3F4F6] active:scale-[0.99] rounded-sm transition-[background-color,transform] duration-150 disabled:opacity-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  <span>{primaryActionLabel}</span>
                  <ArrowUpRight className="w-4 h-4 shrink-0" aria-hidden="true" />
                </button>
                <p className="mt-3 text-[12.5px] tracking-[0.01em] text-[#9CA3AF]">
                  Google Sign-In · Private per-user Firestore workspace
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* QUIET EDITORIAL FOOTER */}
      <footer className="bg-white border-t border-[#E2E5E9]">
        <div className="max-w-[1380px] mx-auto px-4 sm:px-6 md:px-10 lg:px-12 py-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-[#4B5563]">
            <a
              href="#top"
              className="font-display text-[15px] font-bold tracking-[-0.03em] text-[#111318] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8] rounded-xs"
            >
              Dispatch
            </a>
            <span aria-hidden="true" className="text-[#D1D5DB]">
              ·
            </span>
            <span>Agent Operations Board</span>
            <span aria-hidden="true" className="text-[#D1D5DB]">
              ·
            </span>
            <span>© 2026 Dispatch</span>
          </div>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px] font-medium text-[#4B5563]">
            <a
              href="#model"
              className="hover:text-[#111318] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8] rounded-xs"
            >
              Model
            </a>
            <a
              href="#team"
              className="hover:text-[#111318] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8] rounded-xs"
            >
              Team
            </a>
            <a
              href="#capabilities"
              className="hover:text-[#111318] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8] rounded-xs"
            >
              Capabilities
            </a>
            <a
              href="#safeguards"
              className="hover:text-[#111318] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8] rounded-xs"
            >
              Safeguards
            </a>
            <button
              type="button"
              disabled={!isSignedIn && signingIn}
              onClick={onSignIn}
              className="text-[#1D4ED8] hover:text-[#1E40AF] transition-colors duration-150 disabled:opacity-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8] rounded-xs"
            >
              {navActionLabel}
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
