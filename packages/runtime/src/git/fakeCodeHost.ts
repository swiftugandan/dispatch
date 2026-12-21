import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  contextMatches,
  type ChangedFile,
  type CodeHost,
  type CommitInfo,
  type CommitStatus,
  type PullRequestComment,
  type PullRequestInfo,
  type TreeEntry,
} from './codeHost.js';
import { GitRunner, type GitAuth } from './gitRunner.js';

interface FakePull {
  number: number;
  repo: string;
  head: string;
  base: string;
  title: string;
  body: string;
  draft: boolean;
  state: 'open' | 'merged' | 'closed';
  mergeCommitSha: string | null;
  autoMerge: boolean;
  comments: PullRequestComment[];
}

/**
 * A code host backed by bare repositories on local disk, with pull requests, statuses and
 * auto-merge held in memory. It implements the same contract as the real hosts, so tests and
 * local development exercise Dispatch's git flow without a server or network.
 */
export class FakeCodeHost implements CodeHost {
  readonly kind = 'forgejo' as const;
  readonly botLogin = 'dispatch-bot';
  readonly root: string;
  private readonly home: string;
  private readonly pulls: FakePull[] = [];
  private readonly statuses = new Map<string, Map<string, CommitStatus>>();
  private readonly protection = new Map<string, { branch: string; contexts: string[] }>();
  private nextCommentId = 1;

  constructor(root?: string) {
    this.root = root ?? fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-fake-host-'));
    this.home = path.join(this.root, '.home');
    fs.mkdirSync(this.home, { recursive: true });
  }

  private repoDir(repo: string): string {
    return path.join(this.root, `${repo}.git`);
  }

  private git(repo: string): GitRunner {
    return new GitRunner({ gitDir: this.repoDir(repo), homeDir: this.home, allowedScheme: 'file' });
  }

  repoWebUrl(repo: string): string {
    return `file://${this.repoDir(repo)}`;
  }

  pullRequestWebUrl(repo: string, number: number): string {
    return `${this.repoWebUrl(repo)}#pr-${number}`;
  }

  async ensureRepository(opts: { name: string; description: string; defaultBranch: string }): Promise<string> {
    const repo = `dispatch/${opts.name}`;
    const dir = this.repoDir(repo);
    if (fs.existsSync(dir)) return repo;
    fs.mkdirSync(dir, { recursive: true });
    const git = this.git(repo);
    await git.run(['init', '--bare', '--quiet', `--initial-branch=${opts.defaultBranch}`]);
    await git.run(['config', 'uploadpack.allowFilter', 'true']);
    await git.run(['config', 'uploadpack.allowAnySHA1InWant', 'true']);
    const blob = (await git.run(['hash-object', '-w', '--stdin'], { input: `# ${opts.name}\n\n${opts.description}\n` })).trim();
    const tree = (await git.run(['mktree'], { input: `100644 blob ${blob}\tREADME.md\n` })).trim();
    const commit = (await git.run(['commit-tree', tree, '-m', 'Initial commit'])).trim();
    await git.run(['update-ref', `refs/heads/${opts.defaultBranch}`, commit]);
    return repo;
  }

  async protectBranch(repo: string, branch: string, requiredContexts: string[]): Promise<void> {
    this.protection.set(repo, { branch, contexts: requiredContexts });
  }

  /** The protection last applied to a repository, for tests. */
  getProtection(repo: string): { branch: string; contexts: string[] } | null {
    return this.protection.get(repo) ?? null;
  }

  async ensureWebhook(): Promise<void> {
    // Nothing to deliver to: tests drive observation directly.
  }

  async ping(): Promise<boolean> {
    return true;
  }

  async gitRemote(repo: string): Promise<{ url: string; auth: GitAuth | null }> {
    return { url: `file://${this.repoDir(repo)}`, auth: null };
  }

  private async refSha(repo: string, branch: string): Promise<string | null> {
    try {
      return (await this.git(repo).run(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).trim() || null;
    } catch {
      return null;
    }
  }

  private async mergeable(pull: FakePull): Promise<boolean> {
    const base = await this.refSha(pull.repo, pull.base);
    const head = await this.refSha(pull.repo, pull.head);
    if (!base || !head) return false;
    try {
      await this.git(pull.repo).run(['merge-tree', '--write-tree', base, head]);
      return true;
    } catch {
      return false;
    }
  }

  private async info(pull: FakePull): Promise<PullRequestInfo> {
    await this.tryAutoMerge(pull);
    const headSha = (await this.refSha(pull.repo, pull.head)) ?? '';
    return {
      number: pull.number,
      state: pull.state,
      mergeable: pull.state === 'open' && !pull.draft ? await this.mergeable(pull) : null,
      headSha,
      headBranch: pull.head,
      baseBranch: pull.base,
      mergeCommitSha: pull.mergeCommitSha,
      title: pull.title,
    };
  }

  /** Merges into one repository happen one at a time, as on a real host. */
  private readonly mergeQueues = new Map<string, Promise<void>>();

  /** Merges an auto-merge pull request once every required context on its head succeeded. */
  private tryAutoMerge(pull: FakePull): Promise<void> {
    const previous = this.mergeQueues.get(pull.repo) ?? Promise.resolve();
    const next = previous.then(() => this.autoMergeNow(pull));
    this.mergeQueues.set(pull.repo, next.catch(() => undefined));
    return next;
  }

  private async autoMergeNow(pull: FakePull): Promise<void> {
    if (pull.state !== 'open' || !pull.autoMerge) return;
    const headSha = await this.refSha(pull.repo, pull.head);
    if (!headSha || !(await this.mergeable(pull))) return;
    const required = this.protection.get(pull.repo)?.contexts ?? [];
    const statuses = Array.from(this.statuses.get(headSha)?.values() ?? []);
    for (const pattern of required) {
      const matching = statuses.filter((s) => contextMatches(pattern, s.context));
      if (matching.length === 0 || matching.some((s) => s.state !== 'success')) return;
    }
    const git = this.git(pull.repo);
    const base = (await this.refSha(pull.repo, pull.base))!;
    const tree = (await git.run(['merge-tree', '--write-tree', base, headSha])).split('\n')[0].trim();
    const merge = (
      await git.run(['commit-tree', tree, '-p', base, '-p', headSha, '-m', `Merge pull request #${pull.number}: ${pull.title}`])
    ).trim();
    await git.run(['update-ref', `refs/heads/${pull.base}`, merge, base]);
    await git.run(['update-ref', '-d', `refs/heads/${pull.head}`]);
    pull.state = 'merged';
    pull.mergeCommitSha = merge;
  }

  async findOpenPullRequest(repo: string, head: string): Promise<PullRequestInfo | null> {
    const pull = this.pulls.find((p) => p.repo === repo && p.head === head && p.state === 'open');
    return pull ? this.info(pull) : null;
  }

  async openPullRequest(
    repo: string,
    opts: { head: string; base: string; title: string; body: string; draft: boolean },
  ): Promise<PullRequestInfo> {
    const pull: FakePull = {
      number: this.pulls.length + 1,
      repo,
      ...opts,
      state: 'open',
      mergeCommitSha: null,
      autoMerge: false,
      comments: [],
    };
    this.pulls.push(pull);
    return this.info(pull);
  }

  async updatePullRequest(
    repo: string,
    number: number,
    opts: { title?: string; body?: string; draft?: boolean; base?: string },
  ): Promise<void> {
    const pull = this.find(repo, number);
    if (opts.base !== undefined) pull.base = opts.base;
    if (opts.title !== undefined) pull.title = opts.title;
    if (opts.body !== undefined) pull.body = opts.body;
    if (opts.draft !== undefined) pull.draft = opts.draft;
  }

  private find(repo: string, number: number): FakePull {
    const pull = this.pulls.find((p) => p.repo === repo && p.number === number);
    if (!pull) throw new Error(`No pull request #${number} in ${repo}`);
    return pull;
  }

  async getPullRequest(repo: string, number: number): Promise<PullRequestInfo | null> {
    const pull = this.pulls.find((p) => p.repo === repo && p.number === number);
    return pull ? this.info(pull) : null;
  }

  async enableAutoMerge(repo: string, number: number): Promise<'scheduled' | 'merged'> {
    const pull = this.find(repo, number);
    pull.autoMerge = true;
    await this.tryAutoMerge(pull);
    return pull.state === 'merged' ? 'merged' : 'scheduled';
  }

  async mergeNow(repo: string, number: number, headSha: string): Promise<'merged' | 'not_ready'> {
    const pull = this.find(repo, number);
    if ((await this.refSha(repo, pull.head)) !== headSha) return pull.state === 'merged' ? 'merged' : 'not_ready';
    const wasScheduled = pull.autoMerge;
    pull.autoMerge = true;
    await this.tryAutoMerge(pull);
    pull.autoMerge = wasScheduled;
    return pull.state === 'merged' ? 'merged' : 'not_ready';
  }

  async cancelAutoMerge(repo: string, number: number): Promise<void> {
    this.find(repo, number).autoMerge = false;
  }

  async closePullRequest(repo: string, number: number): Promise<void> {
    this.find(repo, number).state = 'closed';
  }

  async listComments(repo: string, number: number): Promise<PullRequestComment[]> {
    return [...this.find(repo, number).comments];
  }

  async comment(repo: string, number: number, body: string): Promise<void> {
    this.addComment(repo, number, this.botLogin, body);
  }

  /** Test helper: a person comments on a pull request. */
  addComment(repo: string, number: number, author: string, body: string, where?: { path: string; line: number }): void {
    this.find(repo, number).comments.push({ id: this.nextCommentId++, author, body, ...where });
  }

  async setStatus(repo: string, sha: string, status: Omit<CommitStatus, 'targetUrl'> & { targetUrl?: string }): Promise<void> {
    const forSha = this.statuses.get(sha) ?? new Map<string, CommitStatus>();
    forSha.set(status.context, { ...status, targetUrl: status.targetUrl ?? '' });
    this.statuses.set(sha, forSha);
    for (const pull of this.pulls.filter((p) => p.repo === repo)) await this.tryAutoMerge(pull);
  }

  async listStatuses(_repo: string, sha: string): Promise<CommitStatus[]> {
    return Array.from(this.statuses.get(sha)?.values() ?? []);
  }

  async checkLogTail(): Promise<string> {
    return '';
  }

  async deleteBranch(repo: string, branch: string): Promise<void> {
    await this.git(repo).run(['update-ref', '-d', `refs/heads/${branch}`]).catch(() => undefined);
  }

  /** Test helper: the current head of a branch. */
  async branchSha(repo: string, branch: string): Promise<string | null> {
    return this.refSha(repo, branch);
  }

  async compare(repo: string, base: string, head: string): Promise<ChangedFile[]> {
    const git = this.git(repo);
    const mergeBase = (await git.run(['merge-base', base, head])).trim();
    const status = await git.run(['diff', '--name-status', '--no-renames', mergeBase, head]);
    const numstat = await git.run(['diff', '--numstat', '--no-renames', mergeBase, head]);
    const counts = new Map<string, { additions: number; deletions: number }>();
    for (const line of numstat.split('\n').filter(Boolean)) {
      const [add, del, file] = line.split('\t');
      counts.set(file, { additions: Number(add) || 0, deletions: Number(del) || 0 });
    }
    return status
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [code, file] = line.split('\t');
        return {
          path: file,
          status: code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified',
          additions: counts.get(file)?.additions ?? 0,
          deletions: counts.get(file)?.deletions ?? 0,
        } satisfies ChangedFile;
      })
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  async readTree(repo: string, sha: string): Promise<TreeEntry[]> {
    const out = await this.git(repo).run(['ls-tree', '-r', '-t', '-l', sha]);
    return out
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [meta, file] = line.split('\t');
        const [, type, sha, size] = meta.split(/\s+/);
        return { path: file, type: type === 'tree' ? 'tree' : 'blob', sha, size: Number(size) || 0 } satisfies TreeEntry;
      });
  }

  async readFile(repo: string, sha: string, filePath: string): Promise<Buffer | null> {
    try {
      const out = await this.git(repo).run(['show', `${sha}:${filePath}`]);
      return Buffer.from(out, 'utf8');
    } catch {
      return null;
    }
  }

  async listCommits(repo: string, ref: string, limit: number): Promise<CommitInfo[]> {
    const out = await this.git(repo).run(['log', `--max-count=${limit}`, '--format=%H%x09%an%x09%aI%x09%s', ref]);
    return out
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [sha, author, date, ...msg] = line.split('\t');
        return { sha, author, date, message: msg.join('\t') };
      });
  }

  dispose(): void {
    fs.rmSync(this.root, { recursive: true, force: true });
  }
}
