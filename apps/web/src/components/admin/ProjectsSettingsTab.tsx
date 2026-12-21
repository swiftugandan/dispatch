import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowLeft, ExternalLink, FileText, GitCommitHorizontal, Plus } from 'lucide-react';
import type {
  FileVersionsDTO,
  LandMode,
  ProjectCommitDTO,
  ProjectDTO,
  ProjectKind,
  ProjectTreeEntryDTO,
} from '@dispatch/contracts';
import { useWorkspaceData } from '../../contexts/WorkspaceDataContext';
import {
  createProject,
  fetchProjectFile,
  fetchProjectHistory,
  fetchProjectTree,
  updateProject,
} from '../../lib/projectsApi';
import { ErrorBoundary } from '../ErrorBoundary';
import { MarkdownView } from '../MarkdownView';
import { LAND_MODE_LABEL, PROJECT_KIND_LABEL } from '../../lib/projectLabels';
import { Select, type SelectOption } from '../Select';

const KIND_OPTIONS: SelectOption<ProjectKind>[] = [
  { value: 'general', label: 'General', description: 'Mixed work' },
  { value: 'writing', label: 'Writing', description: 'Books, articles, documentation' },
  { value: 'research', label: 'Research', description: 'Notes, sources and findings' },
  { value: 'code', label: 'Code', description: 'Software with tests and CI' },
];

const LAND_OPTIONS: Array<{ value: LandMode; label: string; description: string }> = [
  {
    value: 'on_ready',
    label: 'Land when ready',
    description: "Work lands as soon as Elena approves it and every required check passes.",
  },
  {
    value: 'on_approval',
    label: 'Wait for me',
    description: 'Elena reviews first, then the change waits for your approval before it lands.',
  },
];

export function ProjectsSettingsTab() {
  const { projects, refreshBoard } = useWorkspaceData();
  const [openId, setOpenId] = useState<string | null>(null);
  const open = projects.find((p) => p.id === openId) ?? null;

  if (open) {
    return <ProjectDetail project={open} onBack={() => setOpenId(null)} onSaved={() => void refreshBoard()} />;
  }
  return <ProjectList projects={projects} onOpen={setOpenId} onCreated={() => void refreshBoard()} />;
}

function ProjectList({
  projects,
  onOpen,
  onCreated,
}: {
  projects: ProjectDTO[];
  onOpen: (id: string) => void;
  onCreated: () => void;
}) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<ProjectKind>('general');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await createProject({ name: name.trim(), kind });
      setCreating(false);
      setName('');
      setKind('general');
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the project.');
    } finally {
      setBusy(false);
    }
  };

  const host = projects[0]?.host === 'github' ? 'GitHub' : 'Forgejo';

  return (
    <div>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="font-display text-[16px] font-semibold text-[#111318]">Projects</h3>
          <p className="mt-1 text-[13px] text-[#6B7280] max-w-[56ch]">
            Each project is a git repository on {host}. Specialists work on their own branch and their
            work lands through a pull request, so several can work on one project at once.
          </p>
        </div>
        {!creating && (
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium text-white bg-[#111318] hover:bg-[#2B303A] rounded-sm transition-colors cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            New project
          </button>
        )}
      </div>

      {creating && (
        <form onSubmit={submit} className="mt-5 p-4 border border-[#E2E5E9] bg-[#F8F9FA] space-y-3">
          <div className="grid sm:grid-cols-[1fr_200px] gap-3">
            <div>
              <label htmlFor="project-name" className="block text-[12.5px] font-medium text-[#374151] mb-1">
                Name
              </label>
              <input
                id="project-name"
                autoFocus
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="The lighthouse novel"
                className="w-full h-11 sm:h-[42px] px-3 text-[16px] sm:text-[13.5px] bg-white border border-[#D1D5DB] rounded-md focus:outline-none focus:border-[#111318]"
              />
            </div>
            <div>
              <span className="block text-[12.5px] font-medium text-[#374151] mb-1">Kind</span>
              <Select<ProjectKind> value={kind} options={KIND_OPTIONS} onChange={setKind} ariaLabel="Project kind" />
            </div>
          </div>
          {error && <p className="text-[12.5px] text-[#B91C1C]">{error}</p>}
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setCreating(false)}
              className="px-3 py-1.5 text-[12.5px] text-[#6B7280] hover:text-[#111318] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || !name.trim()}
              className="px-3.5 py-1.5 text-[12.5px] font-medium text-white bg-[#111318] hover:bg-[#2B303A] rounded-sm disabled:opacity-50 cursor-pointer"
            >
              {busy ? 'Creating…' : 'Create project'}
            </button>
          </div>
        </form>
      )}

      <div className="mt-5 border border-[#E2E5E9] divide-y divide-[#E2E5E9]">
        {projects.length === 0 && (
          <p className="p-4 text-[13px] text-[#6B7280]">
            No projects yet. The first one is created when a specialist starts work.
          </p>
        )}
        {projects.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => onOpen(p.id)}
            className="w-full flex items-center justify-between gap-4 px-4 py-3 text-left hover:bg-[#F8F9FA] transition-colors cursor-pointer"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-[14px] font-medium text-[#111318] truncate">{p.name}</span>
                {p.isDefault && (
                  <span className="px-1.5 py-0.5 text-[10.5px] font-medium text-[#475569] bg-[#F1F5F9] rounded-sm">Default</span>
                )}
              </div>
              <div className="mt-0.5 text-[12px] text-[#6B7280] truncate">
                {PROJECT_KIND_LABEL[p.kind]} · <span className="font-mono">{p.repo}</span> · {LAND_MODE_LABEL[p.landMode]}
              </div>
            </div>
            <span className="text-[12.5px] text-[#1D4ED8] shrink-0">Open →</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function ProjectDetail({ project, onBack, onSaved }: { project: ProjectDTO; onBack: () => void; onSaved: () => void }) {
  const [name, setName] = useState(project.name);
  const [kind, setKind] = useState<ProjectKind>(project.kind);
  const [landMode, setLandMode] = useState<LandMode>(project.landMode);
  const [checks, setChecks] = useState(project.requiredChecks.join(', '));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [view, setView] = useState<'files' | 'history'>('files');

  const parsedChecks = useMemo(
    () => Array.from(new Set(checks.split(',').map((c) => c.trim()).filter(Boolean))),
    [checks],
  );
  const dirty =
    name.trim() !== project.name ||
    kind !== project.kind ||
    landMode !== project.landMode ||
    parsedChecks.join('\n') !== project.requiredChecks.join('\n');

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      await updateProject(project.id, { name: name.trim(), kind, landMode, requiredChecks: parsedChecks });
      setMessage({ ok: true, text: 'Saved.' });
      onSaved();
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : 'Could not save.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-[12.5px] text-[#6B7280] hover:text-[#111318] cursor-pointer"
      >
        <ArrowLeft className="w-3.5 h-3.5" />
        All projects
      </button>
      <div className="mt-3 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="font-display text-[16px] font-semibold text-[#111318] truncate">{project.name}</h3>
          <p className="mt-1 text-[12.5px] text-[#6B7280] font-mono truncate">{project.repo}</p>
        </div>
        <a
          href={project.webUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium text-[#374151] border border-[#D1D5DB] hover:border-[#111318] rounded-sm transition-colors whitespace-nowrap"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          Open repository
        </a>
      </div>

      <form onSubmit={save} className="mt-5 space-y-5">
        <div className="grid sm:grid-cols-[1fr_200px] gap-3">
          <div>
            <label htmlFor="edit-project-name" className="block text-[12.5px] font-medium text-[#374151] mb-1">
              Name
            </label>
            <input
              id="edit-project-name"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full h-11 sm:h-[42px] px-3 text-[16px] sm:text-[13.5px] bg-white border border-[#D1D5DB] rounded-md focus:outline-none focus:border-[#111318]"
            />
          </div>
          <div>
            <span className="block text-[12.5px] font-medium text-[#374151] mb-1">Kind</span>
            <Select<ProjectKind> value={kind} options={KIND_OPTIONS} onChange={setKind} ariaLabel="Project kind" />
          </div>
        </div>

        <fieldset>
          <legend className="text-[12.5px] font-medium text-[#374151] mb-2">When work lands</legend>
          <div className="grid sm:grid-cols-2 gap-2">
            {LAND_OPTIONS.map((opt) => (
              <label
                key={opt.value}
                className={`flex items-start gap-2.5 p-3 border cursor-pointer transition-colors ${
                  landMode === opt.value ? 'border-[#111318] bg-white' : 'border-[#E2E5E9] bg-[#F8F9FA] hover:border-[#9CA3AF]'
                }`}
              >
                <input
                  type="radio"
                  name="land-mode"
                  value={opt.value}
                  checked={landMode === opt.value}
                  onChange={() => setLandMode(opt.value)}
                  className="mt-0.5 accent-[#111318]"
                />
                <span>
                  <span className="block text-[13px] font-medium text-[#111318]">{opt.label}</span>
                  <span className="block mt-0.5 text-[12px] leading-relaxed text-[#6B7280]">{opt.description}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <p className="text-[13px] text-[#111318] bg-[#F8F9FA] border border-[#E2E5E9] px-3.5 py-2.5">
          {effectiveGate(landMode, parsedChecks)}
        </p>

        <div>
          <label htmlFor="edit-project-checks" className="block text-[12.5px] font-medium text-[#374151] mb-1">
            Required checks
          </label>
          <input
            id="edit-project-checks"
            value={checks}
            onChange={(e) => setChecks(e.target.value)}
            placeholder="ci/test, ci/lint"
            className="w-full h-11 sm:h-[42px] px-3 font-mono text-[16px] sm:text-[12.5px] bg-white border border-[#D1D5DB] rounded-md focus:outline-none focus:border-[#111318]"
          />
          <p className="mt-1 text-[12px] text-[#6B7280]">
            CI status names that must pass before a change lands, separated by commas. Elena&apos;s review
            is always required.
          </p>
        </div>

        <div className="flex items-center justify-end gap-3">
          {message && <span className={`text-[12.5px] ${message.ok ? 'text-[#15803D]' : 'text-[#B91C1C]'}`}>{message.text}</span>}
          <button
            type="submit"
            disabled={saving || !dirty || !name.trim()}
            className="px-3.5 py-1.5 text-[12.5px] font-medium text-white bg-[#111318] hover:bg-[#2B303A] rounded-sm disabled:opacity-40 cursor-pointer"
          >
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </form>

      <div className="mt-6 pt-5 border-t border-[#E2E5E9]">
        <div role="tablist" aria-label="Project contents" className="flex items-center gap-5 border-b border-[#E2E5E9]">
          {(['files', 'history'] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              onClick={() => setView(v)}
              className={`pb-2 text-[13px] font-medium border-b-2 -mb-px capitalize cursor-pointer ${
                view === v ? 'border-[#111318] text-[#111318]' : 'border-transparent text-[#6B7280] hover:text-[#111318]'
              }`}
            >
              {v}
            </button>
          ))}
        </div>
        {view === 'files' ? <ProjectFiles project={project} /> : <ProjectHistory project={project} />}
      </div>
    </div>
  );
}

function ProjectFiles({ project }: { project: ProjectDTO }) {
  const [entries, setEntries] = useState<ProjectTreeEntryDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [file, setFile] = useState<FileVersionsDTO | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchProjectTree(project.id)
      .then((rows) => {
        if (!cancelled) setEntries(rows.filter((r) => r.type === 'blob'));
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not list the files.');
      });
    return () => {
      cancelled = true;
    };
  }, [project.id]);

  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    setFile(null);
    fetchProjectFile(project.id, selected)
      .then((f) => {
        if (!cancelled) setFile(f);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not open the file.');
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, selected]);

  if (error) return <p className="mt-4 text-[13px] text-[#B91C1C]">{error}</p>;
  if (!entries) return <p className="mt-4 text-[13px] text-[#6B7280]">Loading files…</p>;
  if (entries.length === 0) return <p className="mt-4 text-[13px] text-[#6B7280]">This project has no files yet.</p>;

  return (
    <div className="mt-4 grid md:grid-cols-[220px_1fr] gap-4">
      <ul className="border border-[#E2E5E9] max-h-[360px] overflow-y-auto divide-y divide-[#F1F3F5]">
        {entries.map((e) => {
          const depth = e.path.split('/').length - 1;
          const active = e.path === selected;
          return (
            <li key={e.path}>
              <button
                type="button"
                onClick={() => setSelected(e.path)}
                aria-pressed={active}
                title={e.path}
                style={{ paddingLeft: 10 + depth * 12 }}
                className={`w-full flex items-center gap-1.5 pr-2 py-1.5 text-left text-[12.5px] cursor-pointer ${
                  active ? 'bg-[#F0F4FF] text-[#111318]' : 'text-[#374151] hover:bg-[#F8F9FA]'
                }`}
              >
                <FileText className="w-3 h-3 text-[#9CA3AF] shrink-0" />
                <span className="truncate font-mono">{depth > 0 ? e.path.split('/').pop() : e.path}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="border border-[#E2E5E9] min-h-[200px] max-h-[360px] overflow-auto">
        {!selected ? (
          <p className="p-4 text-[13px] text-[#6B7280]">Choose a file to read it.</p>
        ) : !file ? (
          <p className="p-4 text-[13px] text-[#6B7280]">Loading…</p>
        ) : file.binary || file.tooLarge ? (
          <p className="p-4 text-[13px] text-[#6B7280]">
            {file.binary ? 'Binary file.' : 'This file is too large to show here.'} Open the repository to see it.
          </p>
        ) : /\.(md|markdown|mdx)$/i.test(file.path) ? (
          <div className="p-4">
            <ErrorBoundary>
              <MarkdownView content={file.after ?? ''} />
            </ErrorBoundary>
          </div>
        ) : (
          <pre className="p-4 text-[12px] leading-relaxed font-mono text-[#1E293B] whitespace-pre">{file.after}</pre>
        )}
      </div>
    </div>
  );
}

function ProjectHistory({ project }: { project: ProjectDTO }) {
  const [commits, setCommits] = useState<ProjectCommitDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchProjectHistory(project.id)
      .then((rows) => {
        if (!cancelled) setCommits(rows);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load the history.');
      });
    return () => {
      cancelled = true;
    };
  }, [project.id]);

  if (error) return <p className="mt-4 text-[13px] text-[#B91C1C]">{error}</p>;
  if (!commits) return <p className="mt-4 text-[13px] text-[#6B7280]">Loading history…</p>;

  return (
    <ol className="mt-4 border border-[#E2E5E9] divide-y divide-[#F1F3F5] max-h-[360px] overflow-y-auto">
      {commits.map((c) => (
        <li key={c.sha} className="px-3.5 py-2.5 flex items-start gap-2.5">
          <GitCommitHorizontal className="w-3.5 h-3.5 text-[#9CA3AF] mt-0.5 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] text-[#111318] truncate">{c.message.split('\n')[0]}</p>
            <p className="mt-0.5 text-[11.5px] text-[#6B7280] tabular-nums">
              <span className="font-mono">{c.sha.slice(0, 8)}</span> · {c.author} · {formatWhen(c.date)}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** The landing rule in one sentence, as the owner would say it. */
function effectiveGate(landMode: LandMode, checks: string[]): string {
  const ci =
    checks.length === 0
      ? ''
      : checks.length === 1
        ? ` once the ${checks[0]} check passes`
        : ` once all ${checks.length} checks pass`;
  return landMode === 'on_ready'
    ? `A change lands as soon as Elena approves it${ci}.`
    : `Elena reviews each change first. It lands when you approve it${ci}.`;
}

function formatWhen(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
