import { streamSsePost, streamSseReconnect } from '../sse';

export type RunEvent = Record<string, unknown>;

export interface FollowOptions {
  onEvent: (event: RunEvent) => void;
  signal: AbortSignal;
  /** Called as soon as the server names the run, before any event arrives. */
  onRunId?: (runId: string) => void;
}

/** How to attach: start a turn with a POST that answers with its stream, or join a running one. */
export type RunSource = { kind: 'start'; url: string; body: Record<string, unknown> } | { kind: 'join'; runId: string };

const RECONNECT_ATTEMPTS = 6;

const isAbort = (err: unknown) => err instanceof DOMException && err.name === 'AbortError';

/**
 * Follows a turn's event stream until the server closes it with `run_finished`. The turn runs
 * on the server whether or not anyone follows it, so a dropped connection resumes from the last
 * event seen and nothing is shown twice. Resolves with the run id, or null if the start failed
 * before the server named the run.
 */
export async function followRun(source: RunSource, opts: FollowOptions): Promise<string | null> {
  let runId: string | null = source.kind === 'join' ? source.runId : null;
  let lastEventId: string | undefined;
  let finished = false;

  const onEvent = (event: RunEvent, id?: string) => {
    if (id) lastEventId = id;
    if (event.type === 'run_finished') finished = true;
    opts.onEvent(event);
  };

  const connect = async (): Promise<void> => {
    if (!runId && source.kind === 'start') {
      const result = await streamSsePost(source.url, source.body, onEvent, opts.signal, undefined, (id) => {
        runId = id;
        opts.onRunId?.(id);
      });
      if (result.lastEventId) lastEventId = result.lastEventId;
      return;
    }
    const next = await streamSseReconnect(runId!, lastEventId, onEvent, opts.signal);
    if (next) lastEventId = next;
  };

  for (let attempt = 0; ; attempt++) {
    try {
      await connect();
    } catch (err) {
      if (opts.signal.aborted || isAbort(err)) return runId;
      // A start the server refused, or a run it no longer knows, cannot be resumed.
      if (!runId || (err as { status?: number }).status === 404 || attempt >= RECONNECT_ATTEMPTS) throw err;
    }
    if (finished || opts.signal.aborted) return runId;
    if (attempt >= RECONNECT_ATTEMPTS) throw new Error('Lost the connection to this run.');
    await new Promise((r) => setTimeout(r, Math.min(4000, 500 * (attempt + 1))));
    if (opts.signal.aborted) return runId;
  }
}
