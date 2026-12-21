# Troubleshooting

Each entry starts with what you see, then the cause and the fix. Commands assume the compose stack (`docker compose ...`, project name `dispatch-local`).

## The stack does not start

**`forgejo-init` exits with an error, and the API and worker wait forever.**
The init job creates the `dispatch-admin` and `dispatch-bot` users, the `dispatch` organisation and the bot's API token, then writes the token to the `forgejo_secrets` volume. Read its log with `docker compose logs forgejo-init`. It is safe to run again: `docker compose up forgejo-init`. If Forgejo itself is unhealthy, `docker compose logs forgejo` usually names the problem (most often a port clash on 3100; set `FORGEJO_PORT` in `.env`).

**The API logs `CODE_HOST=forgejo needs FORGEJO_URL` or a similar message, and exits.**
Configuration is checked at start-up, and the message names the missing variable. Run `npm run setup` to fill any placeholder secrets in `.env`, then start again.

**A secret in `.env` still reads `replace-with-random-secret`.**
Run `npm run setup`. It replaces every placeholder with a random value, keeps values you have set, and never prints a secret.

## Forgejo

**A pull request link opens the Forgejo sign-in page.**
Project repositories are private. Sign in as `dispatch-admin` with `FORGEJO_ADMIN_PASSWORD` from `.env` (or `dispatch-admin-local` if you never set one); Forgejo then takes you to the pull request.

**I changed `FORGEJO_ADMIN_PASSWORD` or `FORGEJO_BOT_PASSWORD` in `.env`, and nothing changed.**
The init job applies the passwords in `.env` each time it runs: `docker compose up forgejo-init`. The bot's API token stays valid, so the API and worker need no restart.

**Checks stay "pending" forever on a project that requires CI.**
No runner is online. Start one with `docker compose --profile ci up -d forgejo-runner`, and check it under Forgejo → Site administration → Actions → Runners. The bundled runner runs jobs inside its own container under the `host` label, so a workflow needs `runs-on: host`; jobs that need their own container image (`container:`, Docker actions) need a runner with Docker, which the stack does not bundle. Until a runner is online, remove the check in Settings → Projects, and Elena's review stays the only gate.

## Landing

**A card says "Landing" for more than a minute.**
The change is approved and every required check has passed, so Dispatch merges it on its next look at the pull request, within 15 seconds. If it stays, open the pull request from the card: Forgejo shows what blocks it (usually a required check that never reported). Forgejo only acts on a merge it scheduled when a status changes; Dispatch does not depend on that and merges a ready change itself.

**A card shows "Fixing conflict".**
Another change landed first and touched the same lines. The agent receives the conflict with both sides and resolves it in a normal turn, and the change goes through review again. After two failed attempts the card shows **Needs you**.

**A card shows "Needs you".**
Two attempts in a row failed (a conflict, a failing check, or a crash). Open the card's Changes tab to see the reason and the check's log, then choose **Try again** (another attempt by the same specialist), **Take over** (open the pull request and finish it yourself) or **Discard** (close the pull request and delete the branch).

**A stacked card says "After D-12" and does not land.**
It builds on D-12 and lands after it. Approve or land D-12 first; Dispatch then retargets the stacked pull request to main and lands it. If D-12 is discarded, the stacked card shows **Needs you**: choose Try again to start it again from main.

**A card is "Waiting for you".**
Its project lands changes only after a person approves. Approve or reject it from the card's Changes tab, or change the project's landing setting in Settings → Projects.

## Plans

**A step says "After D-21" and has not started.**
It needs D-21's work and starts by itself when D-21 lands (or finishes with no file changes). If automatic dispatch is off in Settings, it shows "Ready for …" instead; start it from the card.

**A plan card stays in In Progress although its steps look finished.**
A plan completes when each of its steps has landed or finished with no file changes. A step that shows **Needs you** holds the plan open; the plan's chip names it. Discarded steps no longer count.

## Agents

**A card shows "Working" but nothing changes in the Changes tab.**
The agent has not written a file yet; it is reading or planning. "Saved N s ago" appears with the first change. If the worker stops, the next attempt continues from the last save.

**Deleting a card does nothing, or the card stays on "Closing its change…".**
The card's workflow cannot make progress. Find it in Temporal UI (http://localhost:8233) by the task id: a workflow that keeps failing with `NON_DETERMINISTIC_ERROR` started before its workflow code changed. On a local stack, terminate it (`docker compose exec temporal temporal workflow terminate --workflow-id task_… --address temporal:7233`) and delete the card again.

**Sora says web search is unavailable, or pages fail with a certificate error.**
`OFFLINE_MODE=true` turns web access off; the stack's default is on. A certificate error such as "unable to get issuer certificate" means the network re-signs HTTPS (a TLS-inspecting proxy): export the proxy's CA chain, root included, to a PEM file and set `EXTRA_CA_CERTS_FILE` (see the README, "Agent web access"), then `docker compose up -d --force-recreate dispatch-api dispatch-worker searxng`. Check search itself with `docker compose exec dispatch-worker node -e "fetch('http://searxng:8080/search?q=test&format=json').then(r=>r.json()).then(d=>console.log(d.results.length, d.unresponsive_engines))"`: engines listed as unresponsive name the problem.

**A card says "Model provider is busy".**
The model provider answered with a rate limit (HTTP 429) and asked for a pause. Dispatch waits for the pause the provider asks for, at most 60 s, and tries again, up to five times; the card says how long each wait is. If the provider still refuses after five tries, the model library takes over and can wait several minutes before its next try. A card that stays on this message for long means the deployment needs a higher rate limit or fewer agents running at once.

## Contributing

**Changing workflow code.**
Temporal replays a running workflow's history against the current code, so a change to `packages/workflows` breaks workflows that are already running. Put changing logic in activities, which do not replay (plan progress lives in `apps/worker/src/plans.ts` for this reason). Once Dispatch runs anywhere that matters, guard workflow changes with `patched()`; on a local stack, terminate the running workflows instead.

## Tests

**`tests/integration/codeHost.test.ts` skips the Forgejo or GitHub suites.**
They run only when their environment variables are set; see the top of the file. Against the stack's Forgejo:

```bash
FORGEJO_TEST_URL=http://localhost:3100 \
  FORGEJO_TEST_TOKEN="$(docker run --rm -v dispatch-local_forgejo_secrets:/s alpine cat /s/forgejo-token)" \
  node --import tsx --test tests/integration/codeHost.test.ts
```

Each suite creates its own repository and deletes it afterwards.

**A full-stack run without a model.**
`node --import tsx tests/e2e/stubLlm.ts 11999` serves a scripted OpenAI-compatible model. Start the stack with `LOCAL_LLM_BASE_URL=http://host.docker.internal:11999/v1 LOCAL_LLM_API_KEY=stub DEFAULT_CHIEF_MODEL=stub DEFAULT_WORKER_MODEL=stub`; the header of `stubLlm.ts` lists the directives it understands.
