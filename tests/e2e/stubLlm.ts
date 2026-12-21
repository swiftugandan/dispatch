/**
 * A scripted, OpenAI-compatible model for deterministic end-to-end runs. It plays Elena and the
 * specialists by following directives written into messages and task descriptions:
 *
 *   >> task <assignee> | <title> | <description>      (in a message to Elena: create and start a task;
 *                                                       " ;; " separates lines of the description; end
 *                                                       with " | after <code>" to build on that task)
 *   >> write <path> :: <content>                       (in a task description: the specialist writes a
 *                                                       file; "\n" is a line break in the content)
 *   >> plan <title> | <summary>                        (in a message to Elena: plan new work in the steps
 *     [ | skip research: <reason>]
 *   >> step <key> <assignee> | <title> | <description>  that follow; end a step with " | after <key>" to
 *                                                       start it when that step is done)
 *   >> revise <plan code> | <reason>                    (in a message to Elena: revise a running plan with
 *   >> drop <step code>                                  the drop and add lines that follow; an added step
 *   >> add <key> <assignee> | <title> | <description>   may end with " | after <step code or key>")
 *
 * On a worker report Elena approves every submitted task. On a conflict the specialist reads each
 * conflicted file and resolves it by keeping both sides. Run it standalone with
 * `node --import tsx tests/e2e/stubLlm.ts [port]`, or start it in-process with `startStubLlm`.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

type ChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string | Array<{ type: string; text?: string }> | null;
  tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
};

type Action = { tool: string; args: Record<string, unknown> } | { text: string };

function textOf(message: ChatMessage | undefined): string {
  if (!message?.content) return '';
  if (typeof message.content === 'string') return message.content;
  return message.content.map((p) => p.text ?? '').join('');
}

/** Messages of the current turn: everything after the last user message. */
function currentTurn(messages: ChatMessage[]): { prompt: string; after: ChatMessage[] } {
  let idx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === 'user') {
      idx = i;
      break;
    }
  }
  return { prompt: textOf(messages[idx]), after: messages.slice(idx + 1) };
}

function writeDirectives(text: string): Array<{ path: string; content: string }> {
  const out: Array<{ path: string; content: string }> = [];
  for (const line of text.split('\n')) {
    const match = /^>> write (\S+) :: (.*)$/.exec(line.trim());
    if (match) out.push({ path: match[1]!, content: `${match[2]!.replace(/\\n/g, '\n')}\n` });
  }
  return out;
}

/** Keeps both sides of every conflict, dropping the markers. */
function resolveConflicts(text: string): string {
  return text
    .split('\n')
    .filter((line) => !/^(<{7}|={7}|>{7})( |$)/.test(line))
    .join('\n');
}

function workerPlan(prompt: string, after: ChatMessage[]): Action {
  const toolResults = after.filter((m) => m.role === 'tool');
  const step = toolResults.length;
  const steps: Array<(previous: string) => Action> = [];

  const conflict = /contain conflict markers[^\n]*:\n((?:- .+\n?)+)/.exec(prompt);
  if (conflict) {
    const paths = conflict[1]!.split('\n').map((l) => l.replace(/^- /, '').trim()).filter(Boolean);
    for (const filePath of paths) {
      steps.push(() => ({ tool: 'read_file', args: { path: filePath } }));
      steps.push((previous) => {
        let content = '';
        try {
          content = String((JSON.parse(previous) as { content?: string }).content ?? '');
        } catch {
          content = previous;
        }
        return { tool: 'write_file', args: { path: filePath, content: resolveConflicts(content) } };
      });
    }
    steps.push(() => ({ tool: 'list_conflicts', args: {} }));
  } else {
    for (const write of writeDirectives(prompt)) {
      steps.push(() => ({ tool: 'write_file', args: { path: write.path, content: write.content } }));
    }
  }
  const title = /Assigned Task: (\S+) — (.*)/.exec(prompt);
  const label = title ? `${title[1]} ${title[2]}` : 'the task';
  if (steps.length > 0) {
    steps.push(() => ({ tool: 'set_change_summary', args: { summary: `Changes for ${label}.` } }));
  }
  steps.push(() => ({
    tool: 'submit_deliverable',
    args: { summary: `Completed ${label}.`, markdown: `# ${label}\n\nDone as briefed.\n` },
  }));

  if (step < steps.length) {
    const previous = textOf(toolResults[toolResults.length - 1]);
    return steps[step]!(previous);
  }
  return { text: `Completed ${label}.` };
}

function chiefPlan(prompt: string, after: ChatMessage[]): Action {
  const step = after.filter((m) => m.role === 'tool').length;
  const actions: Action[] = [];
  if (prompt.includes('Internal Team Report')) {
    const submitted = /→ (\S+) "[^"]*" \[SUBMITTED TO IN REVIEW\]/g;
    for (const match of prompt.matchAll(submitted)) {
      actions.push({ tool: 'review_task', args: { taskId: match[1], verdict: 'approve', chiefNotes: 'Looks right. Approved.' } });
    }
    if (actions.length === 0) return { text: 'Noted the reports; nothing to approve.' };
  } else {
    const plan = /^>> plan ([^|]+) \| ([^|]*?)(?: \| skip research: (.*))?$/m.exec(prompt);
    if (plan) {
      const steps = [...prompt.matchAll(/^>> step (\S+) (\w+) \| ([^|]+) \| ([^|]*?)(?: \| after (\S+))?$/gm)].map((m) => ({
        key: m[1],
        assigneeId: m[2],
        title: m[3]!.trim(),
        description: m[4]!.split(' ;; ').join('\n'),
        ...(m[5] ? { after: m[5] } : {}),
      }));
      actions.push({
        tool: 'plan_task',
        args: {
          title: plan[1]!.trim(),
          description: plan[2]!.trim(),
          summary: plan[2]!.trim(),
          steps,
          ...(plan[3] ? { skipResearch: plan[3].trim() } : {}),
        },
      });
    }
    const revise = /^>> revise (\S+) \| (.*)$/m.exec(prompt);
    if (revise) {
      const add = [...prompt.matchAll(/^>> add (\S+) (\w+) \| ([^|]+) \| ([^|]*?)(?: \| after (\S+))?$/gm)].map((m) => ({
        key: m[1],
        assigneeId: m[2],
        title: m[3]!.trim(),
        description: m[4]!,
        ...(m[5] ? { after: m[5] } : {}),
      }));
      const drop = [...prompt.matchAll(/^>> drop (\S+)$/gm)].map((m) => m[1]);
      actions.push({ tool: 'revise_plan', args: { plan: revise[1], reason: revise[2]!.trim(), add, drop } });
    }
    for (const line of prompt.split('\n')) {
      const match = /^>> task (\w+) \| ([^|]+) \| ([^|]*?)(?: \| after (\S+))?$/.exec(line.trim());
      if (!match) continue;
      actions.push({
        tool: 'create_task',
        args: {
          title: match[2]!.trim(),
          description: match[3]!.split(' ;; ').join('\n'),
          priority: 'medium',
          assigneeId: match[1],
          chiefNotes: 'Go ahead.',
          dispatchImmediately: true,
          ...(match[4] ? { dependsOn: match[4] } : {}),
        },
      });
    }
    if (actions.length === 0) return { text: 'Understood. Nothing to start.' };
  }
  return step < actions.length ? actions[step]! : { text: `Done: ${actions.length} action(s).` };
}

export function planReply(body: { messages: ChatMessage[]; tools?: unknown[] }): Action {
  const system = textOf(body.messages.find((m) => m.role === 'system'));
  const { prompt, after } = currentTurn(body.messages);
  if (!body.tools || body.tools.length === 0) return { text: 'OK' };
  if (system.includes('You report ONLY to Elena')) return workerPlan(prompt, after);
  return chiefPlan(prompt, after);
}

let callCounter = 0;

function respond(res: http.ServerResponse, body: { model?: string; stream?: boolean }, action: Action): void {
  const model = body.model ?? 'stub';
  const id = `chatcmpl-${++callCounter}`;
  const created = Math.floor(Date.now() / 1000);
  const toolCall =
    'tool' in action
      ? { id: `call_${callCounter}`, type: 'function', function: { name: action.tool, arguments: JSON.stringify(action.args) } }
      : null;
  const usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };

  if (!body.stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id,
        object: 'chat.completion',
        created,
        model,
        choices: [
          {
            index: 0,
            message: toolCall
              ? { role: 'assistant', content: null, tool_calls: [toolCall] }
              : { role: 'assistant', content: (action as { text: string }).text },
            finish_reason: toolCall ? 'tool_calls' : 'stop',
          },
        ],
        usage,
      }),
    );
    return;
  }

  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  const chunk = (delta: Record<string, unknown>, finish: string | null, extra: Record<string, unknown> = {}) =>
    res.write(
      `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`,
    );
  chunk({ role: 'assistant' }, null);
  if (toolCall) {
    chunk({ tool_calls: [{ index: 0, ...toolCall }] }, null);
    chunk({}, 'tool_calls', { usage });
  } else {
    chunk({ content: (action as { text: string }).text }, null);
    chunk({}, 'stop', { usage });
  }
  res.write('data: [DONE]\n\n');
  res.end();
}

export async function startStubLlm(port = 0): Promise<{ baseUrl: string; close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url?.endsWith('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'stub', object: 'model' }] }));
      return;
    }
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
      res.writeHead(404);
      res.end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          model?: string;
          stream?: boolean;
          messages: ChatMessage[];
          tools?: unknown[];
        };
        respond(res, body, planReply(body));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: err instanceof Error ? err.message : String(err) } }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(port, '0.0.0.0', resolve));
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.argv[2] ?? 11999);
  void startStubLlm(port).then(({ baseUrl }) => {
    process.stdout.write(`stub LLM listening on ${baseUrl}\n`);
  });
}
