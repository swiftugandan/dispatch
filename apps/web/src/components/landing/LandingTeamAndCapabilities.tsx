import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import craftDetailImage from '../../assets/images/dispatch_craft_detail_1797842707777.jpg';
import { ACTOR_PORTRAITS } from '../../lib/actors';
import { ACTOR_ROSTER, WORKER_IDS, type WorkerActorId } from '@dispatch/contracts';
import { CAPABILITIES, EASE_STUDIO, TECH_SPECS, WORKER_DETAILS } from './landingData';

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

interface LandingTeamAndCapabilitiesProps {
  prefersReducedMotion: boolean;
}

export function LandingTeamAndCapabilities({
  prefersReducedMotion,
}: LandingTeamAndCapabilitiesProps) {
  const [selectedWorker, setSelectedWorker] = useState<WorkerActorId | null>(null);
  const elena = ACTOR_ROSTER.elena;

  const revealInitial = prefersReducedMotion ? { opacity: 1, y: 0 } : { opacity: 0, y: 14 };
  const revealAnimate = { opacity: 1, y: 0 };
  const revealTransition = (delay = 0) =>
    prefersReducedMotion ? { duration: 0 } : { duration: 0.45, delay, ease: EASE_STUDIO };

  return (
    <>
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
                  {elena.specialty} She reads the entire board before replying, converts open-ended
                  requests into structured cards, steers specialists mid-run when requirements
                  shift, and audits deliverables before closing them out.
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
                    <p className="mt-1 text-[12.5px] leading-[1.45] text-[#4B5563]">{item.detail}</p>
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
                          initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, height: 0 }}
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
                Dispatch pairs stateful actor orchestration with real compute, live web sources, and
                governed external MCP integrations—without leaking secrets or losing track of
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
    </>
  );
}
