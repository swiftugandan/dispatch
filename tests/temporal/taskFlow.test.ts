import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { BoardTaskDTO } from '@dispatch/contracts';
import {
  FakeCodeHost,
  PostgresMcpVaultStore,
  ProjectService,
  TaskWorkspace,
  createSandboxExecutor,
} from '@dispatch/runtime';
import { createAgentActivities } from '@dispatch/worker';
import { startStubLlm } from '../e2e/stubLlm.js';
import { FakeCoordinationStore, FakeDatabaseStore, createTestConfig } from '../helpers/fakes.js';
import { InProcessOrchestrator } from '../helpers/inProcessWorkflows.js';

// The whole server-side flow, in process: Elena's turn creates tasks, specialists write files in
// real git checkouts, their work is published as pull requests on a code host, Elena reviews it,
// and it lands. Only the model (scripted) and the code host (fake, real git) stand in for
// external services.

const OWNER = 'owner-flow';

describe('task flow from request to landed change', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-flow-'));
  const db = new FakeDatabaseStore();
  const coord = new FakeCoordinationStore();
  const host = new FakeCodeHost(path.join(scratch, 'host'));
  const temporal = new InProcessOrchestrator(100);
  let stop: () => Promise<void> = async () => {};
  let projects: ProjectService;

  before(async () => {
    const stub = await startStubLlm();
    stop = stub.close;
    const config = createTestConfig({ localLlmBaseUrl: stub.baseUrl, scratchDir: scratch });
    projects = new ProjectService(db, host, config);
    temporal.bind(
      createAgentActivities({
        config,
        db,
        coord,
        vault: new PostgresMcpVaultStore(db, config.mcpCredentialKey),
        sandbox: createSandboxExecutor('node'),
        projects,
        temporal,
      }),
    );
  });

  after(async () => {
    await temporal.close();
    await stop();
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  const tasksByTitle = async () => new Map((await db.listTasks(OWNER)).map((t) => [t.title, t]));

  async function until(what: string, check: (tasks: Map<string, BoardTaskDTO>) => boolean, timeoutMs = 60_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (temporal.errors.length > 0) throw temporal.errors[0];
      const tasks = await tasksByTitle();
      if (check(tasks)) return tasks;
      if (Date.now() > deadline) {
        const summary = [...tasks.values()].map((t) => `${t.code} ${t.title}: ${t.column}/${t.landState} "${t.liveStatus}"`);
        throw new Error(`Timed out waiting for ${what}\n${summary.join('\n')}`);
      }
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  async function mainFile(filePath: string): Promise<string | null> {
    const project = await projects.ensureDefault(OWNER);
    return (await host.readFile(project.repo, 'main', filePath))?.toString('utf8') ?? null;
  }

  const ask = (message: string) =>
    temporal.sendChiefInput(OWNER, { kind: 'human', turnId: `run_${crypto.randomBytes(8).toString('hex')}`, message });

  it('lands two independent changes and finishes a task that changes no files', async () => {
    await ask(
      [
        'Please start these.',
        '>> task devon | Write the intro | Draft the intro. ;; >> write book/intro.md :: Chapter one begins.\\nIt was quiet.',
        '>> task marcus | Write the outline | Outline the book. ;; >> write book/outline.md :: 1. Intro\\n2. Middle',
        '>> task sora | Recommend a title | Suggest a title. No files needed.',
      ].join('\n'),
    );

    const tasks = await until('all three tasks to finish', (t) =>
      ['Write the intro', 'Write the outline', 'Recommend a title'].every((title) => t.get(title)?.column === 'done'),
    );
    assert.equal(tasks.get('Write the intro')?.landState, 'landed');
    assert.equal(tasks.get('Write the outline')?.landState, 'landed');
    assert.equal(tasks.get('Recommend a title')?.landState, 'no_changes');
    assert.equal(tasks.get('Recommend a title')?.prNumber ?? null, null);

    assert.equal(await mainFile('book/intro.md'), 'Chapter one begins.\nIt was quiet.\n');
    assert.equal(await mainFile('book/outline.md'), '1. Intro\n2. Middle\n');

    // Landing cleans up: no task branches or saved-progress refs are left behind.
    const project = await projects.ensureDefault(OWNER);
    const remote = await host.gitRemote(project.repo);
    const ws = await TaskWorkspace.open({
      scratchDir: scratch,
      remoteUrl: remote.url,
      auth: remote.auth,
      defaultBranch: 'main',
      branch: null,
      taskId: 'inspect',
    });
    try {
      assert.deepEqual(await ws.listRemoteRefs('refs/dispatch/wip'), []);
      assert.deepEqual(await ws.listRemoteRefs('refs/heads/dispatch'), []);
    } finally {
      ws.dispose();
    }
  });

  it('runs a plan step by step, each step starting once the one it needs has landed', async () => {
    await ask(
      [
        '>> plan Build a greeter | Sora researches, Marcus specifies, Devon builds, Nadia checks.',
        '>> step research sora | Research greetings | Find how greeters greet. ;; >> write greeter/research.md :: Greet by first name.',
        '>> step spec marcus | Specify the greeter | Write the spec. ;; >> write greeter/spec.md :: Greet by name. | after research',
        '>> step build devon | Build the greeter | Build it from the spec. ;; >> write greeter/greet.js :: export const greet = (n) => `Hi ${n}`; | after spec',
        '>> step qa nadia | Check the greeter | Review it against the spec. No files needed. | after build',
      ].join('\n'),
    );

    // Watch the whole run: a step must never start before the step it needs has settled.
    const settled = (t?: BoardTaskDTO) => t?.landState === 'landed' || t?.landState === 'no_changes';
    const started = (t?: BoardTaskDTO) => Boolean(t && t.column !== 'assigned');
    const tasks = await until('the plan to finish', (t) => {
      const research = t.get('Research greetings');
      const spec = t.get('Specify the greeter');
      const build = t.get('Build the greeter');
      assert.ok(!started(spec) || settled(research), `the spec started before the research landed: ${spec?.column}/${research?.landState}`);
      const qa = t.get('Check the greeter');
      assert.ok(!started(build) || settled(spec), `build started before the spec landed: ${build?.column}/${spec?.landState}`);
      assert.ok(!started(qa) || settled(build), `QA started before the build landed: ${qa?.column}/${build?.landState}`);
      return t.get('Build a greeter')?.column === 'done';
    }, 90_000);

    const plan = tasks.get('Build a greeter')!;
    const steps = ['Research greetings', 'Specify the greeter', 'Build the greeter', 'Check the greeter'].map((title) => tasks.get(title)!);
    assert.deepEqual(steps.map((s) => s.parentTaskId), [plan.id, plan.id, plan.id, plan.id]);
    assert.deepEqual(steps.map((s) => s.assigneeId), ['sora', 'marcus', 'devon', 'nadia']);
    assert.deepEqual(steps.map((s) => s.landState), ['landed', 'landed', 'landed', 'no_changes']);
    assert.equal(plan.assigneeId, 'none', 'the plan card has no work of its own');
    assert.equal(plan.liveStatus, 'All 4 steps done');

    assert.equal(await mainFile('greeter/spec.md'), 'Greet by name.\n');
    assert.equal(await mainFile('greeter/greet.js'), 'export const greet = (n) => `Hi ${n}`;\n');

    const buildLog = await db.listTaskLogs(OWNER, steps[2]!.id);
    assert.ok(buildLog.some((l) => l.title === `Started after ${steps[1]!.code}`), 'the build started on its own after the spec');
    const messages = await db.listMessages(OWNER);
    assert.ok(
      messages.some((m) => m.sender === 'elena' && m.content.includes(`${plan.code} Build a greeter is done`)),
      'Elena reports the finished plan',
    );
  });

  it('revises a running plan: drops a step that has not started and adds one after the build', async () => {
    // Hold finished work for a person, so the plan can be revised while its first step waits.
    const settings = await db.getWorkspaceSettings(OWNER);
    await db.saveWorkspaceSettings(OWNER, { ...settings, autoReportEnabled: false });
    let restored = false;
    try {
      await ask(
        [
          '>> plan Build a counter | Marcus specifies it, Devon builds it, Sora writes it up. | skip research: a toy counter needs none',
          '>> step spec marcus | Specify the counter | Write the spec. ;; >> write counter/spec.md :: Count up.',
          '>> step build devon | Build the counter | Build it. ;; >> write counter/count.js :: export let n = 0; | after spec',
          '>> step notes sora | Write up the counter | Write release notes. ;; >> write counter/notes.md :: Notes. | after build',
        ].join('\n'),
      );
      let tasks = await until('the spec to wait for review', (t) => t.get('Specify the counter')?.landState === 'ready');
      const plan = tasks.get('Build a counter')!;
      const spec = tasks.get('Specify the counter')!;
      const build = tasks.get('Build the counter')!;
      const notes = tasks.get('Write up the counter')!;

      await ask(
        [
          `>> revise ${plan.code} | The spec shows the counter needs a check, and no release notes.`,
          `>> drop ${notes.code}`,
          `>> add qa nadia | Check the counter | Check it against the spec. No files needed. | after ${build.code}`,
        ].join('\n'),
      );
      tasks = await until('the plan to be revised', (t) => !t.has('Write up the counter') && t.has('Check the counter'));
      const qa = tasks.get('Check the counter')!;
      assert.equal(qa.parentTaskId, plan.id);
      assert.equal(qa.dependsOnTaskId, build.id);
      assert.equal(qa.column, 'assigned', 'the added step waits for the build');
      assert.match((await db.listTaskLogs(OWNER, plan.id)).map((l) => l.title).join('\n'), /Plan revised/);

      await db.saveWorkspaceSettings(OWNER, settings);
      restored = true;
      await temporal.signalTask(OWNER, spec.id, 'reviewSignal', { verdict: 'approve', by: 'person', notes: '', redispatch: false });
      tasks = await until('the revised plan to finish', (t) => {
        const b = t.get('Build the counter');
        const q = t.get('Check the counter');
        assert.ok(q?.column === 'assigned' || b?.landState === 'landed', 'the check starts only after the build lands');
        return t.get('Build a counter')?.column === 'done';
      }, 90_000);
      assert.equal(tasks.get('Build a counter')?.liveStatus, 'All 3 steps done');
      assert.equal(await mainFile('counter/count.js'), 'export let n = 0;\n');
      assert.equal(await mainFile('counter/notes.md'), null, 'the dropped step never ran');
    } finally {
      if (!restored) await db.saveWorkspaceSettings(OWNER, settings);
    }
  });

  it('sends a conflicting change back to its author, who resolves it, and then lands it', async () => {
    await ask(
      [
        '>> task devon | Name the hero (Devon) | Name the hero. ;; >> write book/hero.md :: The hero is Ada.',
        '>> task nadia | Name the hero (Nadia) | Name the hero. ;; >> write book/hero.md :: The hero is Grace.',
      ].join('\n'),
    );

    const tasks = await until('both hero tasks to land', (t) =>
      ['Name the hero (Devon)', 'Name the hero (Nadia)'].every((title) => t.get(title)?.landState === 'landed'),
    90_000);
    const hero = await mainFile('book/hero.md');
    assert.ok(hero?.includes('The hero is Ada.'), hero ?? '');
    assert.ok(hero?.includes('The hero is Grace.'), hero ?? '');
    assert.ok(!/^(<{7}|={7}|>{7})/m.test(hero ?? ''), 'no conflict markers land');

    const logs = [
      ...(await db.listTaskLogs(OWNER, tasks.get('Name the hero (Devon)')!.id)),
      ...(await db.listTaskLogs(OWNER, tasks.get('Name the hero (Nadia)')!.id)),
    ];
    assert.ok(
      logs.some((l) => l.title === 'Merged in the latest project changes'),
      'one of the two went through a conflict',
    );
  });

  it('lands a change built on another open change right after it, retargeted to main', async () => {
    // Hold finished work for a person, so the first chapter is still open when the second starts.
    const settings = await db.getWorkspaceSettings(OWNER);
    await db.saveWorkspaceSettings(OWNER, { ...settings, autoReportEnabled: false });
    try {
      await ask('>> task devon | Draft chapter one | Draft it. ;; >> write book/ch1.md :: Ada leaves home.');
      let tasks = await until('chapter one to wait for review', (t) => t.get('Draft chapter one')?.landState === 'ready');
      const lower = tasks.get('Draft chapter one')!;

      await ask(`>> task marcus | Draft chapter two | Continue it. ;; >> write book/ch2.md :: Ada reaches the sea. | after ${lower.code}`);
      tasks = await until('chapter two to wait for review', (t) => t.get('Draft chapter two')?.landState === 'ready');
      const upper = tasks.get('Draft chapter two')!;
      assert.equal(upper.dependsOnTaskId, lower.id);

      const project = await projects.ensureDefault(OWNER);
      const upperPr = await host.getPullRequest(project.repo, upper.prNumber!);
      assert.equal(upperPr?.baseBranch, `dispatch/${lower.code}`, 'the dependent change targets the branch it builds on');
      const upperFiles = await host.compare(project.repo, `dispatch/${lower.code}`, upperPr!.headSha);
      assert.deepEqual(upperFiles.map((f) => f.path), ['book/ch2.md'], 'and shows only its own work');

      // Approving the dependent first must not land it into the other task's branch.
      await temporal.signalTask(OWNER, upper.id, 'reviewSignal', { verdict: 'approve', by: 'person', notes: '', redispatch: false });
      await until('chapter two to be approved', (t) => t.get('Draft chapter two')?.landState === 'landing');
      await new Promise((r) => setTimeout(r, 500));
      assert.equal((await host.getPullRequest(project.repo, upper.prNumber!))?.state, 'open');
      assert.equal(await mainFile('book/ch1.md'), null);

      await temporal.signalTask(OWNER, lower.id, 'reviewSignal', { verdict: 'approve', by: 'person', notes: '', redispatch: false });
      await until('both chapters to land', (t) =>
        ['Draft chapter one', 'Draft chapter two'].every((title) => t.get(title)?.landState === 'landed'),
      );
      assert.equal((await host.getPullRequest(project.repo, upper.prNumber!))?.baseBranch, 'main');
      assert.equal(await mainFile('book/ch1.md'), 'Ada leaves home.\n');
      assert.equal(await mainFile('book/ch2.md'), 'Ada reaches the sea.\n');
    } finally {
      await db.saveWorkspaceSettings(OWNER, settings);
    }
  });
});
