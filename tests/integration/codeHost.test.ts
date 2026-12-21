import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { DEFAULT_PROJECT_LIMITS } from '@dispatch/contracts';
import {
  ChangeLimitError,
  FakeCodeHost,
  ForgejoCodeHost,
  GitHubCodeHost,
  REVIEW_CONTEXT,
  TaskWorkspace,
  wipRef,
  type CodeHost,
} from '@dispatch/runtime';

// One contract, every host. Every test runs against the in-process fake; set FORGEJO_TEST_URL and
// FORGEJO_TEST_TOKEN (a bot token for a running Forgejo, e.g. the compose one) to run the same
// tests against Forgejo, and GITHUB_TEST_APP_ID, GITHUB_TEST_PRIVATE_KEY_FILE and GITHUB_TEST_ORG
// to run them against GitHub. The task workflow relies on exactly these behaviours.

const author = { name: 'Devon (Dispatch)', email: 'devon@agents.dispatch.invalid' };
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-contract-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value as T;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

function codeHostContract(name: string, makeHost: () => CodeHost | null, removeRepository?: (repo: string) => Promise<void>) {
  const host = makeHost();
  describe(`code host contract: ${name}`, { skip: host ? false : 'host not configured' }, () => {
    const h = host!;
    let repo = '';
    after(async () => {
      if (repo && removeRepository) await removeRepository(repo);
    });

    const open = async (taskId: string, branch: string | null = null) => {
      const remote = await h.gitRemote(repo);
      return TaskWorkspace.open({
        scratchDir: scratch,
        remoteUrl: remote.url,
        auth: remote.auth,
        defaultBranch: 'main',
        branch,
        taskId,
        author,
      });
    };

    it('creates a protected repository with an initial commit', async () => {
      repo = await h.ensureRepository({
        name: `contract-${crypto.randomBytes(3).toString('hex')}`,
        description: 'Contract test',
        defaultBranch: 'main',
      });
      await h.protectBranch(repo, 'main', [REVIEW_CONTEXT]);
      assert.equal(await h.ensureRepository({ name: repo.split('/')[1]!, description: 'again', defaultBranch: 'main' }), repo);
      const commits = await h.listCommits(repo, 'main', 5);
      assert.equal(commits.length, 1);
    });

    it('round-trips saved progress through a hidden ref into a fresh checkout', async () => {
      const ws = await open('task-a');
      try {
        const base = await ws.defaultHead('main');
        await ws.checkout(base);
        fs.writeFileSync(path.join(ws.workDir, 'notes.md'), 'First sentence.\nSecond sentence.\n');
        const saved = await ws.checkpoint({ base, message: 'wip', author, limits: DEFAULT_PROJECT_LIMITS });
        assert.ok(saved.sha);
        assert.deepEqual(saved.changedPaths, ['notes.md']);
        await ws.push(saved.sha!, wipRef('task-a', 'attempt-1'), { force: true });
      } finally {
        ws.dispose();
      }

      // A different machine: nothing but the remote.
      const fresh = await open('task-a');
      try {
        const refs = await fresh.listRemoteRefs('refs/dispatch/wip/task-a');
        assert.deepEqual(refs, [wipRef('task-a', 'attempt-1')]);
        const sha = await fresh.revParse('refs/remotes/wip/attempt-1');
        assert.ok(sha, 'the hidden ref was fetched');
        await fresh.checkout(sha!);
        assert.equal(fs.readFileSync(path.join(fresh.workDir, 'notes.md'), 'utf8'), 'First sentence.\nSecond sentence.\n');
        await fresh.deleteRemoteRef(wipRef('task-a', 'attempt-1'));
        assert.deepEqual(await fresh.listRemoteRefs('refs/dispatch/wip/task-a'), []);
      } finally {
        fresh.dispose();
      }
    });

    it('refuses symlinks and changes over the project limits', async () => {
      const ws = await open('task-limits');
      try {
        const base = await ws.defaultHead('main');
        await ws.checkout(base);
        fs.symlinkSync('/etc/passwd', path.join(ws.workDir, 'leak'));
        fs.writeFileSync(path.join(ws.workDir, 'ok.txt'), 'fine\n');
        const saved = await ws.checkpoint({ base, message: 'wip', author, limits: DEFAULT_PROJECT_LIMITS });
        assert.deepEqual(saved.changedPaths, ['ok.txt']);
        assert.equal(fs.existsSync(path.join(ws.workDir, 'leak')), false);

        fs.writeFileSync(path.join(ws.workDir, 'big.bin'), Buffer.alloc(2048, 1));
        await assert.rejects(
          ws.checkpoint({ base, message: 'wip', author, limits: { ...DEFAULT_PROJECT_LIMITS, maxFileBytes: 1024 } }),
          ChangeLimitError,
        );
      } finally {
        ws.dispose();
      }
    });

    let firstPr = 0;
    let secondPr = 0;
    let secondHead = '';

    it('holds a pull request until the review status passes, then merges it', async () => {
      const branches: Array<{ branch: string; text: string }> = [
        { branch: 'dispatch/C-01', text: 'Title from C-01\n' },
        { branch: 'dispatch/C-02', text: 'Title from C-02\n' },
      ];
      const heads: string[] = [];
      for (const { branch, text } of branches) {
        const ws = await open(branch);
        try {
          const base = await ws.defaultHead('main');
          await ws.checkout(base);
          fs.writeFileSync(path.join(ws.workDir, 'title.txt'), text);
          const saved = await ws.checkpoint({ base, message: `Write ${branch}`, author, limits: DEFAULT_PROJECT_LIMITS });
          await ws.push(saved.sha!, `refs/heads/${branch}`, { leaseSha: null });
          heads.push(saved.sha!);
        } finally {
          ws.dispose();
        }
      }
      const pr1 = await h.openPullRequest(repo, { head: branches[0]!.branch, base: 'main', title: 'C-01', body: 'One', draft: false });
      const pr2 = await h.openPullRequest(repo, { head: branches[1]!.branch, base: 'main', title: 'C-02', body: 'Two', draft: true });
      assert.equal((await h.getPullRequest(repo, pr2.number))?.mergeable, null, 'a draft has no reliable mergeability');
      await h.updatePullRequest(repo, pr2.number, { draft: false });
      assert.equal((await h.getPullRequest(repo, pr2.number))?.title, 'C-02');
      firstPr = pr1.number;
      secondPr = pr2.number;
      secondHead = heads[1]!;
      assert.equal((await h.findOpenPullRequest(repo, branches[0]!.branch))?.number, pr1.number);

      await h.setStatus(repo, heads[0]!, { context: REVIEW_CONTEXT, state: 'pending', description: 'Waiting for review' });
      assert.equal(await h.enableAutoMerge(repo, pr1.number, heads[0]!), 'scheduled');
      await new Promise((r) => setTimeout(r, 1500));
      assert.equal((await h.getPullRequest(repo, pr1.number))?.state, 'open', 'a pending review blocks the merge');

      await h.setStatus(repo, heads[0]!, { context: REVIEW_CONTEXT, state: 'success', description: 'Approved' });
      const statuses = await h.listStatuses(repo, heads[0]!);
      assert.equal(statuses.find((s) => s.context === REVIEW_CONTEXT)?.state, 'success');
      // Forgejo merges scheduled pull requests when a status changes; the fake on the next read.
      const merged = await waitFor('the pull request to merge', async () => {
        const pr = await h.getPullRequest(repo, pr1.number);
        return pr?.state === 'merged' ? pr : null;
      });
      assert.ok(merged.mergeCommitSha);
    });

    it('reports a conflict, which a merge with markers turns into an ordinary change', async () => {
      const pr = await waitFor('mergeability', async () => {
        const current = await h.getPullRequest(repo, secondPr);
        return current && current.mergeable === false ? current : null;
      });
      assert.equal(pr.state, 'open');

      const ws = await open('dispatch/C-02', 'dispatch/C-02');
      try {
        const main = await ws.defaultHead('main');
        await ws.checkout(secondHead);
        const merged = await ws.mergeWithMarkers(main, 'Merge main into dispatch/C-02', author);
        assert.deepEqual(merged.conflictedPaths, ['title.txt']);
        assert.deepEqual(ws.unresolvedConflicts(['title.txt']), ['title.txt']);
        await ws.push(merged.sha, 'refs/heads/dispatch/C-02', { leaseSha: secondHead });

        fs.writeFileSync(path.join(ws.workDir, 'title.txt'), 'Title from C-01 and C-02\n');
        const resolved = await ws.checkpoint({ base: main, message: 'Resolve', author, limits: DEFAULT_PROJECT_LIMITS });
        assert.deepEqual(ws.unresolvedConflicts(['title.txt']), []);
        await ws.push(resolved.sha!, 'refs/heads/dispatch/C-02', { leaseSha: merged.sha });

        const files = await h.compare(repo, main, resolved.sha!);
        assert.deepEqual(files.map((f) => [f.path, f.status]), [['title.txt', 'modified']]);
        const after = await h.readFile(repo, resolved.sha!, 'title.txt');
        assert.equal(after?.toString('utf8'), 'Title from C-01 and C-02\n');
        await waitFor('the conflict to clear', async () => (await h.getPullRequest(repo, secondPr))?.mergeable === true);
      } finally {
        ws.dispose();
      }
    });

    it('rejects a push that would overwrite commits it has not seen', async () => {
      const ws = await open('stale', 'dispatch/C-02');
      try {
        const main = await ws.defaultHead('main');
        await ws.checkout(main);
        fs.writeFileSync(path.join(ws.workDir, 'other.txt'), 'x\n');
        const saved = await ws.checkpoint({ base: main, message: 'Stale', author, limits: DEFAULT_PROJECT_LIMITS });
        await assert.rejects(ws.push(saved.sha!, 'refs/heads/dispatch/C-02', { leaseSha: secondHead }));
      } finally {
        ws.dispose();
      }
    });

    it('stacks a pull request on another task branch and retargets it once that one lands', async () => {
      const write = async (branch: string, from: string | null, file: string) => {
        const ws = await open(branch, from);
        try {
          const start = from ? (await ws.revParse(`refs/remotes/origin/${from}`))! : await ws.defaultHead('main');
          await ws.checkout(start);
          fs.writeFileSync(path.join(ws.workDir, file), `${file} line\n`);
          const saved = await ws.checkpoint({ base: start, message: `Write ${file}`, author, limits: DEFAULT_PROJECT_LIMITS });
          await ws.push(saved.sha!, `refs/heads/${branch}`, { leaseSha: null });
          return saved.sha!;
        } finally {
          ws.dispose();
        }
      };
      const lowerHead = await write('dispatch/S-01', null, 'chapter-1.md');
      const upperHead = await write('dispatch/S-02', 'dispatch/S-01', 'chapter-2.md');
      const lower = await h.openPullRequest(repo, { head: 'dispatch/S-01', base: 'main', title: 'S-01', body: '', draft: false });
      const upper = await h.openPullRequest(repo, { head: 'dispatch/S-02', base: 'dispatch/S-01', title: 'S-02', body: '', draft: false });
      assert.equal((await h.getPullRequest(repo, upper.number))?.baseBranch, 'dispatch/S-01');
      assert.deepEqual(
        (await h.compare(repo, lowerHead, upperHead)).map((f) => f.path),
        ['chapter-2.md'],
        'the stacked change shows only its own work',
      );

      await h.setStatus(repo, lowerHead, { context: REVIEW_CONTEXT, state: 'success', description: 'Approved' });
      await h.enableAutoMerge(repo, lower.number, lowerHead);
      await waitFor('the lower pull request to merge', async () => (await h.getPullRequest(repo, lower.number))?.state === 'merged');

      // The review passed while the change was stacked. Once retargeted, no status changes again,
      // so Dispatch merges it directly; a scheduled merge would wait for a change that never comes.
      await h.setStatus(repo, upperHead, { context: REVIEW_CONTEXT, state: 'success', description: 'Approved' });
      await h.updatePullRequest(repo, upper.number, { base: 'main' });
      assert.equal((await h.getPullRequest(repo, upper.number))?.baseBranch, 'main');
      assert.deepEqual((await h.compare(repo, 'main', upperHead)).map((f) => f.path), ['chapter-2.md']);
      await waitFor('the retargeted pull request to be mergeable', async () => (await h.getPullRequest(repo, upper.number))?.mergeable === true);
      assert.equal(await h.mergeNow(repo, upper.number, lowerHead), 'not_ready', 'a stale head is never merged');
      assert.equal(await h.mergeNow(repo, upper.number, upperHead), 'merged');
      assert.equal((await h.getPullRequest(repo, upper.number))?.state, 'merged');
      const files = await h.readTree(repo, 'main');
      assert.ok(files.some((e) => e.path === 'chapter-1.md') && files.some((e) => e.path === 'chapter-2.md'));
    });

    it('reads trees, comments and closes pull requests', async () => {
      const tree = await h.readTree(repo, 'main');
      assert.ok(tree.some((e) => e.path === 'title.txt' && e.type === 'blob'));
      await h.comment(repo, secondPr, 'Looks close.');
      const comments = await h.listComments(repo, secondPr);
      assert.ok(comments.some((c) => c.body === 'Looks close.' && c.author === h.botLogin));
      await h.closePullRequest(repo, secondPr);
      assert.equal((await h.getPullRequest(repo, secondPr))?.state, 'closed');
      assert.ok(firstPr > 0);
    });
  });
}

codeHostContract('fake', () => new FakeCodeHost(fs.mkdtempSync(path.join(scratch, 'fake-host-'))));
const forgejoUrl = process.env['FORGEJO_TEST_URL'];
const forgejoToken = process.env['FORGEJO_TEST_TOKEN'];
codeHostContract(
  'forgejo',
  () =>
    forgejoUrl && forgejoToken
      ? new ForgejoCodeHost({ baseUrl: forgejoUrl, publicUrl: forgejoUrl, org: process.env['FORGEJO_TEST_ORG'] || 'dispatch', token: forgejoToken })
      : null,
  // Dispatch never deletes repositories, so the contract has no call for it; the test cleans up directly.
  async (repo) => {
    await fetch(`${forgejoUrl}/api/v1/repos/${repo}`, { method: 'DELETE', headers: { Authorization: `token ${forgejoToken}` } });
  },
);

// A GitHub App installed on a test organisation, with Administration write so the test can
// remove its repository afterwards.
const githubApp = process.env['GITHUB_TEST_APP_ID'];
const githubKeyFile = process.env['GITHUB_TEST_PRIVATE_KEY_FILE'];
const githubOrg = process.env['GITHUB_TEST_ORG'];
const githubHost =
  githubApp && githubKeyFile && githubOrg
    ? new GitHubCodeHost({ appId: githubApp, privateKeyFile: githubKeyFile, org: githubOrg, apiUrl: process.env['GITHUB_TEST_API_URL'] })
    : null;
codeHostContract(
  'github',
  () => githubHost,
  async (repo) => {
    const token = await githubHost!.installationToken();
    await fetch(`${process.env['GITHUB_TEST_API_URL'] ?? 'https://api.github.com'}/repos/${repo}`, {
      method: 'DELETE',
      headers: { Authorization: `token ${token}`, 'User-Agent': 'dispatch-contract-test' },
    });
  },
);
