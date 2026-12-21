import crypto from 'crypto';
import fs from 'fs';
import {
  CodeHostError,
  type ChangedFile,
  type CodeHost,
  type CommitInfo,
  type CommitStatus,
  type CommitStatusState,
  type PullRequestComment,
  type PullRequestInfo,
  type TreeEntry,
} from './codeHost.js';
import type { GitAuth } from './gitRunner.js';

/** A new installation token is minted when the cached one has less than this left. */
const TOKEN_REFRESH_MARGIN_MS = 5 * 60_000;
/** App JWTs live for at most ten minutes; issue for nine and reuse for eight. */
const JWT_LIFETIME_S = 9 * 60;
const JWT_REUSE_MS = 8 * 60_000;
/** GitHub's compare endpoint lists at most 300 files; past that the trees are compared instead. */
const COMPARE_FILE_LIMIT = 300;
/** Conditional GETs remembered for 304 answers, which GitHub does not count against the rate limit. */
const ETAG_CACHE_SIZE = 500;
const MAX_RETRIES = 3;
const MAX_RETRY_WAIT_MS = 60_000;

export interface GitHubCodeHostOptions {
  appId: string;
  /** PEM private key of the GitHub App, or a file that holds it. */
  privateKey?: string;
  privateKeyFile?: string;
  /** Organisation the App is installed on; project repositories are created there. */
  org: string;
  /** REST base URL: `https://api.github.com`, or `https://<host>/api/v3` for GitHub Enterprise Server. */
  apiUrl?: string;
  fetch?: typeof fetch;
  /** Clock in milliseconds, for tests. */
  now?: () => number;
  /** Waits between retries, for tests. */
  sleep?: (ms: number) => Promise<void>;
}

interface GitHubPull {
  number: number;
  node_id: string;
  state: 'open' | 'closed';
  merged?: boolean;
  merged_at: string | null;
  /** Absent from list responses; null while GitHub computes it. */
  mergeable?: boolean | null;
  /** For an open pull request this is a test merge, so it is only meaningful once merged. */
  merge_commit_sha: string | null;
  draft?: boolean;
  title: string;
  head: { sha: string; ref: string };
  base: { ref: string };
}

interface GitHubCheckRun {
  id: number;
  name: string;
  status: 'queued' | 'in_progress' | 'completed' | 'waiting' | 'requested' | 'pending';
  conclusion: string | null;
  details_url: string | null;
  html_url: string | null;
  output?: { title: string | null };
}

interface RequestOptions {
  allow404?: boolean;
  raw?: boolean;
  accept?: string;
  /** Authenticate as the App itself (a JWT) for the endpoints that need it. */
  asApp?: boolean;
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

/**
 * GitHub code host, acting as a GitHub App installed on one organisation.
 *
 * The App signs a short-lived JWT with its private key, exchanges it for an installation token
 * that expires within the hour, and uses that token for the REST and GraphQL APIs and for git over
 * HTTPS. Tokens stay in this process; nothing is written to disk.
 *
 * Differences from Forgejo that callers do not see:
 * - GitHub computes `mergeable` lazily, so `null` means "ask again shortly".
 * - Auto-merge is GraphQL only, and GitHub refuses to schedule it on a pull request that can
 *   already merge; that case merges directly.
 * - CI checks arrive as check runs as well as commit statuses; both are reported as statuses,
 *   with the check run's name as the context, which is also what branch protection requires.
 */
export class GitHubCodeHost implements CodeHost {
  readonly kind = 'github' as const;
  private readonly apiUrl: string;
  private readonly webUrl: string;
  private readonly graphqlUrl: string;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private jwt: { value: string; issuedAt: number } | null = null;
  private installationId: number | null = null;
  private token: { value: string; expiresAt: number } | null = null;
  private minting: Promise<string> | null = null;
  private appSlug: string | null = null;
  private readonly etags = new Map<string, { etag: string; body: unknown }>();
  /** Repositories whose plan has no draft pull requests (private repositories on GitHub Free). */
  private readonly noDrafts = new Set<string>();

  constructor(private readonly opts: GitHubCodeHostOptions) {
    this.apiUrl = (opts.apiUrl ?? 'https://api.github.com').replace(/\/+$/, '');
    const enterprise = this.apiUrl.match(/^(https?:\/\/[^/]+)\/api\/v3$/);
    this.webUrl = enterprise ? enterprise[1]! : this.apiUrl.replace('://api.', '://');
    this.graphqlUrl = enterprise ? `${enterprise[1]}/api/graphql` : `${this.apiUrl}/graphql`;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** The App's bot account, as it appears on comments: known after the first authenticated call. */
  get botLogin(): string {
    return `${this.appSlug ?? 'dispatch'}[bot]`;
  }

  // ---- Authentication ------------------------------------------------------------------------

  private privateKey(): string {
    if (this.opts.privateKey) return this.opts.privateKey;
    if (!this.opts.privateKeyFile) throw new Error('GITHUB_APP_PRIVATE_KEY or GITHUB_APP_PRIVATE_KEY_FILE must be set.');
    return fs.readFileSync(this.opts.privateKeyFile, 'utf8');
  }

  /** A JWT that authenticates as the App, signed RS256 as GitHub requires. */
  appJwt(): string {
    const now = this.now();
    if (this.jwt && now - this.jwt.issuedAt < JWT_REUSE_MS) return this.jwt.value;
    const seconds = Math.floor(now / 1000);
    // Issued a minute in the past to allow for clock drift between this host and GitHub.
    const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const payload = base64url(JSON.stringify({ iat: seconds - 60, exp: seconds + JWT_LIFETIME_S, iss: this.opts.appId }));
    const signature = crypto.createSign('RSA-SHA256').update(`${header}.${payload}`).sign(this.privateKey());
    const value = `${header}.${payload}.${base64url(signature)}`;
    this.jwt = { value, issuedAt: now };
    return value;
  }

  /** The installation token, minted again when it nears expiry. Concurrent callers share one mint. */
  async installationToken(): Promise<string> {
    if (this.token && this.token.expiresAt - this.now() > TOKEN_REFRESH_MARGIN_MS) return this.token.value;
    this.minting ??= this.mintToken().finally(() => {
      this.minting = null;
    });
    return this.minting;
  }

  private async mintToken(): Promise<string> {
    if (this.appSlug === null) {
      const app = await this.request<{ slug: string }>('GET', '/app', undefined, { asApp: true });
      this.appSlug = app?.slug ?? null;
    }
    if (this.installationId === null) {
      const installation = await this.request<{ id: number }>('GET', `/orgs/${this.opts.org}/installation`, undefined, {
        asApp: true,
      });
      this.installationId = installation!.id;
    }
    const minted = await this.request<{ token: string; expires_at: string }>(
      'POST',
      `/app/installations/${this.installationId}/access_tokens`,
      undefined,
      { asApp: true },
    );
    this.token = { value: minted!.token, expiresAt: Date.parse(minted!.expires_at) };
    return minted!.token;
  }

  // ---- Transport -----------------------------------------------------------------------------

  private async request<T>(method: string, path: string, body?: unknown, opts: RequestOptions = {}): Promise<T | null> {
    const doFetch = this.opts.fetch ?? fetch;
    const accept = opts.accept ?? (opts.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json');
    const cacheKey = method === 'GET' && !opts.raw && !opts.asApp ? `${accept} ${path}` : null;
    for (let attempt = 0; ; attempt++) {
      const auth = opts.asApp ? `Bearer ${this.appJwt()}` : `token ${await this.installationToken()}`;
      const cached = cacheKey ? this.etags.get(cacheKey) : undefined;
      const res = await doFetch(`${this.apiUrl}${path}`, {
        method,
        headers: {
          Authorization: auth,
          Accept: accept,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'dispatch-code-host',
          ...(cached ? { 'If-None-Match': cached.etag } : {}),
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      if (res.status === 304 && cached) return cached.body as T;
      if (res.status === 404 && opts.allow404) return null;
      const wait = this.retryDelay(res, attempt);
      if (wait !== null) {
        await this.sleep(wait);
        continue;
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new CodeHostError(`GitHub ${method} ${path} failed (${res.status}): ${text.slice(0, 300)}`, res.status);
      }
      if (opts.raw) return Buffer.from(await res.arrayBuffer()) as T;
      if (res.status === 204) return null;
      const text = await res.text();
      const parsed = (text ? JSON.parse(text) : null) as T;
      const etag = res.headers.get('etag');
      if (cacheKey && etag) this.remember(cacheKey, etag, parsed);
      return parsed;
    }
  }

  /** How long to wait before retrying a throttled or failed request, or null to not retry. */
  private retryDelay(res: Response, attempt: number): number | null {
    if (attempt >= MAX_RETRIES) return null;
    const retryAfter = Number(res.headers.get('retry-after'));
    const remaining = res.headers.get('x-ratelimit-remaining');
    const reset = Number(res.headers.get('x-ratelimit-reset'));
    const throttled = res.status === 429 || (res.status === 403 && (remaining === '0' || retryAfter > 0));
    if (throttled) {
      const ms = retryAfter > 0 ? retryAfter * 1000 : reset > 0 ? reset * 1000 - this.now() : 1000 * 2 ** attempt;
      return Math.min(Math.max(ms, 1000), MAX_RETRY_WAIT_MS);
    }
    if (res.status === 502 || res.status === 503 || res.status === 504) return 1000 * 2 ** attempt;
    return null;
  }

  private remember(key: string, etag: string, body: unknown): void {
    this.etags.delete(key);
    this.etags.set(key, { etag, body });
    if (this.etags.size > ETAG_CACHE_SIZE) this.etags.delete(this.etags.keys().next().value!);
  }

  private async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const doFetch = this.opts.fetch ?? fetch;
    const res = await doFetch(this.graphqlUrl, {
      method: 'POST',
      headers: {
        Authorization: `bearer ${await this.installationToken()}`,
        'Content-Type': 'application/json',
        'User-Agent': 'dispatch-code-host',
      },
      body: JSON.stringify({ query, variables }),
    });
    const text = await res.text();
    const parsed = (text ? JSON.parse(text) : {}) as { data?: T; errors?: Array<{ message: string }> };
    if (!res.ok || parsed.errors?.length) {
      const message = parsed.errors?.map((e) => e.message).join('; ') || text.slice(0, 300);
      throw new CodeHostError(`GitHub GraphQL failed (${res.status}): ${message}`, res.ok ? 422 : res.status);
    }
    return parsed.data as T;
  }

  // ---- Repositories --------------------------------------------------------------------------

  async ping(): Promise<boolean> {
    try {
      await this.installationToken();
      return true;
    } catch {
      return false;
    }
  }

  repoWebUrl(repo: string): string {
    return `${this.webUrl}/${repo}`;
  }

  pullRequestWebUrl(repo: string, number: number): string {
    return `${this.webUrl}/${repo}/pull/${number}`;
  }

  async ensureRepository(opts: { name: string; description: string; defaultBranch: string }): Promise<string> {
    const repo = `${this.opts.org}/${opts.name}`;
    // Landing relies on auto-merge, and on GitHub removing a merged branch, which also retargets
    // the pull requests stacked on it.
    const settings = { allow_auto_merge: true, delete_branch_on_merge: true, allow_merge_commit: true };
    let current = await this.request<{ full_name: string; default_branch: string }>('GET', `/repos/${repo}`, undefined, {
      allow404: true,
    });
    if (!current) {
      current = await this.request<{ full_name: string; default_branch: string }>('POST', `/orgs/${this.opts.org}/repos`, {
        name: opts.name,
        description: opts.description.slice(0, 350),
        private: true,
        auto_init: true,
        ...settings,
      });
    } else {
      await this.request('PATCH', `/repos/${repo}`, settings);
    }
    // The initial branch follows the organisation's setting; rename it to the one asked for.
    if (current!.default_branch !== opts.defaultBranch) {
      await this.request('POST', `/repos/${repo}/branches/${encodeURIComponent(current!.default_branch)}/rename`, {
        new_name: opts.defaultBranch,
      });
    }
    return current!.full_name;
  }

  async protectBranch(repo: string, branch: string, requiredContexts: string[]): Promise<void> {
    // GitHub requires exact check names; a wildcard pattern stays a Dispatch-side check only.
    const exact = requiredContexts.filter((c) => !c.includes('*'));
    await this.request('PUT', `/repos/${repo}/branches/${encodeURIComponent(branch)}/protection`, {
      required_status_checks: { strict: false, contexts: exact },
      enforce_admins: true,
      // Zero approvals: every change goes through a pull request, and the review gate is the
      // dispatch/review status.
      required_pull_request_reviews: { required_approving_review_count: 0 },
      restrictions: null,
      allow_force_pushes: false,
      allow_deletions: false,
    });
  }

  async ensureWebhook(repo: string, url: string, secret: string): Promise<void> {
    const hooks = (await this.request<Array<{ id: number; config: { url?: string } }>>('GET', `/repos/${repo}/hooks`)) ?? [];
    if (hooks.some((h) => h.config?.url === url)) return;
    await this.request('POST', `/repos/${repo}/hooks`, {
      name: 'web',
      active: true,
      events: ['pull_request', 'pull_request_review', 'pull_request_review_comment', 'issue_comment', 'status', 'check_run', 'push'],
      config: { url, content_type: 'json', secret, insecure_ssl: '0' },
    });
  }

  async gitRemote(repo: string): Promise<{ url: string; auth: GitAuth | null }> {
    return { url: `${this.webUrl}/${repo}.git`, auth: { username: 'x-access-token', password: await this.installationToken() } };
  }

  // ---- Pull requests -------------------------------------------------------------------------

  private toInfo(pull: GitHubPull): PullRequestInfo {
    const merged = Boolean(pull.merged ?? pull.merged_at);
    return {
      number: pull.number,
      state: merged ? 'merged' : pull.state,
      mergeable: pull.state === 'open' && !merged ? (pull.mergeable ?? null) : null,
      headSha: pull.head.sha,
      headBranch: pull.head.ref,
      baseBranch: pull.base.ref,
      mergeCommitSha: merged ? pull.merge_commit_sha : null,
      title: pull.title,
    };
  }

  private async rawPull(repo: string, number: number): Promise<GitHubPull | null> {
    return this.request<GitHubPull>('GET', `/repos/${repo}/pulls/${number}`, undefined, { allow404: true });
  }

  async findOpenPullRequest(repo: string, head: string): Promise<PullRequestInfo | null> {
    const owner = repo.split('/')[0]!;
    const pulls =
      (await this.request<GitHubPull[]>('GET', `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${head}`)}&per_page=10`)) ?? [];
    return pulls[0] ? this.toInfo(pulls[0]) : null;
  }

  async openPullRequest(
    repo: string,
    opts: { head: string; base: string; title: string; body: string; draft: boolean },
  ): Promise<PullRequestInfo> {
    const draft = opts.draft && !this.noDrafts.has(repo);
    try {
      const pull = await this.request<GitHubPull>('POST', `/repos/${repo}/pulls`, { ...opts, draft });
      return this.toInfo(pull!);
    } catch (err) {
      // Private repositories on GitHub Free have no drafts. The pending review status still keeps
      // the pull request from merging while the agent works, so an ordinary one serves.
      if (!(draft && err instanceof CodeHostError && err.status === 422 && /draft/i.test(err.message))) throw err;
      this.noDrafts.add(repo);
      const pull = await this.request<GitHubPull>('POST', `/repos/${repo}/pulls`, { ...opts, draft: false });
      return this.toInfo(pull!);
    }
  }

  async updatePullRequest(
    repo: string,
    number: number,
    opts: { title?: string; body?: string; draft?: boolean; base?: string },
  ): Promise<void> {
    const patch: Record<string, unknown> = {};
    if (opts.title !== undefined) patch.title = opts.title;
    if (opts.body !== undefined) patch.body = opts.body;
    if (opts.base !== undefined) patch.base = opts.base;
    if (Object.keys(patch).length > 0) await this.request('PATCH', `/repos/${repo}/pulls/${number}`, patch);
    if (opts.draft === undefined || this.noDrafts.has(repo)) return;
    // Draft state changes only through GraphQL.
    const pull = await this.rawPull(repo, number);
    if (!pull || pull.state !== 'open' || Boolean(pull.draft) === opts.draft) return;
    const mutation = opts.draft
      ? 'mutation($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { clientMutationId } }'
      : 'mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { clientMutationId } }';
    await this.graphql(mutation, { id: pull.node_id });
  }

  async getPullRequest(repo: string, number: number): Promise<PullRequestInfo | null> {
    const pull = await this.rawPull(repo, number);
    return pull ? this.toInfo(pull) : null;
  }

  async enableAutoMerge(repo: string, number: number, headSha: string): Promise<'scheduled' | 'merged'> {
    const pull = await this.rawPull(repo, number);
    if (!pull) throw new CodeHostError(`GitHub pull request ${repo}#${number} not found`, 404);
    if (this.toInfo(pull).state === 'merged') return 'merged';
    try {
      await this.graphql(
        'mutation($id: ID!, $sha: GitObjectID!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, expectedHeadOid: $sha, mergeMethod: MERGE }) { clientMutationId } }',
        { id: pull.node_id, sha: headSha },
      );
      return 'scheduled';
    } catch (err) {
      if (!(err instanceof CodeHostError)) throw err;
      if (/already enabled/i.test(err.message)) return 'scheduled';
      // GitHub will not schedule a merge that has nothing to wait for ("clean status"), nor one
      // whose only failures are optional checks ("unstable status"): those merge now.
      if (/(clean|unstable) status/i.test(err.message)) {
        return (await this.mergeNow(repo, number, headSha)) === 'merged' ? 'merged' : 'scheduled';
      }
      throw err;
    }
  }

  async mergeNow(repo: string, number: number, headSha: string): Promise<'merged' | 'not_ready'> {
    try {
      await this.request('PUT', `/repos/${repo}/pulls/${number}/merge`, { sha: headSha, merge_method: 'merge' });
      return 'merged';
    } catch (err) {
      // 405: protection not satisfied or not mergeable; 409: the head moved; 422: not mergeable.
      if (!(err instanceof CodeHostError && [405, 409, 422].includes(err.status))) throw err;
    }
    return (await this.getPullRequest(repo, number))?.state === 'merged' ? 'merged' : 'not_ready';
  }

  async cancelAutoMerge(repo: string, number: number): Promise<void> {
    const pull = await this.rawPull(repo, number);
    if (!pull || pull.state !== 'open') return;
    try {
      await this.graphql('mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { clientMutationId } }', {
        id: pull.node_id,
      });
    } catch (err) {
      // Nothing was scheduled: the outcome Dispatch wants.
      if (!(err instanceof CodeHostError && err.status === 422)) throw err;
    }
  }

  async closePullRequest(repo: string, number: number): Promise<void> {
    await this.request('PATCH', `/repos/${repo}/pulls/${number}`, { state: 'closed' });
  }

  async listComments(repo: string, number: number): Promise<PullRequestComment[]> {
    type Row = { id: number; user: { login: string } | null; body: string | null };
    const [issueComments, reviews, inline] = await Promise.all([
      this.request<Row[]>('GET', `/repos/${repo}/issues/${number}/comments?per_page=100`),
      this.request<Row[]>('GET', `/repos/${repo}/pulls/${number}/reviews?per_page=100`),
      this.request<Array<Row & { path: string; line: number | null; original_line: number | null }>>(
        'GET',
        `/repos/${repo}/pulls/${number}/comments?per_page=100`,
      ),
    ]);
    // The three kinds are numbered separately, so their ids are offset to stay distinct.
    const comments: PullRequestComment[] = (issueComments ?? []).map((c) => ({
      id: c.id,
      author: c.user?.login ?? '',
      body: c.body ?? '',
    }));
    for (const review of reviews ?? []) {
      if (review.body?.trim()) comments.push({ id: 1e12 + review.id, author: review.user?.login ?? '', body: review.body });
    }
    for (const c of inline ?? []) {
      comments.push({
        id: 2e12 + c.id,
        author: c.user?.login ?? '',
        body: c.body ?? '',
        path: c.path,
        line: c.line ?? c.original_line ?? undefined,
      });
    }
    return comments;
  }

  async comment(repo: string, number: number, body: string): Promise<void> {
    await this.request('POST', `/repos/${repo}/issues/${number}/comments`, { body });
  }

  // ---- Statuses and checks -------------------------------------------------------------------

  async setStatus(repo: string, sha: string, status: Omit<CommitStatus, 'targetUrl'> & { targetUrl?: string }): Promise<void> {
    await this.request('POST', `/repos/${repo}/statuses/${sha}`, {
      context: status.context,
      state: status.state,
      description: status.description.slice(0, 140),
      ...(status.targetUrl ? { target_url: status.targetUrl } : {}),
    });
  }

  async listStatuses(repo: string, sha: string): Promise<CommitStatus[]> {
    const [combined, checks] = await Promise.all([
      this.request<{ statuses: Array<{ context: string; state: CommitStatusState; description: string | null; target_url: string | null }> }>(
        'GET',
        `/repos/${repo}/commits/${sha}/status?per_page=100`,
      ),
      this.request<{ check_runs: GitHubCheckRun[] }>('GET', `/repos/${repo}/commits/${sha}/check-runs?per_page=100&filter=latest`),
    ]);
    const result = new Map<string, CommitStatus>();
    for (const s of combined?.statuses ?? []) {
      result.set(s.context, { context: s.context, state: s.state, description: s.description ?? '', targetUrl: s.target_url ?? '' });
    }
    for (const run of checks?.check_runs ?? []) {
      result.set(run.name, {
        context: run.name,
        state: checkRunState(run),
        description: run.output?.title ?? run.conclusion ?? run.status,
        targetUrl: run.details_url ?? run.html_url ?? '',
      });
    }
    return Array.from(result.values());
  }

  async checkLogTail(repo: string, status: CommitStatus): Promise<string> {
    // GitHub Actions check runs link to `.../actions/runs/<run>/job/<job>`; the job's log is
    // served by the API, which redirects to short-lived storage.
    const job = status.targetUrl.match(/\/actions\/runs\/\d+\/job\/(\d+)/)?.[1];
    if (!job) return '';
    try {
      const log = await this.request<Buffer>('GET', `/repos/${repo}/actions/jobs/${job}/logs`, undefined, {
        raw: true,
        accept: 'application/vnd.github+json',
        allow404: true,
      });
      if (!log) return '';
      return log.toString('utf8').split('\n').slice(-60).join('\n').slice(-6000);
    } catch {
      return '';
    }
  }

  // ---- Branches, trees and history -----------------------------------------------------------

  async deleteBranch(repo: string, branch: string): Promise<void> {
    try {
      await this.request('DELETE', `/repos/${repo}/git/refs/heads/${branch.split('/').map(encodeURIComponent).join('/')}`, undefined, {
        allow404: true,
      });
    } catch (err) {
      // 422: the branch is already gone.
      if (!(err instanceof CodeHostError && err.status === 422)) throw err;
    }
  }

  async compare(repo: string, base: string, head: string): Promise<ChangedFile[]> {
    const result = await this.request<{
      files?: Array<{ filename: string; status: string; previous_filename?: string; additions: number; deletions: number }>;
    }>('GET', `/repos/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}?per_page=${COMPARE_FILE_LIMIT}`);
    const files = result?.files ?? [];
    if (files.length >= COMPARE_FILE_LIMIT) return this.compareTrees(repo, base, head);
    return files
      .map((f): ChangedFile => {
        const status: ChangedFile['status'] =
          f.status === 'added' || f.status === 'copied'
            ? 'added'
            : f.status === 'removed'
              ? 'deleted'
              : f.status === 'renamed'
                ? 'renamed'
                : 'modified';
        return {
          path: f.filename,
          status,
          ...(status === 'renamed' && f.previous_filename ? { previousPath: f.previous_filename } : {}),
          additions: f.additions,
          deletions: f.deletions,
        };
      })
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Net change between two trees, for comparisons larger than the compare endpoint lists. */
  private async compareTrees(repo: string, base: string, head: string): Promise<ChangedFile[]> {
    const [before, after] = await Promise.all([this.readTree(repo, base), this.readTree(repo, head)]);
    const blobs = (entries: TreeEntry[]) => new Map(entries.filter((e) => e.type === 'blob').map((e) => [e.path, e.sha]));
    const old = blobs(before);
    const now = blobs(after);
    const files: ChangedFile[] = [];
    for (const [filePath, sha] of now) {
      const prior = old.get(filePath);
      if (prior === undefined) files.push({ path: filePath, status: 'added', additions: null, deletions: null });
      else if (prior !== sha) files.push({ path: filePath, status: 'modified', additions: null, deletions: null });
    }
    for (const filePath of old.keys()) {
      if (!now.has(filePath)) files.push({ path: filePath, status: 'deleted', additions: null, deletions: null });
    }
    return files.sort((a, b) => a.path.localeCompare(b.path));
  }

  async readTree(repo: string, sha: string): Promise<TreeEntry[]> {
    type Tree = { tree: Array<{ path: string; type: string; sha: string; size?: number }>; truncated: boolean };
    const result = await this.request<Tree>('GET', `/repos/${repo}/git/trees/${encodeURIComponent(sha)}?recursive=1`);
    const toEntry = (prefix: string, e: Tree['tree'][number]): TreeEntry => ({
      path: prefix + e.path,
      type: e.type === 'tree' ? 'tree' : 'blob',
      sha: e.sha,
      size: e.size ?? 0,
    });
    if (!result?.truncated) return (result?.tree ?? []).filter((e) => e.type !== 'commit').map((e) => toEntry('', e));
    // Too large for one answer: walk the tree a level at a time.
    const entries: TreeEntry[] = [];
    const pending: Array<{ prefix: string; sha: string }> = [{ prefix: '', sha }];
    while (pending.length > 0) {
      const { prefix, sha: treeSha } = pending.shift()!;
      const level = await this.request<Tree>('GET', `/repos/${repo}/git/trees/${encodeURIComponent(treeSha)}`);
      for (const e of level?.tree ?? []) {
        if (e.type === 'commit') continue;
        entries.push(toEntry(prefix, e));
        if (e.type === 'tree') pending.push({ prefix: `${prefix}${e.path}/`, sha: e.sha });
      }
    }
    return entries;
  }

  async readFile(repo: string, sha: string, filePath: string): Promise<Buffer | null> {
    const encoded = filePath.split('/').map(encodeURIComponent).join('/');
    return this.request<Buffer>('GET', `/repos/${repo}/contents/${encoded}?ref=${encodeURIComponent(sha)}`, undefined, {
      allow404: true,
      raw: true,
    });
  }

  async listCommits(repo: string, ref: string, limit: number): Promise<CommitInfo[]> {
    const rows =
      (await this.request<Array<{ sha: string; commit: { message: string; author: { name: string; date: string } | null } }>>(
        'GET',
        `/repos/${repo}/commits?sha=${encodeURIComponent(ref)}&per_page=${Math.min(Math.max(limit, 1), 100)}`,
      )) ?? [];
    return rows.map((r) => ({
      sha: r.sha,
      message: r.commit.message,
      author: r.commit.author?.name ?? '',
      date: r.commit.author?.date ?? '',
    }));
  }
}

/** A check run as a commit status: anything unfinished is pending; skipped and neutral pass. */
function checkRunState(run: GitHubCheckRun): CommitStatusState {
  if (run.status !== 'completed') return 'pending';
  switch (run.conclusion) {
    case 'success':
    case 'neutral':
    case 'skipped':
      return 'success';
    case 'cancelled':
    case 'stale':
      return 'error';
    default:
      return 'failure';
  }
}
