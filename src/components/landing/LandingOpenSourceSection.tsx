import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import {
  EASE_STUDIO,
  getConfiguredRepoUrl,
  getRepoPathUrl,
  MIT_LICENSE_TEXT,
  QUICKSTART_SNIPPETS,
  REPO_LAYERS,
  REPO_METADATA,
  REPO_SLUG,
  type QuickstartMode,
  type RepoLayerId,
} from './landingData';

interface LandingOpenSourceSectionProps {
  prefersReducedMotion: boolean;
}

const LAYER_ORDER: RepoLayerId[] = ['server', 'frontend', 'security'];
const QUICKSTART_ORDER: QuickstartMode[] = ['dev', 'verify'];

export function LandingOpenSourceSection({
  prefersReducedMotion,
}: LandingOpenSourceSectionProps) {
  const [activeLayer, setActiveLayer] = useState<RepoLayerId>('server');
  const [quickstartMode, setQuickstartMode] = useState<QuickstartMode>('dev');
  const [copiedMode, setCopiedMode] = useState<QuickstartMode | null>(null);
  const [licenseOpen, setLicenseOpen] = useState(false);

  const repoUrl = getConfiguredRepoUrl();
  const currentLayer = REPO_LAYERS[activeLayer];
  const currentSnippet = QUICKSTART_SNIPPETS[quickstartMode];

  const handleCopyCommands = async () => {
    const text = currentSnippet.commands.join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMode(quickstartMode);
      window.setTimeout(() => {
        setCopiedMode((prev) => (prev === quickstartMode ? null : prev));
      }, 2000);
    } catch {
      setCopiedMode(null);
    }
  };

  return (
    <section
      id="open-source"
      className="scroll-mt-20 bg-white border-t border-[#E2E5E9] py-16 sm:py-24 md:py-28"
    >
      <div className="max-w-[1380px] mx-auto px-4 sm:px-6 md:px-10 lg:px-12">
        {/* Asymmetric editorial section header */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-y-6 lg:gap-x-12 items-end">
          <div className="lg:col-span-7">
            <p className="text-[13px] font-medium text-[#1D4ED8] mb-3">
              Open source · MIT License · {REPO_SLUG}
            </p>
            <h2 className="font-display font-semibold tracking-[-0.03em] text-[#111318] text-[clamp(1.85rem,3.2vw,2.85rem)] leading-[1.08] text-balance">
              Inspect every route, guardrail, and prompt.
            </h2>
          </div>

          <div className="lg:col-span-5">
            <p className="text-[15px] leading-[1.6] text-[#4B5563] max-w-[44ch]">
              Dispatch is fully open source and runs 100% locally via Docker Compose. Audit the
              Temporal workflows, unkernel sandbox, MCP OAuth and schema-pinning layer, and
              PostgreSQL persistence—or deploy the same OCI image to any cloud.
            </p>

            <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-3">
              <a
                href={repoUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 min-h-[40px] text-[13.5px] font-medium text-[#1D4ED8] border-b border-[#BFDBFE] hover:border-[#1D4ED8] transition-colors duration-150 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8]"
              >
                <span>View on GitHub</span>
                <ArrowUpRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              </a>

              <a
                href={`${repoUrl}/issues`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 min-h-[40px] text-[13.5px] font-medium text-[#4B5563] hover:text-[#111318] border-b border-transparent hover:border-[#111318] transition-colors duration-150 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8]"
              >
                <span>Issues</span>
                <ArrowUpRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              </a>

              <button
                type="button"
                aria-expanded={licenseOpen}
                onClick={() => setLicenseOpen((prev) => !prev)}
                className="inline-flex items-center min-h-[40px] text-[13.5px] font-medium text-[#111318] border-b border-[#D1D5DB] hover:border-[#111318] transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8]"
              >
                {licenseOpen ? 'Hide MIT License' : 'Read MIT License'}
              </button>
            </div>
          </div>
        </div>

        {/* Expandable MIT License text */}
        <AnimatePresence initial={false}>
          {licenseOpen && (
            <motion.div
              initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
              transition={{ duration: prefersReducedMotion ? 0 : 0.2, ease: EASE_STUDIO }}
              className="overflow-hidden"
            >
              <div className="mt-8 border border-[#E2E5E9] bg-[#F8F9FA] rounded-sm p-5 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-4 pb-3 border-b border-[#E2E5E9]">
                  <a
                    href={getRepoPathUrl(repoUrl, 'LICENSE')}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-mono text-[12px] font-medium text-[#111318] hover:text-[#1D4ED8] transition-colors duration-150"
                  >
                    <span>LICENSE</span>
                    <ArrowUpRight className="w-3 h-3 shrink-0" aria-hidden="true" />
                  </a>
                  <p className="text-[12px] text-[#4B5563]">
                    Commercial use · Modification · Distribution · Private use
                  </p>
                </div>
                <pre className="mt-4 whitespace-pre-wrap font-mono text-[12px] leading-[1.65] text-[#374151]">
                  {MIT_LICENSE_TEXT}
                </pre>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Main Architectural Repository Surface */}
        <div className="mt-10 sm:mt-14 border border-[#E2E5E9] rounded-sm overflow-hidden bg-white grid grid-cols-1 lg:grid-cols-12 items-stretch">
          {/* Left: Interactive Codebase Architecture Explorer */}
          <div className="lg:col-span-7 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-[#E2E5E9]">
            <div>
              <div className="px-5 sm:px-6 py-4 bg-[#F8F9FA] border-b border-[#E2E5E9] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <h3 className="font-display text-[15px] font-semibold tracking-[-0.015em] text-[#111318]">
                    Repository architecture
                  </h3>
                  <p className="mt-0.5 text-[12.5px] text-[#4B5563]">
                    Select a layer and open any module directly on GitHub
                  </p>
                </div>

                <div
                  role="tablist"
                  aria-label="Repository layer selector"
                  className="inline-flex items-center gap-1 p-1 bg-[#EAECEF] rounded-sm self-start sm:self-auto"
                >
                  {LAYER_ORDER.map((layerId) => {
                    const isSelected = activeLayer === layerId;
                    return (
                      <button
                        key={layerId}
                        type="button"
                        role="tab"
                        aria-selected={isSelected}
                        onClick={() => setActiveLayer(layerId)}
                        className={`px-2.5 py-1.5 text-[12px] font-medium rounded-xs transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] ${
                          isSelected
                            ? 'bg-white text-[#111318] shadow-xs'
                            : 'text-[#4B5563] hover:text-[#111318]'
                        }`}
                      >
                        {REPO_LAYERS[layerId].label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="px-5 sm:px-6 py-3.5 border-b border-[#F1F5F9] bg-white">
                <p className="text-[13.5px] leading-[1.55] text-[#4B5563]">
                  {currentLayer.summary}
                </p>
              </div>

              <ul className="divide-y divide-[#F1F5F9]">
                {currentLayer.entries.map((entry) => (
                  <li
                    key={entry.path}
                    className="px-5 sm:px-6 py-4 grid grid-cols-1 sm:grid-cols-12 gap-1.5 sm:gap-4 items-baseline"
                  >
                    <a
                      href={getRepoPathUrl(repoUrl, entry.repoPath, entry.isDir)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="sm:col-span-5 inline-flex items-center gap-1 font-mono text-[12.5px] font-medium text-[#111318] hover:text-[#1D4ED8] transition-colors duration-150 break-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] rounded-xs"
                    >
                      <span>{entry.path}</span>
                      <ArrowUpRight className="w-3 h-3 shrink-0 text-[#6B7280]" aria-hidden="true" />
                    </a>
                    <span className="sm:col-span-7 text-[13.5px] leading-[1.55] text-[#4B5563]">
                      {entry.role}
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="px-5 sm:px-6 py-3.5 bg-[#FAFBFD] border-t border-[#E2E5E9] flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#4B5563]">
              <span>TypeScript strict mode · Native Node 22 strip-types support</span>
              <a
                href={repoUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-mono text-[#111318] hover:text-[#1D4ED8] transition-colors duration-150"
              >
                <span>github.com/{REPO_SLUG}</span>
                <ArrowUpRight className="w-3 h-3 shrink-0" aria-hidden="true" />
              </a>
            </div>
          </div>

          {/* Right: Repository Metadata & Self-Host Quickstart */}
          <div className="lg:col-span-5 bg-[#FAFBFD] flex flex-col justify-between">
            <div className="p-5 sm:p-6">
              <h3 className="font-display text-[15px] font-semibold tracking-[-0.015em] text-[#111318]">
                Repository details
              </h3>
              <p className="mt-1 text-[13px] leading-[1.5] text-[#4B5563]">
                Self-contained Node.js and React repository with strict owner-scoped data rules.
              </p>

              <dl className="mt-5 border-t border-[#E2E5E9] divide-y divide-[#EAECEF]">
                <div className="py-3 flex items-baseline justify-between gap-4 text-[13px]">
                  <dt className="text-[#4B5563] shrink-0">Repository</dt>
                  <dd className="text-right">
                    <a
                      href={repoUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-[12.5px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] transition-colors duration-150"
                    >
                      <span>{REPO_SLUG}</span>
                      <ArrowUpRight className="w-3 h-3 shrink-0" aria-hidden="true" />
                    </a>
                  </dd>
                </div>

                {REPO_METADATA.map((item) => (
                  <div
                    key={item.label}
                    className="py-3 flex items-baseline justify-between gap-4 text-[13px]"
                  >
                    <dt className="text-[#4B5563] shrink-0">{item.label}</dt>
                    <dd className="font-medium text-[#111318] text-right tabular-nums">
                      {item.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>

            {/* Self-hosting commands */}
            <div className="p-5 sm:p-6 border-t border-[#E2E5E9] bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  role="tablist"
                  aria-label="Quickstart commands"
                  className="inline-flex items-center gap-1 p-1 bg-[#F1F5F9] rounded-sm"
                >
                  {QUICKSTART_ORDER.map((mode) => {
                    const isSelected = quickstartMode === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        role="tab"
                        aria-selected={isSelected}
                        onClick={() => setQuickstartMode(mode)}
                        className={`px-2.5 py-1 text-[12px] font-medium rounded-xs transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] ${
                          isSelected
                            ? 'bg-white text-[#111318] shadow-xs'
                            : 'text-[#4B5563] hover:text-[#111318]'
                        }`}
                      >
                        {QUICKSTART_SNIPPETS[mode].label}
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() => void handleCopyCommands()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium text-[#374151] hover:text-[#111318] border border-[#E2E5E9] hover:border-[#CBD5E1] rounded-xs transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                >
                  {copiedMode === quickstartMode ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[#1D4ED8]" aria-hidden="true" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Copy commands</span>
                    </>
                  )}
                </button>
              </div>

              <div className="mt-3.5 bg-[#111318] text-[#F3F4F6] rounded-sm p-4 font-mono text-[12px] leading-[1.7] overflow-x-auto">
                {currentSnippet.commands.map((cmd) => (
                  <div key={cmd} className="whitespace-pre">
                    <span className="text-[#9CA3AF] select-none">$ </span>
                    <span>{cmd}</span>
                  </div>
                ))}
              </div>

              <p className="mt-3 text-[12px] leading-[1.5] text-[#4B5563]">{currentSnippet.note}</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
