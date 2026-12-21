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

/** Retries of a merge request while Forgejo rechecks the pull request: about 15 s in all. */
const RECHECK_RETRIES = 5;

/** Forgejo pull requests have no draft flag; a title prefix marks work in progress. */
const WIP_PREFIX = 'WIP: ';

interface ForgejoPull {
  number: number;
  state: 'open' | 'closed';
  merged: boolean;
  mergeable: boolean;
  merge_commit_sha: string | null;
  title: string;
  head: { sha: string; ref: string };
  base: { ref: string };
}

/**
 * Forgejo (and Gitea-compatible) code host.
 *
 * `baseUrl` is how this process reaches Forgejo; `publicUrl` is how people's browsers do. The bot
 * token is read from the environment or, following the Docker secrets convention, from a file, on
 * every request, so a rotated token is picked up without a restart.
 */
export class ForgejoCodeHost implements CodeHost {
  readonly kind = 'forgejo' as const;
  readonly botLogin: string;
  private cachedToken: { value: string; readAt: number } | null = null;

  constructor(
    private readonly opts: {
      baseUrl: string;
      publicUrl: string;
      org: string;
      botLogin?: string;
      token?: string;
      tokenFile?: string;
      fetch?: typeof fetch;
    },
  ) {
    this.botLogin = opts.botLogin ?? 'dispatch-bot';
  }

  private token(): string {
    if (this.opts.token) return this.opts.token;
    if (!this.opts.tokenFile) throw new Error('FORGEJO_TOKEN or FORGEJO_TOKEN_FILE must be set.');
    const now = Date.now();
    if (this.cachedToken && now - this.cachedToken.readAt < 30_000) return this.cachedToken.value;
    const value = fs.readFileSync(this.opts.tokenFile, 'utf8').trim();
    if (!value) throw new Error(`Forgejo token file is empty: ${this.opts.tokenFile}`);
    this.cachedToken = { value, readAt: now };
    return value;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    opts: { allow404?: boolean; raw?: boolean } = {},
  ): Promise<T | null> {
    const doFetch = this.opts.fetch ?? fetch;
    const res = await doFetch(`${this.opts.baseUrl}/api/v1${path}`, {
      method,
      headers: {
        Authorization: `token ${this.token()}`,
        Accept: opts.raw ? '*/*' : 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 404 && opts.allow404) return null;
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new CodeHostError(`Forgejo ${method} ${path} failed (${res.status}): ${text.slice(0, 300)}`, res.status);
    }
    if (opts.raw) return Buffer.from(await res.arrayBuffer()) as T;
    if (res.status === 204) return null;
    const text = await res.text();
    return (text ? JSON.parse(text) : null) as T;
  }

  repoWebUrl(repo: string): string {
    return `${this.opts.publicUrl}/${repo}`;
  }

  pullRequestWebUrl(repo: string, number: number): string {
    return `${this.opts.publicUrl}/${repo}/pulls/${number}`;
  }

  async ensureRepository(opts: { name: string; description: string; defaultBranch: string }): Promise<string> {
    const repo = `${this.opts.org}/${opts.name}`;
    const existing = await this.request<{ full_name: string }>('GET', `/repos/${repo}`, undefined, { allow404: true });
    if (existing) return existing.full_name;
    const created = await this.request<{ full_name: string }>('POST', `/orgs/${this.opts.org}/repos`, {
      name: opts.name,
      description: opts.description.slice(0, 250),
      auto_init: true,
      default_branch: opts.defaultBranch,
      private: true,
      readme: 'Default',
    });
    return created!.full_name;
  }

  async protectBranch(repo: string, branch: string, requiredContexts: string[]): Promise<void> {
    const rule = {
      rule_name: branch,
      enable_push: false,
      enable_status_check: true,
      status_check_contexts: requiredContexts,
      block_on_outdated_branch: false,
      block_on_rejected_reviews: false,
    };
    const existing = await this.request<unknown>('GET', `/repos/${repo}/branch_protections/${encodeURIComponent(branch)}`, undefined, {
      allow404: true,
    });
    if (existing) {
      await this.request('PATCH', `/repos/${repo}/branch_protections/${encodeURIComponent(branch)}`, rule);
    } else {
      await this.request('POST', `/repos/${repo}/branch_protections`, rule);
    }
  }

  async ensureWebhook(repo: string, url: string, secret: string): Promise<void> {
    const hooks = (await this.request<Array<{ id: number; config: { url: string } }>>('GET', `/repos/${repo}/hooks`)) ?? [];
    if (hooks.some((h) => h.config?.url === url)) return;
    await this.request('POST', `/repos/${repo}/hooks`, {
      type: 'forgejo',
      active: true,
      events: ['pull_request', 'pull_request_sync', 'pull_request_comment', 'pull_request_review_approved', 'pull_request_review_rejected', 'pull_request_review_comment', 'status', 'push'],
      config: { url, content_type: 'json', secret },
    });
  }

  async ping(): Promise<boolean> {
    try {
      await this.request('GET', '/user');
      return true;
    } catch {
      return false;
    }
  }

  async gitRemote(repo: string): Promise<{ url: string; auth: GitAuth | null }> {
    return { url: `${this.opts.baseUrl}/${repo}.git`, auth: { username: this.botLogin, password: this.token() } };
  }

  private toInfo(pull: ForgejoPull): PullRequestInfo {
    return {
      number: pull.number,
      state: pull.merged ? 'merged' : pull.state,
      // Forgejo reports every work-in-progress pull request as unmergeable, conflict or not.
      mergeable: pull.state === 'open' && !pull.merged && !pull.title.startsWith(WIP_PREFIX) ? pull.mergeable : null,
      headSha: pull.head.sha,
      headBranch: pull.head.ref,
      baseBranch: pull.base.ref,
      mergeCommitSha: pull.merge_commit_sha,
      title: pull.title.startsWith(WIP_PREFIX) ? pull.title.slice(WIP_PREFIX.length) : pull.title,
    };
  }

  async findOpenPullRequest(repo: string, head: string): Promise<PullRequestInfo | null> {
    const pulls = (await this.request<ForgejoPull[]>('GET', `/repos/${repo}/pulls?state=open&limit=50`)) ?? [];
    const match = pulls.find((p) => p.head.ref === head);
    return match ? this.toInfo(match) : null;
  }

  async openPullRequest(
    repo: string,
    opts: { head: string; base: string; title: string; body: string; draft: boolean },
  ): Promise<PullRequestInfo> {
    const pull = await this.request<ForgejoPull>('POST', `/repos/${repo}/pulls`, {
      head: opts.head,
      base: opts.base,
      title: opts.draft ? `${WIP_PREFIX}${opts.title}` : opts.title,
      body: opts.body,
    });
    return this.toInfo(pull!);
  }

  async updatePullRequest(
    repo: string,
    number: number,
    opts: { title?: string; body?: string; draft?: boolean; base?: string },
  ): Promise<void> {
    const patch: Record<string, unknown> = {};
    if (opts.body !== undefined) patch.body = opts.body;
    if (opts.base !== undefined) patch.base = opts.base;
    if (opts.title !== undefined || opts.draft !== undefined) {
      const current = await this.getPullRequest(repo, number);
      const title = opts.title ?? current?.title ?? '';
      patch.title = opts.draft ? `${WIP_PREFIX}${title}` : title;
    }
    await this.request('PATCH', `/repos/${repo}/pulls/${number}`, patch);
  }

  async getPullRequest(repo: string, number: number): Promise<PullRequestInfo | null> {
    const pull = await this.request<ForgejoPull>('GET', `/repos/${repo}/pulls/${number}`, undefined, { allow404: true });
    return pull ? this.toInfo(pull) : null;
  }

  async enableAutoMerge(repo: string, number: number, headSha: string): Promise<'scheduled' | 'merged'> {
    try {
      await this.postMerge(repo, number, headSha, true);
    } catch (err) {
      // Already scheduled for this head: nothing to do.
      if (!(err instanceof CodeHostError && err.status === 409)) throw err;
    }
    const pull = await this.getPullRequest(repo, number);
    return pull?.state === 'merged' ? 'merged' : 'scheduled';
  }

  async mergeNow(repo: string, number: number, headSha: string): Promise<'merged' | 'not_ready'> {
    try {
      await this.postMerge(repo, number, headSha, false);
    } catch (err) {
      // 405: not mergeable yet (checks, protection, or already merged); 409: the head moved.
      if (!(err instanceof CodeHostError && (err.status === 405 || err.status === 409))) throw err;
    }
    const pull = await this.getPullRequest(repo, number);
    return pull?.state === 'merged' ? 'merged' : 'not_ready';
  }

  private async postMerge(repo: string, number: number, headSha: string, whenChecksSucceed: boolean): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        await this.request('POST', `/repos/${repo}/pulls/${number}/merge`, {
          Do: 'merge',
          merge_when_checks_succeed: whenChecksSucceed,
          head_commit_id: headSha,
          delete_branch_after_merge: true,
        });
        return;
      } catch (err) {
        // Forgejo refuses with 405 while it rechecks a pull request after a push or a retarget.
        const rechecking = err instanceof CodeHostError && err.status === 405 && /try again later/i.test(err.message);
        if (!rechecking || attempt >= RECHECK_RETRIES) throw err;
        await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
      }
    }
  }

  async cancelAutoMerge(repo: string, number: number): Promise<void> {
    await this.request('DELETE', `/repos/${repo}/pulls/${number}/merge`, undefined, { allow404: true });
  }

  async closePullRequest(repo: string, number: number): Promise<void> {
    await this.request('PATCH', `/repos/${repo}/pulls/${number}`, { state: 'closed' });
  }

  async listComments(repo: string, number: number): Promise<PullRequestComment[]> {
    const issueComments =
      (await this.request<Array<{ id: number; user: { login: string }; body: string }>>(
        'GET',
        `/repos/${repo}/issues/${number}/comments`,
      )) ?? [];
    const comments: PullRequestComment[] = issueComments.map((c) => ({ id: c.id, author: c.user.login, body: c.body }));
    const reviews =
      (await this.request<Array<{ id: number; user: { login: string }; body: string; state: string }>>(
        'GET',
        `/repos/${repo}/pulls/${number}/reviews`,
      )) ?? [];
    for (const review of reviews) {
      if (review.body?.trim()) {
        comments.push({ id: 1_000_000_000 + review.id, author: review.user.login, body: review.body });
      }
      const inline =
        (await this.request<Array<{ id: number; user: { login: string }; body: string; path: string; position?: number; original_position?: number }>>(
          'GET',
          `/repos/${repo}/pulls/${number}/reviews/${review.id}/comments`,
        )) ?? [];
      for (const c of inline) {
        comments.push({
          id: c.id,
          author: c.user.login,
          body: c.body,
          path: c.path,
          line: c.position || c.original_position || undefined,
        });
      }
    }
    return comments;
  }

  async comment(repo: string, number: number, body: string): Promise<void> {
    await this.request('POST', `/repos/${repo}/issues/${number}/comments`, { body });
  }

  async setStatus(
    repo: string,
    sha: string,
    status: Omit<CommitStatus, 'targetUrl'> & { targetUrl?: string },
  ): Promise<void> {
    await this.request('POST', `/repos/${repo}/statuses/${sha}`, {
      context: status.context,
      state: status.state,
      description: status.description.slice(0, 140),
      target_url: status.targetUrl ?? '',
    });
  }

  async listStatuses(repo: string, sha: string): Promise<CommitStatus[]> {
    const rows =
      (await this.request<Array<{ context: string; status: CommitStatusState; description: string; target_url: string; id: number }>>(
        'GET',
        `/repos/${repo}/commits/${sha}/statuses?limit=100`,
      )) ?? [];
    // The API lists every status ever set; keep the newest per context.
    const latest = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      const prev = latest.get(row.context);
      if (!prev || row.id > prev.id) latest.set(row.context, row);
    }
    return Array.from(latest.values()).map((row) => ({
      context: row.context,
      state: row.status,
      description: row.description ?? '',
      targetUrl: row.target_url ?? '',
    }));
  }

  async checkLogTail(_repo: string, status: CommitStatus): Promise<string> {
    if (!status.targetUrl) return '';
    // Actions job pages serve their raw log at `<job url>/logs`.
    const url = status.targetUrl.replace(/^https?:\/\/[^/]+/, this.opts.baseUrl).replace(/\/+$/, '');
    try {
      const doFetch = this.opts.fetch ?? fetch;
      const res = await doFetch(`${url}/logs`, { headers: { Authorization: `token ${this.token()}` } });
      if (!res.ok) return '';
      const text = await res.text();
      return text.split('\n').slice(-60).join('\n').slice(-6000);
    } catch {
      return '';
    }
  }

  async deleteBranch(repo: string, branch: string): Promise<void> {
    await this.request('DELETE', `/repos/${repo}/branches/${encodeURIComponent(branch)}`, undefined, { allow404: true });
  }

  async compare(repo: string, base: string, head: string): Promise<ChangedFile[]> {
    // Forgejo's compare endpoint lists files per commit, so a file changed twice appears twice
    // with partial counts. Comparing the two trees gives the net change exactly.
    const [before, after] = await Promise.all([this.readTree(repo, base), this.readTree(repo, head)]);
    const blobs = (entries: TreeEntry[]) =>
      new Map(entries.filter((e) => e.type === 'blob').map((e) => [e.path, e.sha]));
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
    const entries: TreeEntry[] = [];
    for (let page = 1; page <= 20; page++) {
      const result = await this.request<{
        tree: Array<{ path: string; type: string; sha: string; size: number }>;
        truncated: boolean;
      }>('GET', `/repos/${repo}/git/trees/${sha}?recursive=true&per_page=1000&page=${page}`);
      for (const e of result?.tree ?? []) {
        if (e.type === 'commit') continue;
        entries.push({ path: e.path, type: e.type === 'tree' ? 'tree' : 'blob', sha: e.sha, size: e.size ?? 0 });
      }
      if (!result?.truncated) break;
    }
    return entries;
  }

  async readFile(repo: string, sha: string, filePath: string): Promise<Buffer | null> {
    const encoded = filePath.split('/').map(encodeURIComponent).join('/');
    return this.request<Buffer>('GET', `/repos/${repo}/raw/${encoded}?ref=${sha}`, undefined, {
      allow404: true,
      raw: true,
    });
  }

  async listCommits(repo: string, ref: string, limit: number): Promise<CommitInfo[]> {
    const rows =
      (await this.request<Array<{ sha: string; commit: { message: string; author: { name: string; date: string } } }>>(
        'GET',
        `/repos/${repo}/commits?sha=${encodeURIComponent(ref)}&limit=${limit}&stat=false&verification=false&files=false`,
      )) ?? [];
    return rows.map((r) => ({ sha: r.sha, message: r.commit.message, author: r.commit.author.name, date: r.commit.author.date }));
  }
}
