# Shared project workspaces on throwaway compute

Status: built (revision 5; the implementation status below records what differs from the proposal). Audience: anyone implementing multi-agent work on one project.

Decisions taken so far:

- Pull requests on a code host are the landing mechanism.
- Forgejo, running inside the Dispatch stack, is the first and default host. GitHub follows.
- A task lands as soon as its required checks pass (`land_mode = on_ready`). Approval is optional per project.
- The bar is production quality in architecture, code, UI/UX, developer experience and agent experience. Section 14 states what that means here.
- Compute is stateless and disposable (twelve-factor), so the API and workers can run on serverless or autoscaled container platforms. Section 12 states what that requires.

## Implementation status

Kept current while the design is built, so anyone can resume from facts.

Spike results (Forgejo 13.0.5 from `code.forgejo.org/forgejo/forgejo:13`; runner `code.forgejo.org/forgejo/runner:11`):

- [x] Non-interactive bootstrap works: `forgejo admin user create`, then `POST /users/{bot}/tokens` with basic auth and scopes.
- [x] Pushes to `refs/dispatch/wip/<task>/<attempt>` are accepted and are not branches (they do not appear as branches or start workflows).
- [x] Branch protection blocks direct pushes and direct API merges to `main`, even for the repository owner.
- [x] `merge_when_checks_succeed` waits for every required status context and merges once they all succeed.
- [x] Required status contexts accept glob patterns (`ci / *`).
- [x] Actions jobs report the context `<workflow name> / <job> (<event>)`, for example `ci / test (pull_request)`.
- [x] The runner works in host mode (`labels host:host`), with no Docker-in-Docker.
- [x] `GET /compare/{base}...{head}`, `/raw/{path}?ref=<sha>` and `/git/trees/<sha>` work for any commit SHA, including hidden-ref checkpoints.
- [x] Webhook delivery to a private host on the compose network works with `[webhook] ALLOWED_HOST_LIST = private,loopback`.

Design adjustments from the spikes and later feedback:

- Work is not always code. Research, writing and similar projects have no CI, so `dispatch/review` (Elena's review) is a required status on every project; CI contexts are added on top for projects that have them. "Land as soon as checks pass" therefore means "as soon as Elena's automatic review and any CI pass", with no human step.
- Agents writing prose use one sentence per line, so line-based merges work on documents.
- A task that changes no files skips the PR and finishes on review.
- The bot account owns the `dispatch` organisation (it must create repositories and set protection). Branch protection still blocks it from pushing or merging to `main` directly, as verified above.

Build progress:

- [x] Phase 0: server-side orchestration
- [x] Phase 1: git workspaces on Forgejo
- [x] Phase 2: landing on Forgejo
- [x] Phase 3: GitHub host (`GitHubCodeHost`), unit-tested against scripted GitHub answers. Not yet run against github.com: the contract suite runs against it when `GITHUB_TEST_*` is set. Merge queues are not supported yet; the repositories Dispatch creates have none.
- [x] Phase 4: awareness, Elena's overlap check, and stacked tasks with retargeting
- [x] End-to-end with the scripted model (`tests/e2e/stubLlm.ts`): independent tasks land; a conflict is resolved and lands; a research task finishes with no changes; an `on_approval` project waits for a person; a failing check reaches "Needs you" and Discard closes the PR; a stacked task lands after its base and is retargeted to `main`.
- [x] End-to-end with a live model (Azure OpenAI): a research note and two code tasks with tests landed; "Saved N s ago" and the live diff update while the agent works.

Findings while building, each handled in the code:

- Forgejo answers a merge request with 405 "Please try again later" while it rechecks a pull request after a push or retarget. `ForgejoCodeHost` retries with backoff.
- Forgejo reports `mergeable: false` for a moment after every push. A conflict is only acted on once git itself fails to merge the two branches; otherwise the workflow keeps waiting.
- Forgejo reports every work-in-progress (`WIP:`) pull request as unmergeable, so its mergeability is treated as unknown.
- A merge Forgejo schedules only runs when a status changes. One scheduled after the last status arrived (for example straight after a retarget) never runs. Once every required check has passed and the PR is mergeable at the expected head, Dispatch merges directly (`CodeHost.mergeNow`); branch protection still applies.
- Forgejo's compare endpoint lists files per commit, so the Changes tab compares trees instead.
- Scheduled merge needs branch protection with status checks; every project has it (`dispatch/review` is always required).
- Private repositories answer signed-out visitors with 404; `REQUIRE_SIGNIN_VIEW` sends them to the sign-in page instead, and back to the PR.
- GitHub will not schedule auto-merge on a pull request that can already merge ("clean status"); `GitHubCodeHost` merges those directly. GitHub reports CI as check runs, which are read as statuses by check name. Whether github.com accepts pushes to `refs/dispatch/wip/*` is not yet verified; the contract suite's checkpoint test checks it.
- Task codes are never reused: a per-owner counter (`task_counters`) issues them, so a deleted card's code never names a second branch.
- The runner runs jobs in host mode (`runs-on: host`), with no Docker-in-Docker; jobs that need a container image need a runner with Docker.

- The checkpoints of one turn are squashed into a single commit when the turn ends, written with the turn's summary and dated from the last checkpoint so a retry produces the same commit. Without this, `main` collected every "Work in progress" save (nine for one small task). Turns that contain a merge (a conflict fix, or commits a person pushed) keep their history, and the hidden checkpoint refs are still deleted after the push. This refines D8.
- npm writes its cache and debug logs under `HOME`, which is the working directory, so the exclude file also lists `.npm/` and `npm-debug.log*`.
- A test suite that starts a Node process per test needs more than 20 s in the VM, and agents trimmed tests to fit. Sandbox commands may now run for two minutes.
- A finished card's workflow has nothing left to close, so deleting a landed card deletes it directly instead of signalling its workflow (which may have been retired).

- TypeScript projects had no type checker: the VM has no network to install one, so agents shipped "strict" code that was never checked. The guest image now carries `typescript` and `@types/node` globally, with a root `/node_modules/@types` link that every project under `/workspace` sees. `tsc` takes about a minute in the emulated VM.
- A provider rate limit (429) with a long `Retry-After` left a card on "starting…" for minutes. The model library (libfx) waits about 5 minutes after a 429 whatever `Retry-After` says, so Dispatch now retries the request itself after the pause the provider asks for (at most 60 s, up to five times) and shows each wait on the card and in the activity log.
- Agents' reports were the start of everything they said in a turn; the report is now what they say after their last tool call, or their deliverable summary.

Plans, as built: triage sizes each card, and work that needs more than one specialty becomes a plan (`plan_task`). The plan card (`tasks.parent_task_id` on each step) has no assignee or work of its own and tracks progress. Each step has one owner and at most one dependency (`depends_on_task_id`). A step without a dependency starts at once; a waiting step sits in Assigned and starts when its dependency lands, from `main`, because that work is now there. This progression runs in activities (`apps/worker/src/plans.ts`, called from the landing activities), never in workflow code, so it can change without breaking running workflows. The plan moves to Done when every step that was not discarded has landed or finished without changes, and Elena posts a summary. Every plan starts with research by Sora unless Elena states why the work needs none; `plan_task` refuses a plan whose steps do not all build on her step. Reviews report and never fix: a finding that belongs to another specialty becomes a new step for that specialist, followed by a check, with at most two fix-and-check rounds before the person decides. Specialists see the whole plan in their orientation and may add "Plan notes"; Elena revises steps that have not started with `revise_plan` (add, change, reorder, drop; cycles are refused), and a discarded step sends the steps waiting for it to "Needs you".

Stacked tasks, as built: a task that builds on another (`depends_on_task_id`, set by Elena's `dependsOn`) starts from that task's branch and targets it. It never merges while stacked. When the base lands, Dispatch retargets the PR to the default branch before deleting the base branch, then lands it normally. If the base is discarded, the stacked task goes to "Needs you". The host is the authority on the base's state, so a base that merged before the database recorded it is still seen as landed.

## 1. Problem

Dispatch runs each task in a sandbox that is created for the run and destroyed afterwards. That part is right: a worker or VM can die at any moment and nothing of value is lost, as long as the work was saved somewhere else.

Today "somewhere else" is a per-task folder in the object store (`owner/task/path`). Two consequences follow.

1. Agents on different tasks cannot build on one project. Each task starts from an empty folder, so a second agent cannot see or extend what the first one produced.
2. If tasks were pointed at one shared folder, the sync would corrupt it. `syncBackToStore` uploads every file whose hash differs from the hydrated baseline and deletes every file that is missing locally. Two sessions that start from the same folder and finish at different times silently overwrite or delete each other's files, and nothing detects it.

Goals:

- G1. A sandbox is disposable. Killing it at any point loses at most the last few seconds of work.
- G2. One task cannot damage another task's work in progress.
- G3. Work reaches the shared project only through a checked, atomic step. A conflict is reported to an agent instead of being overwritten.
- G4. The project has a history, so any change can be inspected and reverted.
- G5. Nothing depends on one particular machine, and the browser is not part of the control loop.
- G6. Agents can work on repositories a team already has, under the review rules the team already uses.
- G7. The API and workers hold no state between requests or activities. All durable state lives in backing services (Postgres, Temporal, the code host, object storage), so compute can scale to zero, scale out, and be replaced at any moment.

Non-goals: real-time co-editing of one file, agents sharing a live filesystem, building a git host.

## 2. Current state

| Area | Today |
|---|---|
| Task storage | Object store prefix per `(owner, task)`; at most 60 files, 5 MB, 256 KB per write (`WORKSPACE_LIMITS`). |
| Hydrate | `openSession` downloads the whole task folder into a temp dir and records a hash per file. |
| Sync | `syncBackToStore` uploads changed files and deletes removed ones. Whole file, last writer wins. Symlinks are skipped. |
| Checkpoint cadence | The worker flushes mid-turn at most every 3 s, and once at turn end. |
| Retry | Temporal retries an activity up to 3 times; a retry re-hydrates from the task folder. |
| Orchestration | Client-driven. The tab that starts a run moves the card to In Review when it finishes (`workerRunner.ts`), and Elena's approve, revise and move decisions are applied by the browser (`chiefRunner.ts`). With no tab open, a finished run leaves the card stuck. |
| Sandbox commands | Allowlist without `sh`, `git` or `npm`; 2 minutes maximum per command (default 10 s); no network. |
| Project concept | None. `tasks` belongs to an `owner` only. |

## 3. Design in one paragraph

Each project is a git repository on a code host: Forgejo by default, running in the Dispatch stack, or GitHub for teams that work there. Each task works on a branch, `dispatch/<code>`, and has a pull request. The sandbox receives a plain working directory with no `.git` in it; the worker runs git on the host with the git directory outside the sandbox. Mid-turn checkpoints go to a hidden ref per attempt; the PR branch moves once per turn. The PR is a draft while the agent works and is marked ready when the task reaches In Review. Marking the PR ready enables auto-merge, and the host lands it as soon as the required checks pass, so the code host provides the atomic landing step, the checks, branch protection, the review UI and the history. A conflict or failed check sends the task back to its agent with the details. A long-running Temporal workflow per task owns all of this, so nothing depends on a browser tab.

```mermaid
flowchart LR
  subgraph Host[Code host: GitHub or Forgejo]
    B[branch dispatch/D-01]
    PR[Pull request]
    M[main]
    CI[Required checks]
  end
  subgraph Dispatch
    TW[TaskLifecycleWorkflow per task]
    W[Worker activity: git on the host]
    S[Sandbox: plain working dir, no .git]
  end
  TW -- start turn --> W
  W -- write files --> S
  S -- read files --> W
  W -- "checkpoint: hidden ref" --> Host
  W -- "end of turn: push branch" --> B
  B --> PR
  TW -- "ready / approve / auto-merge" --> PR
  CI --> PR
  PR -- merge --> M
  PR -- "status, reviews, conflicts (poll or webhook)" --> TW
```

## 4. Decisions

**D1. Server-side task orchestration comes first.** A `TaskLifecycleWorkflow` (one per task, long-running) owns the card's lifecycle: it starts agent turns, moves the card, reacts to Elena's decisions and to PR events, and starts follow-up turns. The browser only sends signals (start, steer, approve, move) and renders state. Everything below depends on this: enabling auto-merge when a task finishes, cancelling it on a revision request, and sending a conflict back to the agent cannot rely on an open tab.

**D2. Git runs on the host; the sandbox never contains `.git`.** The worker clones into its own directory and checks out into the sandbox directory with `GIT_DIR` and `GIT_WORK_TREE`. The guest keeps no network and no credentials, and the allowlist does not change. The worker's git runs with `core.hooksPath` pointing at an empty directory, `core.symlinks=false`, `protocol.allow` limited to the host's scheme (`http` inside the compose network for the bundled Forgejo, `https` otherwise), and a scrubbed environment, so repository content cannot run code on the worker. Agents get read-only host-side tools (`git_log`, `git_diff`, `git_status`).

**D3. The pull request is the unit of landing, behind a narrow host interface.**

```ts
interface CodeHost {
  cloneCredentials(project): Promise<{ url: string; token: string; expiresAt: Date }>;
  openDraftPullRequest(project, branch, title, body): Promise<{ number: number; url: string }>;
  markReady(project, pr): Promise<void>;
  enableAutoMerge(project, pr, method: 'merge'): Promise<void>;   // or enqueue in merge queue
  mergeNow(project, pr, expectedHeadSha): Promise<'merged' | 'head_moved' | 'not_mergeable'>;
  getStatus(project, pr): Promise<PullRequestStatus>;               // mergeable, checks, reviews, merged
  listReviewComments(project, pr, since): Promise<ReviewComment[]>;
  setCheck(project, sha, name, state, summary): Promise<void>;      // e.g. dispatch/review
  comment(project, pr, body): Promise<void>;
  compare(project, baseSha, headSha): Promise<FileChange[]>;       // Changes tab
  readTree(project, sha, dir): Promise<TreeEntry[]>;               // Browse
  readFile(project, sha, path): Promise<FileContent>;
  close(project, pr, deleteBranch: boolean): Promise<void>;
}
```

Implementations: `forgejo` (phase 1), `github` (phase 3), and an in-process fake backed by bare repositories on disk for tests. Only this interface knows about a vendor API.

**D4. Merge commits, not squash.** Merge commits keep the task branch an ancestor of `main`, which keeps dependent tasks and recovery checks simple. `git log --first-parent main` reads as one entry per task. Projects that require squash can set it, at the cost of dependent tasks (section 8).

**D5. The host performs landing.** When the PR is ready (D6), Dispatch enables auto-merge (or enqueues the PR in the merge queue when the repository has one). The host merges once required checks and reviews pass. Hosts without auto-merge use `mergeNow` with the head SHA Dispatch expects, which fails if the branch moved, and Dispatch retries after the next status read. Dispatch takes no locks.

**D6. A task lands as soon as its required checks pass.** The default `land_mode` is `on_ready`: when the agent finishes, the PR is marked ready and auto-merge is enabled at once, so branch protection and the required checks are the gate. Elena still reviews every task, in parallel with CI. If she requests changes before the host merges, Dispatch cancels auto-merge and starts a revision turn. If the PR has already landed, her notes become a follow-up task linked to the original. A project can choose `on_approval` instead, which waits for Elena's (or a person's) approval before enabling auto-merge.

One rule keeps `on_ready` safe: nothing lands unchecked. A project whose branch protection requires no checks (for example, a Forgejo stack without a runner) automatically requires the `dispatch/review` status, so Elena's approval becomes the gate. The project settings page says so in plain words.

**D7. Elena's approval is a check, not a review.** A host does not let the PR author approve its own PR, and the app is the author. Elena's verdict is the `dispatch/review` commit status: pending while she reviews, success on approval, failure on a revision request. It is required only under `on_approval`, or when the project has no other required checks (D6). If the team wants a person to approve, branch protection requires a human review as well, and Dispatch waits for it.

**D8. Checkpoints go to hidden per-attempt refs; the PR branch moves once per turn.** Pushing the PR branch every 3 s would fire `synchronize` events and CI runs hundreds of times per task. Mid-turn checkpoints are pushed to `refs/dispatch/wip/<task>/<attempt>`, which the host does not show as a branch and which do not trigger workflows. At the end of each turn the worker pushes the latest checkpoint to `dispatch/<code>`. (Phase 1 starts with a spike to confirm that Forgejo, and later GitHub, accept pushes to this ref namespace and do not run workflows for them; the fallback is a single `dispatch-wip/<code>` branch, with a recommended `branches-ignore` filter for teams whose workflows run on every push.)

**D9. Attempts are fenced through the database.** Each activity attempt claims the task at start: `UPDATE tasks SET active_attempt = $me`. A checkpoint first pushes its commit to its own ref (no other process writes that ref), then records it with `UPDATE tasks SET wip_sha = $sha WHERE id = $t AND active_attempt = $me`. A stale attempt that kept running after its heartbeat timed out updates zero rows and stops. A retry hydrates from `wip_sha` in the database, never from whichever ref was pushed last. The turn-end branch push uses `--force-with-lease` against the branch SHA stored in the database, under the same condition.

**D10. One default project per owner.** A task created outside any project belongs to the owner's default project (one repository), as a branch in it. There is no repository per task.

**D11. Compute is stateless; the code host and the database hold the state.** Workers keep a clone only for the length of one activity, in ephemeral scratch space. The API never clones: the Changes tab, Browse and history read through the host's API (`compare`, `readTree`, `readFile`), which works for any commit, including hidden-ref checkpoints. Every value that must survive a process (checkpoint SHA, branch SHA, attempt, land state) is in Postgres or on the host. See section 12.

## 5. Data model

One migration.

```
projects
  id text pk
  owner_id text fk users
  name text
  host text                       -- github | forgejo
  repo text                       -- owner/name on the host
  default_branch text default 'main'
  land_mode text default 'on_ready'      -- on_ready | on_approval (D6)
  required_checks jsonb           -- CI contexts required on top of dispatch/review
  limits jsonb                    -- per-task change limits, checkout limits (section 9)
  is_default boolean              -- one per owner
  created_at, updated_at

tasks: add
  project_id text fk projects     -- not null
  branch text                     -- dispatch/<code>
  pr_number integer null
  base_sha text                   -- default-branch commit the task last synced with
  branch_sha text null            -- last pushed PR branch head
  wip_sha text null               -- latest checkpoint commit
  active_attempt text null        -- fencing token (D9)
  land_state text default 'open'  -- open | ready | awaiting_person | landing | landed | conflicted
                                  -- | check_failed | needs_person | no_changes | discarded
  touched_paths jsonb             -- changed paths vs base_sha, for overlap hints
  saved_at timestamptz null       -- last checkpoint, for "Saved N s ago"
  depends_on_task_id text null    -- the task this one builds on (stacked)

task_counters                     -- per owner; task codes are issued from here and never reused
  owner_id text pk
  last_number integer
```

As built, every project uses merge commits (D4), so there is no `merge_method`, and the GitHub App's installation is looked up from the organisation, so there is no `installation_id`.

The host stores the commits, reviews and history. The database stores only what Dispatch needs to drive the workflow and to answer board queries without calling the host.

## 6. Flows

### 6.1 Task lifecycle (owned by `TaskLifecycleWorkflow`)

```mermaid
stateDiagram-v2
  [*] --> open: assigned
  open --> ready: agent finishes turn
  ready --> open: Elena or reviewer requests changes
  ready --> landing: on_ready (default)
  ready --> awaiting_person: Elena approves (on_approval)
  awaiting_person --> landing: a person approves
  ready --> no_changes: turn changed no files
  landing --> landed: host merges PR
  landing --> conflicted: PR not mergeable
  landing --> check_failed: required check fails
  landing --> open: Elena requests changes before merge
  landed --> [*]: follow-up task if Elena requests changes after merge
  conflicted --> open: agent turn with conflict details
  check_failed --> open: agent turn with check output
  conflicted --> needs_person: second failed attempt
  check_failed --> needs_person: second failed attempt
  needs_person --> open: Try again
  needs_person --> discarded: Discard
  open --> discarded: task deleted or abandoned
  discarded --> [*]
```

Every arrow back to `open` starts a new agent turn with the reason as steering. After two failed attempts at the same conflict or check, the card is flagged "needs a person" instead.

### 6.2 Start or retry a turn

1. Claim the task (`active_attempt`, D9).
2. Get short-lived credentials for the project's repository from the host (`cloneCredentials`).
3. If the task has no branch yet, create `dispatch/<code>` from the default branch and record `base_sha`.
4. Clone into the worker's clone directory (section 9) as a partial clone (`--filter=blob:none`), fetch `wip_sha` if set, and check it out (or the branch head) into the sandbox directory.
5. If the branch head contains commits that are not in `wip_sha`, a person pushed to the branch between turns. Start from the branch head instead, and tell the agent which commits arrived and what they changed. If a person pushes during a turn, the turn-end lease fails; the workflow merges the two lines in a temporary worktree and gives any conflict to the next turn.
6. Open the sandbox on that directory.

A retry after a crash runs the same steps and resumes from the last recorded checkpoint.

### 6.3 Checkpoint (every few seconds during a turn)

1. Apply Dispatch's ignore rules (section 9) and enforce the per-task change limits against `base_sha`.
2. `git add -A`, commit with the specialist as author. Skip when nothing changed.
3. Push to `refs/dispatch/wip/<task>/<attempt>`.
4. Record `wip_sha` and `touched_paths` under the fencing condition.

The existing throttle stays: one flush in flight, a 3 s minimum interval, and a final flush at turn end.

### 6.4 End of turn

1. Final checkpoint.
2. Push `wip_sha` to `dispatch/<code>` with `--force-with-lease` against `branch_sha`; record the new `branch_sha`.
3. If there is no PR, open a draft PR titled `D-01: <task title>` whose body links to the card. If the turn finished the task, mark the PR ready, set `dispatch/review` to pending, and (under `on_ready`) enable auto-merge; the card moves to In Review.

### 6.5 Review

Elena reviews from the board as today, but her decision is a signal to the workflow. Approve sets `dispatch/review` to success (and, under `on_approval`, enables auto-merge). Request changes sets it to failure, cancels auto-merge if the PR has not merged, and starts a turn with her notes; if it has merged, it opens a linked follow-up task. Review comments that people leave on the PR are read on each webhook or status poll and given to the agent as steering on its next turn, so a team can review in the host's UI as well.

### 6.6 Landing

The host merges when its rules are satisfied. Dispatch watches the status (section 7) and records `landed`, links the merge commit on the card, deletes the task's hidden refs, and lets the host delete the branch. Because merged state is read from the host, a crash at any point during landing is recovered by the next status read: there is no "did my push go through" ambiguity.

Before marking a PR ready, the worker refuses a tree that still contains conflict markers in files it merged, so an unresolved conflict cannot land even if checks are weak.

### 6.7 Conflicts

When the PR reports it cannot merge:

1. In a temporary worktree on the worker (with full history for the two branches, deepening the partial clone as needed), merge the default branch into `dispatch/<code>`.
2. Commit the result with git's conflict markers in place, push it as a checkpoint and to the branch, and set `base_sha` to the merged default-branch commit.
3. Start a turn with the list of conflicted paths and the subjects of the commits that came in from the default branch, so the agent knows what changed and why.

### 6.8 Failed checks

When a required check fails, the workflow fetches the check's summary and the tail of its log, and starts a turn with them. This is the same path as a conflict. CI runs on the host's runners with network and dependency installs, which the sandbox cannot provide.

## 7. Events from the host

The bundled Forgejo sends webhooks to the API over the compose network, and the API signals the task's workflow, so Dispatch reacts within a second. GitHub cannot reach a Dispatch running behind NAT, so for GitHub the workflow polls each open PR on a Temporal timer: every 15 s while a PR is landing or awaiting checks, every few minutes otherwise, with conditional requests, which GitHub does not count against the rate limit when nothing changed. A deployment with a public URL registers a GitHub webhook as well. On every host the poll stays as a backstop against lost webhooks. GitHub computes `mergeable` lazily, so a `null` value means "ask again shortly".

## 8. Reducing conflicts, and dependent tasks

- **Overlap check at assignment.** Elena compares a new task's likely paths with other open tasks' `touched_paths` in the same project. A strong overlap produces a warning on the card or a sequencing decision. This is advice, not a lock.
- **Awareness for agents.** A read-only tool `list_project_activity` returns code, title, assignee, PR link and `touched_paths` for each open task in the project.
- **Dependent tasks.** Task B can branch from `dispatch/A` and open its PR against that branch. When A lands, Dispatch retargets B's PR to the default branch. This relies on merge commits (D4); with squash merges, B is rebased instead and may need a conflict turn.

## 9. Workspace limits on real repositories

The current limits (60 files, 5 MB) describe a task's whole workspace and cannot apply to an existing repository. They are replaced by two sets of per-project limits:

- **Checkout limits:** maximum tree size and file count that a task may check out (defaults around 200 MB and 20,000 files). Larger repositories use sparse checkout of the paths the task names, with Elena choosing the paths at assignment.
- **Change limits:** what one task may change relative to `base_sha` (files changed, bytes added, largest file). These are enforced at each checkpoint and replace the sandbox's whole-tree quota checks.

The sandbox's file tools keep their per-write and preview limits. Listing tools page their output.

Disk: clones live in ephemeral scratch space (`SCRATCH_DIR`, default the platform's temp directory) and are deleted when the activity ends. On serverless platforms this space is often memory-backed and counted against the instance's memory, so the worker's memory limit must cover the concurrency limit times (checkout limit + VM memory). The worker refuses a checkout that would exceed its remaining scratch budget, and the task is retried on another instance. Partial and sparse checkouts keep the common case small. How the unkernel `nodeFs` mount performs on a large tree is unmeasured; phase 1 measures it.

Ignore rules: Dispatch appends its own exclude file (`node_modules/`, `__pycache__/`, `.venv/`, `dist/`, `build/`, `*.pyc`, `.DS_Store`, `.npm/`, `npm-debug.log*`) through `core.excludesFile`, which the agent cannot edit, in addition to the repository's `.gitignore`.

## 10. Failure behaviour on throwaway compute

| Event | Effect | Recovery |
|---|---|---|
| Sandbox VM crashes | Files since the last checkpoint are lost (seconds). | Next attempt checks out `wip_sha`. |
| Worker pod killed mid-turn | Heartbeat times out; Temporal retries. | Same as above. |
| Stale attempt keeps running | Its checkpoints push to its own ref; the database update fails. | It stops on its first failed fence; its ref is cleaned up at landing. |
| Crash between commit and push | Commit exists only in the lost clone. | Work since the previous recorded checkpoint is lost. |
| Crash during the turn-end branch push | Branch may or may not have moved. | Lease against `branch_sha` makes the retry safe either way. |
| Host merges while Dispatch is down | Nothing is lost. | Next poll sees `merged` and records it. |
| Two tasks become mergeable together | Host serializes merges (queue or auto-merge); the second may become unmergeable. | Conflict turn, if the merges really overlap. |
| Worker receives `SIGTERM` | Running turns are interrupted. | Final checkpoint within the grace period; Temporal reschedules; the next instance resumes from it. |
| Code host unavailable | Checkpoints and status reads fail. | Logged once; retried on the next flush or poll. The agent keeps working in the VM, and the turn-end flush retries. |
| Task abandoned or deleted | PR and branch remain. | Workflow closes the PR and deletes the branch and hidden refs. |

## 11. Security

- **Forgejo bot account.** The `dispatch` account has write access only to project repositories, cannot change branch protection, and its token is scoped to repository and issue operations. It is not an administrator.
- **GitHub App, scoped per repository.** Permissions: contents write, pull requests write, checks write, metadata read. Installation tokens are minted per turn, expire within an hour, and stay on the worker. The sandbox has no credentials and no network.
- **Branch protection is the authority on landing.** The default branch requires the PR flow, the configured checks, and (optionally) human review. Dispatch's app is not allowed to bypass protection, so a bug in Dispatch cannot push to the default branch.
- **Repository content cannot run code on the worker.** See the git settings in D2. Checkpoints reject symlinks and any path under `.git/`. Paths pass the existing `normalizeWorkspaceRelPath` checks.
- **Provenance.** Every commit is authored as the specialist with a `Dispatch-Task: D-01` trailer, and every PR links to its card.
- **Prompt input from the host.** PR review comments and check logs are given to the agent as untrusted data, in the same way as tool output today.

## 12. Stateless compute (twelve-factor)

The API and workers are designed to run on serverless or autoscaled container platforms. These rules apply to every phase:

- **No local state between units of work.** A worker activity clones, works and deletes its scratch space within one activity. The API keeps no caches that affect correctness. Any instance can serve any request or activity, so instances scale out, scale to zero and are replaced freely.
- **Backing services are attached by URL.** Postgres, Temporal, the code host, object storage and the LLM endpoint are configured by environment variables. Forgejo is a backing service like Postgres: bundled in compose for local use, and replaced in the cloud by a hosted Forgejo or by GitHub, with no code change.
- **Fast start and graceful shutdown.** The sandbox guest image is baked into the container image at build time, so start-up downloads nothing. On `SIGTERM` a worker stops taking activities, takes a final checkpoint of each running turn within the platform's grace period (about 10 s on most serverless platforms), records it under the fencing rule, and exits. Temporal reschedules the activity on another instance, which resumes from that checkpoint.
- **Event delivery fits scale-to-zero.** In the cloud the API has a public URL, so the code host's webhooks are the primary signal; the API verifies the signature, signals the task's workflow idempotently, and returns. Timers in Temporal replace any in-process polling loop. Polling remains only as a backstop and for a local Dispatch that GitHub cannot reach.
- **Workers scale on queue depth.** Temporal workers are long-polling processes, so a platform that scales on HTTP traffic alone does not suit them. They run on a platform that can scale on Temporal task-queue backlog, or keep a minimum of one instance. Each worker's concurrency limit matches its memory (section 9).
- **Build, release, run.** One image per commit for API and worker, configured only by environment. The Forgejo bootstrap and database migrations run as one-off admin processes.
- **Logs are event streams.** Structured JSON to stdout, as today, with the task code and PR number on every line.
- **Parity.** The `CodeHost` contract tests run against the fake, Forgejo and GitHub, so the local default and the cloud host behave the same for everything Dispatch relies on.

## 13. Forgejo, the default host

Dispatch's default is "100% local", so the first host runs inside the stack. Locally, Forgejo starts with the other services as a backing service with its own database and volume; in the cloud it is any reachable Forgejo instance, or the project uses GitHub. Its API is Gitea-compatible and covers repositories, PRs, merge with an expected head SHA, scheduled merge when checks succeed, branch protection and commit statuses.

- **Bootstrap with no manual steps.** A one-shot `forgejo-init` container (like `minio-init`) creates the admin account, a `dispatch` bot account, a scoped access token for it, and the owner's default project repository. Credentials follow the twelve-factor rule: they reach the API and worker only through environment variables. `npm run setup` generates the bot credentials into `.env` once, `forgejo-init` creates the account and token from them idempotently, and nobody copies a secret by hand. In the cloud the same variables come from the platform's secret manager.
- **Auto-merge.** Forgejo schedules the merge for when checks succeed (`merge_when_checks_succeed`). Where that is unavailable, Dispatch uses `mergeNow` with the expected head SHA (`head_commit_id`) and retries after the next status read. There is no merge queue, so two PRs can pass checks against an older `main`; the second then fails mergeability or its checks, which sends it to a conflict or check turn.
- **Checks.** A Forgejo Actions runner runs in the `ci` compose profile, running jobs in host mode (`runs-on: host`), so the host's Docker socket is never mounted; jobs that need their own container image need a runner with Docker. Workflows use the GitHub Actions syntax, so a project's CI moves to GitHub with only its `runs-on` label changed. Without the runner, the safety rule in D6 makes Elena's review the gate.
- **Events.** Forgejo reaches Dispatch on the compose network, so it sends webhooks to the API, which signals the workflow at once. The poll stays as a backstop.
- **Human access.** Forgejo's web UI is published on its own port, and people can clone, review and push like any git remote (section 14.2).


## 14. Product experience

The design succeeds only if three groups find it obvious: people on the board, developers running and extending Dispatch, and the agents themselves.

### 14.1 Board UI/UX

Git terms stay out of the main flow. People see tasks, changes and checks; branches, SHAs and refs appear only in a details panel and in links to Forgejo.

- **Projects.** A project switcher in the workspace header; the board shows one project at a time. "New project" asks for a name and creates the repository. Every owner starts with one project, so a new user never sees an empty switcher.
- **Card status.** Columns stay as they are (Backlog, Assigned, In Progress, In Review, Done). Each card in progress or review carries one status chip that answers "what is happening": *Working*, *Checks running (2 of 3)*, *Checks failed*, *Fixing conflict*, *Waiting for review*, *Merging*, *Landed*. Failures that need a person read *Needs you* and sort to the top.
- **Changes tab.** The Files tab becomes **Changes**: a file tree of what the task changed, with a side-by-side diff, plus a **Browse** toggle for the whole project at the task's latest checkpoint. A small "Saved 3 s ago" indicator replaces any notion of sync.
- **Checks panel.** Each check with its state and duration; a failed check expands to the failing step and the last lines of its log, with "Open in Forgejo" for the rest.
- **Activity log.** PR events appear in plain language: "Opened for review", "Checks passed", "Landed in main", "Conflict with D-03; Sora is resolving it".
- **Needs you.** A card that failed twice offers three actions: **Retry** (another agent turn), **Take over** (assign to me; shows how to clone the branch), and **Discard**.
- **Project page.** History (one entry per landed task, newest first, each linking its card and PR), open work with touched areas, and settings: land mode, required checks (read from branch protection, with a link to change them), and change limits. The settings page states the effective gate in one sentence, for example "Tasks land when CI passes" or "Tasks land when Elena approves (this project has no CI checks)".
- **Elena's chat.** Elena reports landings, failures and overlaps in the chat, and her messages link to the cards.

### 14.2 Developer and operator experience

- **One command.** `npm run setup` (once) then `docker compose up` brings up Forgejo with the rest; `--profile ci` adds the runner. The README lists the URLs (board, Forgejo, Temporal) and the bootstrap credentials.
- **Configuration.** `CODE_HOST=forgejo|github`, `FORGEJO_URL`, and for GitHub `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY`. Everything else is per project in the UI. Misconfiguration fails at start-up with a message that names the variable.
- **Working alongside agents.** Every task branch is a normal branch. A developer can `git clone` the project from Forgejo, check out `dispatch/D-04`, push a fix between turns, and the next turn starts from it (6.2). Reviewing in Forgejo's UI is fully supported: PR comments reach the agent.
- **Local development without Docker.** The test fake implements `CodeHost` over bare repositories on disk, so the worker and API run and test without Forgejo.
- **Observability.** Metrics for checkpoint latency and failures, time from ready to landed, conflict and check-failure rates, retries per task, and host API errors; logs carry the task code and PR number. A Grafana panel ships with the observability profile.
- **Documentation.** This design doc, an ADR for each decision in section 4, a README section, and a troubleshooting page (bootstrap failed, runner offline, PR stuck in "Merging").

### 14.3 Agent experience

An agent should feel it is working in an ordinary repository with a helpful reviewer, and should never have to manage git.

- **The workspace is the repository.** The agent's files are the project at its branch, so it reads existing code, follows its conventions and runs its scripts. Saving is automatic; there are no commit or push tools.
- **Orientation at the start of each turn.** The prompt includes a short project brief (README excerpt, top-level tree, languages, how to run checks if the repository says), the task, and a **reason for this turn** block when it is a follow-up: the conflicted files and the incoming commit subjects, or the failed check with its failing step and log tail, or the reviewer's comments with file and line.
- **Read-only git insight.** `git_status`, `git_diff` (against the base), and `git_log` run on the host and return compact output.
- **Change summary.** A `set_change_summary` tool records what changed and why. It becomes the PR description and the merge commit message, so the agent writes for reviewers once.
- **Conflicts as a task, with guardrails.** `list_conflicts` returns the conflicted files and hunks. If the agent tries to finish with conflict markers still present, the finish tool fails with the list of remaining markers, so the agent fixes them in the same turn.
- **Limits that teach.** A change over the limits fails the checkpoint with a message that states the limit and the next step, for example "This change touches 64 files; the project allows 40. Split the work or ask Elena to raise the limit."
- **Awareness.** `list_project_activity` shows what other agents are changing, so an agent can avoid editing a file another task is rewriting.
- **Elena's tools.** Create projects, assign tasks with the paths they will likely touch, see overlap warnings when assigning, and read PR status and check results for any task.

## 15. Delivery plan

Each phase ships on its own and leaves the system working.

0. **Server-side orchestration.** `TaskLifecycleWorkflow` owns card state, run start and finalization, and Elena's decisions; the browser sends signals only. This also fixes the existing "Run disconnected" class of problems. Includes graceful `SIGTERM` handling in the worker. No git yet.
1. **Git workspaces on Forgejo.** Forgejo and `forgejo-init` in compose, `CodeHost` with `forgejo` and the test fake, projects (one default per owner) and the project switcher, clone and checkout with the git hardening, hidden-ref checkpoints with fencing, turn-end branch push, draft PRs, the new limits and scratch volume, the Changes tab, and the agent's git insight tools. Starts with the hidden-ref spike.
2. **Landing on Forgejo.** Ready-for-review, auto-merge under `on_ready`, `dispatch/review` and the "nothing lands unchecked" rule, webhooks plus polling, conflict and failed-check turns with their agent guardrails, PR comments as steering, status chips, checks panel, Needs you, and the project page. Adds the `ci` profile with the runner.
3. **GitHub.** GitHub App, `github` host, merge queue support, polling for stacks without a public URL.
4. **Awareness and dependent tasks.** `list_project_activity`, Elena's overlap check, stacked PRs with retargeting.

## 16. Testing

- **Host contract tests.** One suite exercises the `CodeHost` interface. It runs against the fake and a Forgejo container on every CI run, and against a GitHub test repository when a token is configured (nightly, from phase 3).
- **Fencing.** Two attempts on one task run concurrently against the fake; only the current attempt's checkpoints are recorded, and a retry resumes from them.
- **Conflict path.** Two tasks edit the same lines; the second gets a conflict turn with markers, resolves it, and lands. Delete-versus-modify surfaces the same way.
- **Disposability.** Send `SIGTERM` to a worker mid-turn; the final checkpoint is recorded and another worker resumes from it. Run two API instances behind one address and confirm any can serve any request.
- **Crash points.** Kill the activity during checkpoint, during the turn-end push, and while landing; assert the recovery in section 10.
- **Security.** A repository containing a hook, a symlink, a `.gitattributes` filter reference, or a `.git` path neither runs code on the worker nor writes outside the work directory.
- **End to end.** In the compose stack with Forgejo, two agents edit different files of one project and both land; two agents edit the same file and the second resolves a conflict.
- **Sandbox tests** already run real programs in both runtimes; reuse them against a checked-out tree.

## 17. Alternatives considered

- **A hand-built versioned store in Postgres and S3.** Reimplements storage, merge, history and garbage collection that git does well. Rejected.
- **Bare repositories with Dispatch's own landing step.** Works, but rebuilds what a code host gives for free (checks on real runners, branch protection, review UI, merge queue) and cannot use a team's existing repositories. Kept only as the test fake.
- **Git inside the sandbox.** Needs network and credentials near agent code, git in the guest, and a `.git` directory inside the synced tree. Rejected in favour of git on the host.
- **Shared mutable workspace with locks.** A killed agent holds its lock until a timeout, and there is no isolation or history. Rejected.
- **Checkpointing directly to the PR branch.** Simple, but fires CI on every checkpoint. Rejected in favour of hidden refs (D8).

## 18. Open questions

1. Should human PR review be required by default on new projects, or left to each team's branch protection?
2. What CI budget is acceptable per task? This decides whether intermediate turns should skip the branch push, pushing only when the task reaches In Review.
3. Should people be able to create a project from an existing repository on day one (import into Forgejo, or connect a GitHub repository in phase 3), or only new repositories?
