import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { GitHubCodeHost } from '@dispatch/runtime';

// GitHub cannot run in CI, so these tests play GitHub's side of the API: each one scripts the
// answers GitHub gives and checks what the host sends and reports. The code host contract suite
// covers the shared behaviour against the fake and Forgejo.

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

type Answer = { status?: number; body?: unknown; headers?: Record<string, string> };
type Route = (call: Call) => Answer | undefined;

function github(routes: Route[], opts: { now?: () => number } = {}) {
  const calls: Call[] = [];
  const waits: number[] = [];
  const fetchStub = async (url: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? 'GET',
      url: String(url),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    for (const route of routes) {
      const answer = route(call);
      if (answer) {
        const status = answer.status ?? 200;
        const text = answer.body === undefined ? '' : JSON.stringify(answer.body);
        return new Response(status === 204 || status === 304 ? null : text, { status, headers: answer.headers });
      }
    }
    return new Response('{"message":"Not Found"}', { status: 404 });
  };
  const host = new GitHubCodeHost({
    appId: '12345',
    privateKey: pem,
    org: 'acme',
    fetch: fetchStub as typeof fetch,
    now: opts.now,
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
  return { host, calls, waits };
}

const on =
  (method: string, path: string | RegExp, answer: Answer | ((call: Call) => Answer)): Route =>
  (call) => {
    const url = new URL(call.url);
    const target = url.pathname + url.search;
    const matches = typeof path === 'string' ? url.pathname === path : path.test(target);
    if (call.method !== method || !matches) return undefined;
    return typeof answer === 'function' ? answer(call) : answer;
  };

/** The App endpoints every authenticated call needs first. */
function appRoutes(expiresAt: () => string = () => new Date(Date.now() + 3_600_000).toISOString()): Route[] {
  let minted = 0;
  return [
    on('GET', '/app', { body: { slug: 'dispatch-acme' } }),
    on('GET', '/orgs/acme/installation', { body: { id: 77 } }),
    on('POST', '/app/installations/77/access_tokens', () => ({
      status: 201,
      body: { token: `ghs_token_${++minted}`, expires_at: expiresAt() },
    })),
  ];
}

const pull = (overrides: Record<string, unknown> = {}) => ({
  number: 4,
  node_id: 'PR_node4',
  state: 'open',
  merged: false,
  merged_at: null,
  mergeable: true,
  merge_commit_sha: 'test-merge-sha',
  draft: false,
  title: 'D-04 Write the intro',
  head: { sha: 'head-sha', ref: 'dispatch/D-04' },
  base: { ref: 'main' },
  ...overrides,
});

describe('GitHub code host', () => {
  it('signs an App JWT that GitHub accepts: RS256, issued with drift allowance, under ten minutes', () => {
    const now = Date.UTC(2026, 11, 21, 12, 0, 0);
    const { host } = github([], { now: () => now });
    const [header, payload, signature] = host.appJwt().split('.');
    const verified = crypto.verify(
      'RSA-SHA256',
      Buffer.from(`${header}.${payload}`),
      publicKey,
      Buffer.from(signature!, 'base64url'),
    );
    assert.ok(verified, 'the signature verifies with the App public key');
    assert.deepEqual(JSON.parse(Buffer.from(header!, 'base64url').toString()), { alg: 'RS256', typ: 'JWT' });
    const claims = JSON.parse(Buffer.from(payload!, 'base64url').toString()) as { iat: number; exp: number; iss: string };
    assert.equal(claims.iss, '12345');
    assert.equal(claims.iat, now / 1000 - 60);
    assert.ok(claims.exp - claims.iat <= 600, 'GitHub rejects JWTs that live longer than ten minutes');
    assert.ok(claims.exp > now / 1000);
  });

  it('mints one installation token for concurrent callers and mints again near expiry', async () => {
    let now = Date.UTC(2026, 11, 21, 12, 0, 0);
    const { host, calls } = github(appRoutes(() => new Date(now + 60 * 60_000).toISOString()), { now: () => now });
    const tokens = await Promise.all([host.installationToken(), host.installationToken(), host.installationToken()]);
    assert.deepEqual(tokens, ['ghs_token_1', 'ghs_token_1', 'ghs_token_1']);
    assert.equal(host.botLogin, 'dispatch-acme[bot]', 'comments by the App are recognised as its own');
    const mint = calls.find((c) => c.url.endsWith('/access_tokens'))!;
    assert.match(mint.headers['Authorization']!, /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/, 'the App authenticates with its JWT');

    now += 50 * 60_000;
    assert.equal(await host.installationToken(), 'ghs_token_1', 'still ten minutes left');
    now += 6 * 60_000;
    assert.equal(await host.installationToken(), 'ghs_token_2', 'four minutes left is too close to expiry');
    assert.equal(calls.filter((c) => c.url.endsWith('/access_tokens')).length, 2);
  });

  it('gives git the installation token as x-access-token, over the web host', async () => {
    const { host } = github(appRoutes());
    const remote = await host.gitRemote('acme/book');
    assert.equal(remote.url, 'https://github.com/acme/book.git');
    assert.deepEqual(remote.auth, { username: 'x-access-token', password: 'ghs_token_1' });
    assert.equal(host.pullRequestWebUrl('acme/book', 4), 'https://github.com/acme/book/pull/4');
  });

  it('reuses a pull request it already read when GitHub answers 304 Not Modified', async () => {
    const { host, calls } = github([
      ...appRoutes(),
      on('GET', '/repos/acme/book/pulls/4', (call) =>
        call.headers['If-None-Match'] === '"v1"' ? { status: 304 } : { body: pull(), headers: { etag: '"v1"' } },
      ),
    ]);
    const first = await host.getPullRequest('acme/book', 4);
    const second = await host.getPullRequest('acme/book', 4);
    assert.deepEqual(second, first);
    const reads = calls.filter((c) => c.url.endsWith('/pulls/4'));
    assert.equal(reads.length, 2);
    assert.equal(reads[1]!.headers['If-None-Match'], '"v1"');
  });

  it('reports mergeability GitHub has not computed yet as unknown, and the merge commit only once merged', async () => {
    let current = pull({ mergeable: null });
    const { host } = github([...appRoutes(), on('GET', '/repos/acme/book/pulls/4', () => ({ body: current }))]);
    const open = await host.getPullRequest('acme/book', 4);
    assert.equal(open?.mergeable, null, 'null means ask again shortly');
    assert.equal(open?.mergeCommitSha, null, 'an open pull request has only a test merge');
    assert.equal(open?.baseBranch, 'main');

    current = pull({ state: 'closed', merged: true, merged_at: '2026-12-21T12:00:00Z', merge_commit_sha: 'landed-sha' });
    const merged = await host.getPullRequest('acme/book', 4);
    assert.equal(merged?.state, 'merged');
    assert.equal(merged?.mergeCommitSha, 'landed-sha');
  });

  it('merges a pull request directly when GitHub will not schedule it because it can already merge', async () => {
    let merged = false;
    const { host, calls } = github([
      ...appRoutes(),
      on('GET', '/repos/acme/book/pulls/4', () => ({ body: merged ? pull({ state: 'closed', merged: true }) : pull() })),
      on('POST', '/graphql', {
        body: { data: null, errors: [{ message: 'Pull request Pull request is in clean status' }] },
      }),
      on('PUT', '/repos/acme/book/pulls/4/merge', (call) => {
        merged = (call.body as { sha: string }).sha === 'head-sha';
        return merged ? { body: { merged: true } } : { status: 409, body: { message: 'Head branch was modified' } };
      }),
    ]);
    assert.equal(await host.enableAutoMerge('acme/book', 4, 'head-sha'), 'merged');
    const mutation = calls.find((c) => c.url.endsWith('/graphql'))!;
    assert.deepEqual((mutation.body as { variables: unknown }).variables, { id: 'PR_node4', sha: 'head-sha' });
  });

  it('never merges a head it was not asked to', async () => {
    const { host } = github([
      ...appRoutes(),
      on('GET', '/repos/acme/book/pulls/4', { body: pull() }),
      on('PUT', '/repos/acme/book/pulls/4/merge', { status: 409, body: { message: 'Head branch was modified' } }),
    ]);
    assert.equal(await host.mergeNow('acme/book', 4, 'stale-sha'), 'not_ready');
  });

  it('reports CI check runs as statuses next to the review status, by check name', async () => {
    const { host } = github([
      ...appRoutes(),
      on('GET', '/repos/acme/book/commits/abc/status', {
        body: { statuses: [{ context: 'dispatch/review', state: 'success', description: 'Approved', target_url: null }] },
      }),
      on('GET', '/repos/acme/book/commits/abc/check-runs', {
        body: {
          check_runs: [
            { id: 1, name: 'test', status: 'in_progress', conclusion: null, details_url: 'u1', html_url: null },
            { id: 2, name: 'lint', status: 'completed', conclusion: 'failure', details_url: 'u2', html_url: null, output: { title: '3 errors' } },
            { id: 3, name: 'docs', status: 'completed', conclusion: 'skipped', details_url: 'u3', html_url: null },
          ],
        },
      }),
    ]);
    const statuses = await host.listStatuses('acme/book', 'abc');
    const byContext = Object.fromEntries(statuses.map((s) => [s.context, [s.state, s.description]]));
    assert.deepEqual(byContext, {
      'dispatch/review': ['success', 'Approved'],
      test: ['pending', 'in_progress'],
      lint: ['failure', '3 errors'],
      docs: ['success', 'skipped'],
    });
  });

  it('waits out a rate limit as GitHub asks, then retries', async () => {
    let attempts = 0;
    const { host, waits } = github([
      ...appRoutes(),
      on('GET', '/repos/acme/book/pulls/4', () =>
        ++attempts === 1
          ? { status: 403, body: { message: 'You have exceeded a secondary rate limit' }, headers: { 'retry-after': '7' } }
          : { body: pull() },
      ),
    ]);
    assert.equal((await host.getPullRequest('acme/book', 4))?.number, 4);
    assert.deepEqual(waits, [7000]);
  });

  it('opens an ordinary pull request where the plan has no drafts, and remembers that', async () => {
    const drafts: boolean[] = [];
    const { host } = github([
      ...appRoutes(),
      on('POST', '/repos/acme/book/pulls', (call) => {
        const draft = (call.body as { draft: boolean }).draft;
        drafts.push(draft);
        return draft
          ? { status: 422, body: { message: 'Draft pull requests are not supported in this repository.' } }
          : { status: 201, body: pull() };
      }),
    ]);
    const opts = { head: 'dispatch/D-04', base: 'main', title: 'D-04', body: '', draft: true };
    await host.openPullRequest('acme/book', opts);
    await host.openPullRequest('acme/book', opts);
    assert.deepEqual(drafts, [true, false, false]);
  });
});
