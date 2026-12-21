import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { ProjectLimitsDTO } from '@dispatch/contracts';
import { GitRunner, schemeOf, type GitAuth } from './gitRunner.js';

export const WIP_REF_PREFIX = 'refs/dispatch/wip';

export function wipRef(taskId: string, attempt: string): string {
  return `${WIP_REF_PREFIX}/${taskId}/${attempt.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

export function taskBranchName(taskCode: string): string {
  return `dispatch/${taskCode.replace(/[^A-Za-z0-9._-]/g, '-')}`;
}

export class ChangeLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChangeLimitError';
  }
}

export interface ChangedPath {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
}

export interface CheckpointResult {
  /** The new commit, or null when nothing changed since the last checkpoint. */
  sha: string | null;
  /** Every path that differs from the task's base. */
  changedPaths: string[];
}

const CONFLICT_START = /^<{7}(?: |$)/m;
const CONFLICT_END = /^>{7}(?: |$)/m;

/**
 * One task's git checkout for the length of one activity.
 *
 * The git directory lives in a private scratch folder; the working tree is a separate folder that
 * a sandbox can be pointed at. Nothing here survives the activity: durable state is the remote
 * and the database.
 */
export class TaskWorkspace {
  private constructor(
    readonly root: string,
    readonly workDir: string,
    readonly git: GitRunner,
    readonly remoteUrl: string,
  ) {}

  /**
   * Creates the scratch folders and fetches what a task needs: the default branch, the task
   * branch if it exists, and the task's checkpoint refs.
   */
  static async open(opts: {
    scratchDir: string;
    remoteUrl: string;
    auth: GitAuth | null;
    defaultBranch: string;
    branch: string | null;
    /** Other branches the task reads, such as the branch of a task it builds on. */
    extraBranches?: string[];
    taskId: string;
    author?: { name: string; email: string };
  }): Promise<TaskWorkspace> {
    const root = fs.mkdtempSync(path.join(opts.scratchDir, 'dispatch-ws-'));
    const gitDir = path.join(root, 'repo.git');
    const workDir = path.join(root, 'tree');
    const home = path.join(root, 'home');
    fs.mkdirSync(workDir, { mode: 0o700 });
    fs.mkdirSync(home, { mode: 0o700 });
    const git = new GitRunner({
      gitDir,
      workTree: workDir,
      homeDir: home,
      auth: opts.auth,
      allowedScheme: schemeOf(opts.remoteUrl),
      author: opts.author,
    });
    const ws = new TaskWorkspace(root, workDir, git, opts.remoteUrl);
    try {
      await git.run(['init', '--quiet']);
      await git.run(['remote', 'add', 'origin', opts.remoteUrl]);
      const refspecs = [
        `+refs/heads/${opts.defaultBranch}:refs/remotes/origin/${opts.defaultBranch}`,
        `+${WIP_REF_PREFIX}/${opts.taskId}/*:refs/remotes/wip/*`,
      ];
      for (const branch of [opts.branch, ...(opts.extraBranches ?? [])]) {
        if (branch) refspecs.push(`+refs/heads/${branch}:refs/remotes/origin/${branch}`);
      }
      await ws.fetchRefspecs(refspecs);
      return ws;
    } catch (err) {
      ws.dispose();
      throw err;
    }
  }

  private async fetchRefspecs(refspecs: string[]): Promise<void> {
    // A refspec whose source does not exist yet (a new task branch, no checkpoints) is not an
    // error for us, so fetch them one at a time and tolerate "couldn't find remote ref".
    for (const spec of refspecs) {
      try {
        await this.git.run(['fetch', '--quiet', '--no-tags', '--filter=blob:none', 'origin', spec]);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (/couldn't find remote ref|no matching remote head|not our ref/i.test(message)) continue;
        throw err;
      }
    }
  }

  async revParse(ref: string): Promise<string | null> {
    try {
      return (await this.git.run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim() || null;
    } catch {
      return null;
    }
  }

  async defaultHead(defaultBranch: string): Promise<string> {
    const sha = await this.revParse(`refs/remotes/origin/${defaultBranch}`);
    if (!sha) throw new Error(`The project has no ${defaultBranch} branch yet.`);
    return sha;
  }

  /** Makes the working tree and index exactly `sha`. */
  async checkout(sha: string): Promise<void> {
    await this.git.run(['read-tree', '--reset', '-u', sha]);
    await this.git.run(['update-ref', '--no-deref', 'HEAD', sha]);
    await this.git.run(['clean', '-fdx', '--quiet']);
  }

  async headSha(): Promise<string> {
    return (await this.git.run(['rev-parse', 'HEAD'])).trim();
  }

  /** Paths that differ between `base` and the working tree, including uncommitted ones. */
  async changedSince(base: string): Promise<ChangedPath[]> {
    await this.git.run(['add', '--all']);
    const out = await this.git.run(['diff', '--cached', '--name-status', '--no-renames', base]);
    return parseNameStatus(out);
  }

  /** Paths that differ between two commits. */
  async changedBetween(base: string, head: string): Promise<ChangedPath[]> {
    return parseNameStatus(await this.git.run(['diff', '--name-status', '--no-renames', base, head]));
  }

  /** The newest commit both `a` and `b` contain. */
  async mergeBase(a: string, b: string): Promise<string | null> {
    try {
      return (await this.git.run(['merge-base', a, b])).trim() || null;
    } catch {
      return null;
    }
  }

  /**
   * Commits the working tree on top of HEAD, after enforcing the project's limits against `base`.
   * Symbolic links and nested repositories are refused, since they could point outside the tree.
   */
  async checkpoint(opts: {
    base: string;
    message: string;
    author: { name: string; email: string };
    limits: ProjectLimitsDTO;
  }): Promise<CheckpointResult> {
    await this.git.run(['add', '--all']);
    const raw = await this.git.run(['diff', '--cached', '--raw', '--no-renames', 'HEAD']);
    for (const line of raw.split('\n')) {
      const match = /^:\d+ (\d+) \S+ \S+ \S+\t(.+)$/.exec(line);
      if (!match) continue;
      const [, newMode, filePath] = match;
      if (newMode === '120000' || newMode === '160000') {
        await this.git.run(['rm', '--cached', '--quiet', '-r', '--', filePath]).catch(() => undefined);
        fs.rmSync(path.join(this.workDir, filePath), { recursive: true, force: true });
      }
    }

    const changed = parseNameStatus(
      await this.git.run(['diff', '--cached', '--name-status', '--no-renames', opts.base]),
    );
    this.enforceLimits(changed, opts.limits);

    const pending = (await this.git.run(['diff', '--cached', '--name-only', 'HEAD'])).trim();
    if (!pending) return { sha: null, changedPaths: changed.map((c) => c.path) };

    await this.git.run([
      '-c',
      `user.name=${opts.author.name}`,
      '-c',
      `user.email=${opts.author.email}`,
      'commit',
      '--quiet',
      '--no-verify',
      '-m',
      opts.message,
    ]);
    return { sha: await this.headSha(), changedPaths: changed.map((c) => c.path) };
  }

  private enforceLimits(changed: ChangedPath[], limits: ProjectLimitsDTO): void {
    if (changed.length > limits.maxChangedFiles) {
      throw new ChangeLimitError(
        `This change touches ${changed.length} files; the project allows ${limits.maxChangedFiles}. Split the work into smaller tasks or ask Elena to raise the limit.`,
      );
    }
    let added = 0;
    for (const entry of changed) {
      if (entry.status === 'deleted') continue;
      const full = path.join(this.workDir, entry.path);
      const size = fs.existsSync(full) ? fs.statSync(full).size : 0;
      if (size > limits.maxFileBytes) {
        throw new ChangeLimitError(
          `${entry.path} is ${formatBytes(size)}; the project allows files up to ${formatBytes(limits.maxFileBytes)}.`,
        );
      }
      added += size;
    }
    if (added > limits.maxAddedBytes) {
      throw new ChangeLimitError(
        `This change adds ${formatBytes(added)}; the project allows ${formatBytes(limits.maxAddedBytes)} per task.`,
      );
    }
  }

  async push(sha: string, ref: string, opts: { force?: boolean; leaseSha?: string | null } = {}): Promise<void> {
    const args = ['push', '--quiet', '--no-verify', 'origin'];
    if (opts.leaseSha !== undefined) {
      args.push(`--force-with-lease=${ref}:${opts.leaseSha ?? ''}`);
    } else if (opts.force) {
      args.push('--force');
    }
    args.push(`${sha}:${ref}`);
    await this.git.run(args);
  }

  async deleteRemoteRef(ref: string): Promise<void> {
    await this.git.run(['push', '--quiet', '--no-verify', 'origin', `:${ref}`]).catch(() => undefined);
  }

  async listRemoteRefs(prefix: string): Promise<string[]> {
    const out = await this.git.run(['ls-remote', 'origin', `${prefix}/*`]);
    return out
      .split('\n')
      .map((line) => line.split('\t')[1])
      .filter((ref): ref is string => Boolean(ref));
  }

  /** Commits on `head` that are not on `base`, newest first, as `sha subject` pairs. */
  async commitsBetween(base: string, head: string, limit = 20): Promise<Array<{ sha: string; subject: string; author: string }>> {
    const out = await this.git.run(['log', `--max-count=${limit}`, '--format=%H%x09%an%x09%s', `${base}..${head}`]);
    return out
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [sha, author, ...subject] = line.split('\t');
        return { sha, author, subject: subject.join('\t') };
      });
  }

  /** Whether any merge commit lies between `from` (excluded) and `to`. */
  async hasMergesBetween(from: string, to: string): Promise<boolean> {
    return (await this.git.run(['rev-list', '--merges', '--max-count=1', `${from}..${to}`])).trim() !== '';
  }

  /**
   * One commit holding `head`'s files on top of `parent`, replacing the commits between them. It
   * carries `head`'s date, so the same inputs always give the same commit: publishing again after
   * an interruption finds the branch already there.
   */
  async squash(opts: {
    parent: string;
    head: string;
    message: string;
    author: { name: string; email: string };
  }): Promise<string> {
    const date = (await this.git.run(['show', '-s', '--format=%aI', opts.head])).trim();
    const sha = await this.git.run(['commit-tree', `${opts.head}^{tree}`, '-p', opts.parent, '-F', '-'], {
      input: opts.message,
      env: {
        GIT_AUTHOR_NAME: opts.author.name,
        GIT_AUTHOR_EMAIL: opts.author.email,
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_NAME: opts.author.name,
        GIT_COMMITTER_EMAIL: opts.author.email,
        GIT_COMMITTER_DATE: date,
      },
    });
    return sha.trim();
  }

  async isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    try {
      await this.git.run(['merge-base', '--is-ancestor', ancestor, descendant]);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Merges `theirs` into the checked-out commit. Conflicted files keep git's markers and the result
   * is committed anyway, so an agent can resolve it in its next turn.
   */
  async mergeWithMarkers(theirs: string, message: string, author: { name: string; email: string }): Promise<{
    sha: string;
    conflictedPaths: string[];
  }> {
    await this.git.run(
      ['-c', `user.name=${author.name}`, '-c', `user.email=${author.email}`, 'merge', '--no-ff', '--no-edit', '--quiet', '-m', message, theirs],
      { allowExitCodes: [1] },
    );
    const unmerged = (await this.git.run(['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean);
    if (unmerged.length === 0) {
      return { sha: await this.headSha(), conflictedPaths: [] };
    }
    await this.git.run(['add', '--all']);
    await this.git.run([
      '-c',
      `user.name=${author.name}`,
      '-c',
      `user.email=${author.email}`,
      'commit',
      '--quiet',
      '--no-verify',
      '-m',
      `${message}\n\nConflicts to resolve:\n${unmerged.map((p) => `- ${p}`).join('\n')}`,
    ]);
    return { sha: await this.headSha(), conflictedPaths: unmerged };
  }

  /** Text files among `paths` that still contain both ends of a conflict marker. */
  unresolvedConflicts(paths: string[]): string[] {
    const remaining: string[] = [];
    for (const rel of paths) {
      const full = path.join(this.workDir, rel);
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
      const text = fs.readFileSync(full, 'utf8');
      if (CONFLICT_START.test(text) && CONFLICT_END.test(text)) remaining.push(rel);
    }
    return remaining;
  }

  async statusText(): Promise<string> {
    await this.git.run(['add', '--all']);
    return this.git.run(['status', '--short', '--untracked-files=all']);
  }

  async diffText(base: string, maxBytes = 48 * 1024): Promise<string> {
    await this.git.run(['add', '--all']);
    const out = await this.git.run(['diff', '--cached', '--stat', '--patch', '--no-color', base]);
    return out.length > maxBytes ? `${out.slice(0, maxBytes)}\n… (diff truncated)` : out;
  }

  async logText(ref: string, limit = 15): Promise<string> {
    return this.git.run(['log', `--max-count=${limit}`, '--format=%h %an %ad%n  %s', '--date=short', ref]);
  }

  dispose(): void {
    fs.rmSync(this.root, { recursive: true, force: true });
  }
}

function parseNameStatus(out: string): ChangedPath[] {
  const result: ChangedPath[] = [];
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    const [code, ...rest] = line.split('\t');
    const filePath = rest[rest.length - 1];
    const status = code.startsWith('A')
      ? 'added'
      : code.startsWith('D')
        ? 'deleted'
        : code.startsWith('R')
          ? 'renamed'
          : 'modified';
    result.push({ path: filePath, status });
  }
  return result;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} bytes`;
}

export function attemptToken(runId: string, step: number, attempt: number): string {
  return `${runId}-${step}-${attempt}-${crypto.randomBytes(3).toString('hex')}`;
}
