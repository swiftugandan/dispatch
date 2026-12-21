import type { CodeHostKind } from '@dispatch/contracts';
import type { GitAuth } from './gitRunner.js';

/** A code host refused a request; `status` is the HTTP status it answered with. */
export class CodeHostError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'CodeHostError';
  }
}

/** Elena's review verdict is published as this commit status on every project. */
export const REVIEW_CONTEXT = 'dispatch/review';

export type CommitStatusState = 'pending' | 'success' | 'failure' | 'error';

export interface CommitStatus {
  context: string;
  state: CommitStatusState;
  description: string;
  targetUrl: string;
}

export interface PullRequestInfo {
  number: number;
  state: 'open' | 'merged' | 'closed';
  /** null while the host is still computing it. */
  mergeable: boolean | null;
  headSha: string;
  headBranch: string;
  /** The branch it merges into: the default branch, or the branch of a task it builds on. */
  baseBranch: string;
  mergeCommitSha: string | null;
  title: string;
}

export interface PullRequestComment {
  id: number;
  author: string;
  body: string;
  path?: string;
  line?: number;
}

export interface ChangedFile {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  previousPath?: string;
  /** Line counts, or null when the host does not report them. */
  additions: number | null;
  deletions: number | null;
}

export interface TreeEntry {
  path: string;
  type: 'blob' | 'tree';
  /** Object id: equal ids mean equal content. */
  sha: string;
  size: number;
}

export interface CommitInfo {
  sha: string;
  message: string;
  author: string;
  date: string;
}

/**
 * Everything Dispatch needs from a code host. Only implementations of this interface know a
 * vendor's API; the rest of Dispatch speaks in repositories, branches, pull requests and statuses.
 */
export interface CodeHost {
  readonly kind: CodeHostKind;
  /** The identity Dispatch acts as, so its own comments and commits can be told apart. */
  readonly botLogin: string;

  /** True when the host answers with the configured credentials. */
  ping(): Promise<boolean>;
  repoWebUrl(repo: string): string;
  pullRequestWebUrl(repo: string, number: number): string;

  /** Creates the repository with an initial commit if it does not exist. Returns `owner/name`. */
  ensureRepository(opts: { name: string; description: string; defaultBranch: string }): Promise<string>;
  /** Requires the given status contexts on the default branch and blocks direct pushes. */
  protectBranch(repo: string, branch: string, requiredContexts: string[]): Promise<void>;
  /** Registers the Dispatch webhook on the repository if it is not there yet. */
  ensureWebhook(repo: string, url: string, secret: string): Promise<void>;

  gitRemote(repo: string): Promise<{ url: string; auth: GitAuth | null }>;

  findOpenPullRequest(repo: string, head: string): Promise<PullRequestInfo | null>;
  openPullRequest(
    repo: string,
    opts: { head: string; base: string; title: string; body: string; draft: boolean },
  ): Promise<PullRequestInfo>;
  /** `base` retargets the pull request, as when the task it builds on has landed. */
  updatePullRequest(
    repo: string,
    number: number,
    opts: { title?: string; body?: string; draft?: boolean; base?: string },
  ): Promise<void>;
  getPullRequest(repo: string, number: number): Promise<PullRequestInfo | null>;
  /** Asks the host to merge once required checks pass. Returns `merged` if it merged at once. */
  enableAutoMerge(repo: string, number: number, headSha: string): Promise<'scheduled' | 'merged'>;
  /**
   * Merges now, if the head is still `headSha` and the branch protection is satisfied. Used once
   * every required check has passed: a host only acts on a scheduled merge when a status
   * changes, so a merge scheduled after the last status arrived would otherwise wait forever.
   */
  mergeNow(repo: string, number: number, headSha: string): Promise<'merged' | 'not_ready'>;
  cancelAutoMerge(repo: string, number: number): Promise<void>;
  closePullRequest(repo: string, number: number): Promise<void>;
  listComments(repo: string, number: number): Promise<PullRequestComment[]>;
  comment(repo: string, number: number, body: string): Promise<void>;

  setStatus(repo: string, sha: string, status: Omit<CommitStatus, 'targetUrl'> & { targetUrl?: string }): Promise<void>;
  /** Latest status per context for a commit. */
  listStatuses(repo: string, sha: string): Promise<CommitStatus[]>;
  /** The last lines of a failed check's log, when the host can provide them. */
  checkLogTail(repo: string, status: CommitStatus): Promise<string>;

  deleteBranch(repo: string, branch: string): Promise<void>;

  /** Files that differ between two commits, where `base` is an ancestor of `head`. */
  compare(repo: string, base: string, head: string): Promise<ChangedFile[]>;
  readTree(repo: string, sha: string): Promise<TreeEntry[]>;
  /** File content at a commit, or null if the path does not exist there. */
  readFile(repo: string, sha: string, path: string): Promise<Buffer | null>;
  listCommits(repo: string, ref: string, limit: number): Promise<CommitInfo[]>;
}

/** Matches a status context against a required pattern; `*` matches any run of characters. */
export function contextMatches(pattern: string, context: string): boolean {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(context);
}
