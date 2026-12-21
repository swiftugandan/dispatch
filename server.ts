import crypto from 'crypto';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createFxEngine, getBackendInfo, type FxEngineTurn, type FxFetch, type FxTool } from 'libfx/node';
import {
  ACTOR_ROSTER,
  COLUMN_ORDER,
  WORKER_IDS,
  type BoardTaskDTO,
  type ChiefBoardMutation,
  type ColumnId,
  type PriorityLevel,
  type WorkerActorId,
  type WorkerReportDTO,
} from './src/shared/types.ts';
import {
  extractVerifiedUser,
  requireFirebaseAuth,
  type AuthenticatedRequest,
} from './server/firebaseAuth.ts';
import {
  deleteTaskWorkspace,
  deleteWorkspaceFile,
  listWorkspaceFiles,
  readWorkspaceFile,
  readWorkspaceFileBuffer,
  runSandboxCode,
  runSandboxCommand,
  writeWorkspaceFile,
  type SandboxLanguage,
} from './server/workspaceSandbox.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MODEL_ID = 'gemini-helium';
const PORT = 3000;

// In-memory registry of currently running worker turns so Elena can steer them live via libfx
const activeWorkerTurns = new Map<
  string,
  {
    actorId: WorkerActorId;
    turn: FxEngineTurn;
    startedAt: number;
  }
>();

function createAiStudioFetch(): FxFetch {
  return async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set('User-Agent', 'aistudio-build');
    return globalThis.fetch(input, {
      ...init,
      headers,
      redirect: init?.redirect ?? 'manual',
    });
  };
}

function getApiKey(): string {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please verify your API key in Settings > Secrets.',
    );
  }
  return key;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(parseInt(dec, 10)));
}

function isBlockedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === 'metadata.google.internal'
  ) {
    return true;
  }
  const ipv4 = lower.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:')) {
    return true;
  }
  return false;
}

function assertSafePublicUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL. Provide a full https:// or http:// URL.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http:// and https:// URLs are allowed.');
  }
  if (isBlockedHost(parsed.hostname)) {
    throw new Error('Private or local network URLs are blocked.');
  }
  return parsed;
}

function getDateAnchor(): string {
  const now = new Date();
  const endDate = now.toISOString().slice(0, 10);
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const weekday = now.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  const readable = now.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
  return `Current Date Anchor: ${weekday}, ${readable} (${endDate} UTC). Last 7 days window: ${weekAgo} through ${endDate}.`;
}

async function fetchWithTimeout(url: string, timeoutMs = 8000): Promise<globalThis.Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await globalThis.fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': 'DispatchAgentBot/1.0 (+https://fx.sh)',
        Accept: 'text/html,application/xhtml+xml,application/xml,application/json,text/plain;q=0.9,*/*;q=0.5',
      },
      redirect: 'follow',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function runLiveWebSearch(query: string): Promise<{
  query: string;
  asOf: string;
  newsArticles: Array<{ title: string; source: string; publishedAt: string; url: string }>;
  techDiscussions: Array<{ title: string; publishedAt: string; points: number; url: string; hnUrl: string }>;
}> {
  const cleanQuery = query.trim();
  const encoded = encodeURIComponent(cleanQuery);

  const [rssOutcome, hnOutcome] = await Promise.allSettled([
    (async () => {
      const rssUrl = `https://news.google.com/rss/search?q=${encoded}&hl=en-US&gl=US&ceid=US:en`;
      const resp = await fetchWithTimeout(rssUrl, 8000);
      if (!resp.ok) throw new Error(`News RSS HTTP ${resp.status}`);
      const xml = await resp.text();
      const items: Array<{ title: string; source: string; publishedAt: string; url: string }> = [];
      const itemRegex = /<item>([\s\S]*?)<\/item>/g;
      let match: RegExpExecArray | null;
      while ((match = itemRegex.exec(xml)) !== null && items.length < 10) {
        const block = match[1];
        const titleRaw = block.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '';
        const linkRaw = block.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? '';
        const pubRaw = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] ?? '';
        const sourceRaw = block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] ?? '';
        const title = decodeXmlEntities(titleRaw).trim();
        const url = decodeXmlEntities(linkRaw).trim();
        const source = decodeXmlEntities(sourceRaw).trim();
        let publishedAt = pubRaw.trim();
        const parsedDate = Date.parse(pubRaw);
        if (!Number.isNaN(parsedDate)) {
          publishedAt = new Date(parsedDate).toISOString().slice(0, 10);
        }
        if (title && url.startsWith('http')) {
          items.push({ title, source, publishedAt, url });
        }
      }
      return items;
    })(),
    (async () => {
      const hnUrl = `https://hn.algolia.com/api/v1/search_by_date?query=${encoded}&tags=story&hitsPerPage=6`;
      const resp = await fetchWithTimeout(hnUrl, 8000);
      if (!resp.ok) throw new Error(`HN HTTP ${resp.status}`);
      const data = (await resp.json()) as {
        hits?: Array<{
          objectID?: string;
          title?: string;
          url?: string;
          created_at?: string;
          points?: number;
        }>;
      };
      return (data.hits ?? [])
        .filter((h) => h.title)
        .map((h) => ({
          title: String(h.title ?? ''),
          publishedAt: String(h.created_at ?? '').slice(0, 10),
          points: Number(h.points ?? 0),
          url: h.url && h.url.startsWith('http')
            ? h.url
            : `https://news.ycombinator.com/item?id=${h.objectID ?? ''}`,
          hnUrl: `https://news.ycombinator.com/item?id=${h.objectID ?? ''}`,
        }));
    })(),
  ]);

  const newsArticles = rssOutcome.status === 'fulfilled' ? rssOutcome.value : [];
  const techDiscussions = hnOutcome.status === 'fulfilled' ? hnOutcome.value : [];

  if (newsArticles.length === 0 && techDiscussions.length === 0) {
    const errors = [
      rssOutcome.status === 'rejected' ? `News: ${String(rssOutcome.reason)}` : '',
      hnOutcome.status === 'rejected' ? `HN: ${String(hnOutcome.reason)}` : '',
    ]
      .filter(Boolean)
      .join('; ');
    if (errors) throw new Error(errors);
  }

  return {
    query: cleanQuery,
    asOf: new Date().toISOString().slice(0, 10),
    newsArticles,
    techDiscussions,
  };
}

async function readLiveUrl(rawUrl: string): Promise<{
  url: string;
  finalUrl: string;
  contentType: string;
  title: string;
  excerpt: string;
  links: Array<{ text: string; url: string }>;
}> {
  const safeUrl = assertSafePublicUrl(rawUrl);
  const resp = await fetchWithTimeout(safeUrl.href, 9000);
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} fetching ${safeUrl.hostname}`);
  }
  const finalUrl = resp.url || safeUrl.href;
  assertSafePublicUrl(finalUrl);

  const contentType = resp.headers.get('content-type') || 'text/plain';
  const rawBody = (await resp.text()).slice(0, 400_000);

  if (contentType.includes('application/json') || contentType.includes('text/plain')) {
    return {
      url: safeUrl.href,
      finalUrl,
      contentType,
      title: safeUrl.hostname,
      excerpt: rawBody.slice(0, 7500),
      links: [],
    };
  }

  const titleMatch = rawBody.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = decodeXmlEntities((titleMatch?.[1] ?? safeUrl.hostname).replace(/\s+/g, ' ').trim());

  const links: Array<{ text: string; url: string }> = [];
  const seen = new Set<string>();
  const linkRegex = /<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = linkRegex.exec(rawBody)) !== null && links.length < 15) {
    try {
      const resolved = new URL(decodeXmlEntities(linkMatch[1]), finalUrl);
      if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') continue;
      if (isBlockedHost(resolved.hostname) || seen.has(resolved.href)) continue;
      const text = decodeXmlEntities(linkMatch[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      if (text.length >= 6 && text.length <= 160) {
        seen.add(resolved.href);
        links.push({ text, url: resolved.href });
      }
    } catch {
      // skip invalid href
    }
  }

  const stripped = rawBody
    .replace(/<(script|style|noscript|svg|iframe)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|h1|h2|h3|h4|tr|br|article|section)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const cleanedText = decodeXmlEntities(stripped)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n')
    .slice(0, 7500);

  return {
    url: safeUrl.href,
    finalUrl,
    contentType,
    title,
    excerpt: cleanedText,
    links,
  };
}

function buildLiveResearchTools(onProgress?: (status: string) => void): FxTool[] {
  return [
    {
      name: 'web_search',
      description:
        'Search live current news (Google News RSS) and live tech/AI discussions (Hacker News Algolia). Fast, dated, and returns verified clickable URLs. Run 1-3 concise queries, then synthesize and submit your brief.',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Short focused search query (e.g. "Anthropic" or "Anthropic Claude release").',
          },
        },
        required: ['query'],
      },
      execute: async (input: Record<string, unknown>) => {
        const query = clampString(input?.query, 200).trim();
        if (!query) return { error: 'query is required' };
        onProgress?.(`Searching: ${query.slice(0, 80)}`);
        try {
          return await runLiveWebSearch(query);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error('[web_search error]', message);
          return { error: `web_search failed: ${message}` };
        }
      },
    },
    {
      name: 'read_url',
      description:
        'Fetch and extract readable text plus discovered links from a public webpage URL (newsroom, docs, GitHub release, blog, RSS). Use selectively on 1-2 key URLs.',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Full https:// or http:// URL to read.' },
        },
        required: ['url'],
      },
      execute: async (input: Record<string, unknown>) => {
        const url = clampString(input?.url, 1000).trim();
        try {
          const host = new URL(url).hostname;
          onProgress?.(`Reading ${host}`);
        } catch {
          onProgress?.('Reading URL');
        }
        try {
          return await readLiveUrl(url);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error('[read_url error]', message);
          return { error: `read_url failed: ${message}` };
        }
      },
    },
  ];
}

function decodeCheckpoint(base64?: string | null): Uint8Array | undefined {
  if (!base64 || typeof base64 !== 'string') return undefined;
  try {
    const buf = Buffer.from(base64, 'base64');
    if (buf.byteLength === 0 || buf.byteLength > 4 * 1024 * 1024) return undefined;
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } catch {
    return undefined;
  }
}

function encodeCheckpoint(bytes: Uint8Array | undefined): string | null {
  if (!bytes || bytes.byteLength === 0) return null;
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

function setupSse(res: Response) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
}

function sendSse(res: Response, payload: Record<string, unknown>) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function clampString(val: unknown, max: number): string {
  const str = typeof val === 'string' ? val : String(val ?? '');
  return str.slice(0, max);
}

function isWorkerId(val: unknown): val is WorkerActorId {
  return typeof val === 'string' && (WORKER_IDS as string[]).includes(val);
}

function isColumnId(val: unknown): val is ColumnId {
  return typeof val === 'string' && (COLUMN_ORDER as string[]).includes(val);
}

function isPriority(val: unknown): val is PriorityLevel {
  return val === 'low' || val === 'medium' || val === 'high';
}

function computeBoardHash(tasks: BoardTaskDTO[], activeTaskIds: string[]): string {
  const canonical = JSON.stringify({
    active: [...activeTaskIds].sort(),
    tasks: [...tasks]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((t) => ({
        id: t.id,
        code: t.code,
        title: t.title,
        column: t.column,
        priority: t.priority,
        assigneeId: t.assigneeId,
        liveStatus: t.liveStatus,
        revisionCount: t.revisionCount,
        deliverableLen: t.deliverable ? t.deliverable.length : 0,
      })),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

function logUsageMetrics(
  label: string,
  usage:
    | {
        inputTokens?: number | null;
        outputTokens?: number | null;
        cacheReadTokens?: number | null;
        cacheWriteTokens?: number | null;
      }
    | undefined,
): void {
  if (!usage) return;
  const input = Number(usage.inputTokens ?? 0);
  const output = Number(usage.outputTokens ?? 0);
  const cacheRead = Number(usage.cacheReadTokens ?? 0);
  const cacheWrite = Number(usage.cacheWriteTokens ?? 0);
  const totalPrompt = input + cacheRead;
  const hitPct = totalPrompt > 0 ? Math.round((cacheRead / totalPrompt) * 100) : 0;
  console.log(
    `[usage:${label}] in=${input} out=${output} cacheRead=${cacheRead} cacheWrite=${cacheWrite} hit=${hitPct}%`,
  );
}

function formatBoardSnapshot(tasks: BoardTaskDTO[], activeTaskIds: string[]): string {
  if (tasks.length === 0) {
    return 'The Kanban board is currently empty.';
  }
  const activeSet = new Set(activeTaskIds);
  return COLUMN_ORDER.map((col) => {
    const items = tasks.filter((t) => t.column === col);
    if (items.length === 0) return `## ${col.toUpperCase()} (0)\n- (none)`;
    const lines = items.map((t) => {
      const runningTag = activeSet.has(t.id) ? ' [RUNNING LIVE]' : '';
      const assignee =
        t.assigneeId === 'none'
          ? 'Unassigned'
          : `${ACTOR_ROSTER[t.assigneeId].name} (${t.assigneeId})`;
      const deliverableTag = t.deliverable
        ? ` | deliverable: ${t.deliverable.trim().split(/\s+/).length}w`
        : '';
      return `- [${t.id}] ${t.code} | "${t.title}" | ${t.priority} | ${assignee}${runningTag} | ${t.liveStatus || 'idle'}${deliverableTag}`;
    });
    return `## ${col.toUpperCase()} (${items.length})\n${lines.join('\n')}`;
  }).join('\n\n');
}

function generateNextCode(tasks: BoardTaskDTO[]): string {
  let maxNum = 0;
  for (const t of tasks) {
    const match = t.code.match(/(\d+)$/);
    if (match) {
      const n = parseInt(match[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  return `D-${String(maxNum + 1).padStart(2, '0')}`;
}

function buildWorkspaceTools(
  ownerId: string,
  taskId: string,
  onProgress: (status: string) => void,
): FxTool[] {
  return [
    {
      name: 'list_files',
      description:
        'List all files inside this task’s isolated compute workspace (with byte sizes and quota usage).',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {},
      },
      execute: () => {
        try {
          return listWorkspaceFiles(ownerId, taskId);
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      },
    },
    {
      name: 'read_file',
      description: 'Read a text file from this task’s isolated compute workspace (relative path only).',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path inside the workspace, e.g. src/app.py or notes.md' },
        },
        required: ['path'],
      },
      execute: (input: Record<string, unknown>) => {
        const relPath = clampString(input?.path, 240);
        try {
          onProgress(`Reading ${relPath}`);
          return readWorkspaceFile(ownerId, taskId, relPath);
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      },
    },
    {
      name: 'write_file',
      description:
        'Create or overwrite a file in this task’s isolated compute workspace (max 256 KB per file, 5 MB total). Artifacts appear automatically in the card’s Files tab for the user to inspect and download.',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path inside workspace, e.g. analysis.py or report.json' },
          content: { type: 'string', description: 'UTF-8 file contents.' },
        },
        required: ['path', 'content'],
      },
      execute: (input: Record<string, unknown>) => {
        const relPath = clampString(input?.path, 240);
        const content = typeof input?.content === 'string' ? input.content : String(input?.content ?? '');
        try {
          onProgress(`Writing ${relPath}`);
          return writeWorkspaceFile(ownerId, taskId, relPath, content);
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      },
    },
    {
      name: 'delete_file',
      description: 'Delete a file or subdirectory inside this task’s isolated compute workspace.',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path inside workspace.' },
        },
        required: ['path'],
      },
      execute: (input: Record<string, unknown>) => {
        const relPath = clampString(input?.path, 240);
        try {
          onProgress(`Removing ${relPath}`);
          return deleteWorkspaceFile(ownerId, taskId, relPath);
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      },
    },
    {
      name: 'run_code',
      description:
        'Write and execute Python, JavaScript (Node), or TypeScript (Bun) code inside this task’s isolated compute sandbox. Environment secrets are scrubbed and runs are capped at 20s.',
      idempotent: false,
      inputSchema: {
        type: 'object',
        properties: {
          language: { type: 'string', enum: ['python', 'javascript', 'typescript'] },
          code: { type: 'string', description: 'Complete runnable source code.' },
          filename: { type: 'string', description: 'Optional relative filename, e.g. analyze.py' },
          timeoutMs: { type: 'number', description: 'Optional timeout in milliseconds (500–20000).' },
        },
        required: ['language', 'code'],
      },
      execute: async (input: Record<string, unknown>) => {
        const rawLang = String(input?.language ?? '');
        if (rawLang !== 'python' && rawLang !== 'javascript' && rawLang !== 'typescript') {
          return { error: 'language must be python, javascript, or typescript.' };
        }
        const code = typeof input?.code === 'string' ? input.code : String(input?.code ?? '');
        const filename = typeof input?.filename === 'string' ? input.filename : undefined;
        const timeoutMs = typeof input?.timeoutMs === 'number' ? input.timeoutMs : undefined;
        try {
          onProgress(`Running ${rawLang} in sandbox`);
          return await runSandboxCode(
            ownerId,
            taskId,
            rawLang as SandboxLanguage,
            code,
            filename,
            timeoutMs,
          );
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      },
    },
    {
      name: 'run_command',
      description:
        'Execute an allowlisted command directly (no shell) inside this task’s isolated workspace. Available: node, python3, bun, gcc, ls, cat, wc, head, tail, grep, find, mkdir, cp, mv, rm, echo, pwd, date, uname, diff, sort, uniq, sed, awk, jq, tar, touch, stat, test, basename, dirname, or ./<local_binary>.',
      idempotent: false,
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Executable name from the allowlist or ./binary.' },
          args: {
            type: 'array',
            items: { type: 'string' },
            description: 'Command arguments array (no shell pipes or redirects).',
          },
          timeoutMs: { type: 'number', description: 'Optional timeout in milliseconds (500–20000).' },
        },
        required: ['command'],
      },
      execute: async (input: Record<string, unknown>) => {
        const command = clampString(input?.command, 120);
        const args = Array.isArray(input?.args)
          ? input.args.map((a) => clampString(a, 1000))
          : [];
        const timeoutMs = typeof input?.timeoutMs === 'number' ? input.timeoutMs : undefined;
        try {
          onProgress(`Running ${command} ${args.slice(0, 2).join(' ')}`.trim());
          return await runSandboxCommand(ownerId, taskId, command, args, timeoutMs);
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      },
    },
  ];
}

function buildWorkerInstructions(actorId: WorkerActorId, hasComputeWorkspace: boolean): string {
  const actor = ACTOR_ROSTER[actorId];
  const roleSpecific: Record<WorkerActorId, string> = {
    sora: `You are Sora, the Research Analyst on Dispatch. You have live web_search and read_url tools! For any news, current events, vendor updates, pricing, or fact-dependent task, ALWAYS run web_search first (and read_url on top sources when helpful) so every date, fact, and Markdown link [Title](url) is genuinely verified from live results.`,
    marcus: `You are Marcus, the Systems Architect on Dispatch. You have live web_search and read_url tools to verify current APIs, library versions, standards, and benchmarks, plus inspect_board_deliverable to read peer research briefs before designing your spec.`,
    devon: `You are Devon, the Builder on Dispatch. You have live web_search and read_url tools to check current references and examples, plus inspect_board_deliverable to build directly on Sora's research or Marcus's specs.`,
    nadia: `You are Nadia, the Editorial & QA Reviewer on Dispatch. You have live web_search and read_url tools to fact-check claims, dates, and URLs, plus inspect_board_deliverable to cross-check peer cards.`,
  };

  const computeGuidance = hasComputeWorkspace
    ? `- Compute workspace: You have an isolated per-task sandbox (write_file, read_file, list_files, delete_file, run_code for Python/JavaScript/TypeScript, and allowlisted run_command including node, python3, bun, gcc). Use it to actually write, run, test, and verify scripts, calculations, or generated artifacts—never fake execution output. Mention created filenames in your deliverable so the user can inspect/download them in the card’s Files tab.`
    : '';

  // Keep system instructions 100% static (no date/timestamps) so implicit prefix caching stays warm.
  return [
    roleSpecific[actorId],
    `You report ONLY to Elena (Chief of Staff). Never address the human directly — write your deliverable clearly for Elena to review and present.`,
    `Your role: ${actor.name} — ${actor.role}.`,
    `Workflow rules:`,
    `- You DO have live internet retrieval via web_search and read_url. Use them whenever freshness, facts, dates, or external links matter—never claim you lack web access.`,
    computeGuidance,
    `- Always preserve verified source URLs as clickable Markdown links ([Source Name](https://...)) returned by web_search/read_url. Never invent a URL.`,
    `- Call your logging tool to show visible progress on the Kanban card AND call submit_deliverable with the complete markdown deliverable (under 3500 words, crisp headings, zero fluff), then provide a brief 2-sentence completion summary.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

function buildWorkerTools(
  actorId: WorkerActorId,
  boardTasks: BoardTaskDTO[],
  onProgress: (status: string) => void,
  onDeliverable: (content: string) => void,
  workspaceContext?: { ownerId: string; taskId: string },
): FxTool[] {
  const logToolByActor: Record<WorkerActorId, { name: string; desc: string; arg: string }> = {
    sora: {
      name: 'record_finding',
      desc: 'Record an analytical finding or comparison point discovered during research.',
      arg: 'finding',
    },
    marcus: {
      name: 'record_decision',
      desc: 'Record an architectural decision and its primary rationale.',
      arg: 'decision',
    },
    devon: {
      name: 'record_step',
      desc: 'Record a concrete build or drafting step completed for the deliverable.',
      arg: 'step',
    },
    nadia: {
      name: 'check_criterion',
      desc: 'Record a quality, clarity, or risk check performed during review.',
      arg: 'criterion',
    },
  };

  const logMeta = logToolByActor[actorId];

  return [
    ...buildLiveResearchTools(onProgress),
    ...(workspaceContext
      ? buildWorkspaceTools(workspaceContext.ownerId, workspaceContext.taskId, onProgress)
      : []),
    {
      name: 'inspect_board_deliverable',
      description: 'Read the full description and deliverable of another card on the Kanban board (e.g., D-01) to build on a teammate’s work.',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {
          taskRef: { type: 'string', description: 'Task ID or code such as D-01.' },
        },
        required: ['taskRef'],
      },
      execute: (input: Record<string, unknown>) => {
        const ref = String(input?.taskRef ?? '');
        const match = boardTasks.find((t) => t.id === ref || t.code === ref);
        if (!match) return { error: `Card ${ref} not found on the board.` };
        onProgress(`Reading ${match.code} deliverable`);
        return {
          code: match.code,
          title: match.title,
          column: match.column,
          assigneeId: match.assigneeId,
          description: match.description,
          chiefNotes: match.chiefNotes,
          deliverable: match.deliverable || '(no deliverable yet)',
        };
      },
    },
    {
      name: logMeta.name,
      description: logMeta.desc,
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short headline (max 80 chars)' },
          [logMeta.arg]: { type: 'string', description: 'Concise detail note' },
        },
        required: ['title', logMeta.arg],
      },
      execute: (input: Record<string, unknown>) => {
        const title = clampString(input?.title, 120);
        onProgress(title);
        return { recorded: true, title };
      },
    },
    {
      name: 'submit_deliverable',
      description:
        'Save the finished, polished markdown deliverable onto the Kanban task card for Elena (Chief of Staff) to review.',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'One-sentence summary of what you completed.' },
          markdown: { type: 'string', description: 'Full structured deliverable in clean Markdown.' },
        },
        required: ['summary', 'markdown'],
      },
      execute: (input: Record<string, unknown>) => {
        const markdown = clampString(input?.markdown, 24000);
        const summary = clampString(input?.summary, 180);
        onDeliverable(markdown);
        onProgress(summary || 'Deliverable ready for Elena');
        return { saved: true, characters: markdown.length, summary };
      },
    },
  ];
}

function buildChiefInstructions(): string {
  const rosterDesc = WORKER_IDS.map((id) => {
    const a = ACTOR_ROSTER[id];
    return `- ${a.name} (id: "${a.id}") — ${a.role}: ${a.specialty}`;
  }).join('\n');

  // Keep system instructions 100% static (no date/timestamps) so implicit prefix caching stays warm.
  return [
    `You are Elena, the Chief of Staff running Dispatch — a visual Kanban board of specialized AI agent actors.`,
    `CRITICAL RULE: The human only interacts with you. You own backlog triage, task breakdown, agent assignment, steering running work, reviewing completed deliverables, and reporting status.`,
    `Your team's live capabilities: You and EVERY specialist actor have live web_search (Google News RSS + Hacker News), read_url (webpage fetching), inspect_board_deliverable (reading teammates' completed cards), AND an isolated per-task compute workspace (write_file, read_file, list_files, delete_file, run_code for Python/JavaScript/TypeScript, and allowlisted run_command including node, python3, bun, gcc). Files created by agents appear automatically in each card's Files tab. Never tell the human the team lacks web access, today's date, or a code sandbox!`,
    `Your team of agent actors:\n${rosterDesc}`,
    `Workflow guidelines:`,
    `1. When the human asks you to triage, start, assign, or handle backlog work, use assign_task with dispatchImmediately: true so the assigned actor immediately starts executing on the board.`,
    `2. Always include the current date/week window when briefing Sora or any actor on time-sensitive tasks.`,
    `3. Match each task to the best specialist (Research -> sora, Architecture/Specs -> marcus, Drafting/Building/Implementation -> devon, Critique/QA/Polish -> nadia).`,
    `4. If a request is broad and the board needs new cards, use create_task to add crisp, scoped cards — and set dispatchImmediately: true when the human wants them started right away.`,
    `5. When reviewing cards in "in_review", call inspect_deliverable first if needed, then call review_task with verdict "approve" (moves to done) or "revise" (sends back with crisp chiefNotes and optionally redispatch: true).`,
    `6. If the human asks to adjust or redirect a card that is currently running live, call steer_active_agent to inject mid-run guidance directly into that worker's live libfx turn.`,
    `7. Keep your final response to the human crisp, executive, and grounded in the actual tool actions you just performed — mention which cards you assigned/updated and which actors are now working.`,
    `8. Workers automatically report back to you when they finish a deliverable or hit a blocker. When you receive an internal worker report, review it proactively: approve finished work to Done via review_task, request at most one targeted automatic revision (if revisionCount is 0 and clear gaps exist), or hold in In Review if the human needs to weigh in. Always summarize created sandbox files and clickable source links in your executive update.`,
    `9. Never fabricate deliverables, dates, URLs, or claim a card was assigned unless you actually called the tool.`,
  ].join('\n\n');
}

function createChiefTools(
  initialTasks: BoardTaskDTO[],
  emitMutation: (mutation: ChiefBoardMutation) => void,
): FxTool[] {
  const workingTasks: BoardTaskDTO[] = initialTasks.map((t) => ({ ...t }));
  let tempCounter = 1;

  return [
    ...buildLiveResearchTools(),
    {
      name: 'list_board',
      description: 'Inspect the latest Kanban board state, columns, assignees, and active running tasks.',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {},
      },
      execute: () => ({
        summary: formatBoardSnapshot(workingTasks, Array.from(activeWorkerTurns.keys())),
        totalTasks: workingTasks.length,
        activeCount: activeWorkerTurns.size,
      }),
    },
    {
      name: 'inspect_deliverable',
      description: 'Read the full description, notes, and current deliverable markdown of a specific task.',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'Task ID from the board snapshot.' },
        },
        required: ['taskId'],
      },
      execute: (input: Record<string, unknown>) => {
        const taskId = String(input?.taskId ?? '');
        const task = workingTasks.find((t) => t.id === taskId || t.code === taskId);
        if (!task) return { error: `Task ${taskId} not found.` };
        return {
          id: task.id,
          code: task.code,
          title: task.title,
          column: task.column,
          assigneeId: task.assigneeId,
          description: task.description,
          chiefNotes: task.chiefNotes,
          deliverable: task.deliverable || '(no deliverable yet)',
        };
      },
    },
    {
      name: 'create_task',
      description: 'Create a new Kanban card on the board. Can optionally assign and dispatch a specialist immediately.',
      idempotent: false,
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Concise action-oriented card title (max 120 chars).' },
          description: { type: 'string', description: 'Scope and acceptance criteria for the task.' },
          priority: { type: 'string', enum: ['low', 'medium', 'high'] },
          assigneeId: {
            type: 'string',
            enum: ['none', 'sora', 'marcus', 'devon', 'nadia'],
            description: 'Optional specialist actor to assign.',
          },
          chiefNotes: { type: 'string', description: 'Brief directive from Elena.' },
          dispatchImmediately: {
            type: 'boolean',
            description: 'Set true to immediately run the assigned specialist actor.',
          },
        },
        required: ['title', 'description', 'priority'],
      },
      execute: (input: Record<string, unknown>) => {
        const tempId = `new_task_${tempCounter++}_${Date.now()}`;
        const code = generateNextCode(workingTasks);
        const title = clampString(input?.title || 'Untitled Task', 140);
        const description = clampString(input?.description, 2000);
        const priority = isPriority(input?.priority) ? input.priority : 'medium';
        const rawAssignee = input?.assigneeId;
        const assigneeId = isWorkerId(rawAssignee) ? rawAssignee : 'none';
        const dispatchImmediately = assigneeId !== 'none' && Boolean(input?.dispatchImmediately);
        const column: ColumnId = assigneeId === 'none' ? 'backlog' : dispatchImmediately ? 'in_progress' : 'assigned';
        const chiefNotes = clampString(input?.chiefNotes, 4000);

        const newTask: BoardTaskDTO = {
          id: tempId,
          code,
          title,
          description,
          column,
          priority,
          assigneeId,
          liveStatus:
            assigneeId === 'none'
              ? 'Queued in backlog'
              : dispatchImmediately
                ? `${ACTOR_ROSTER[assigneeId].name} starting work…`
                : `Assigned to ${ACTOR_ROSTER[assigneeId].name}`,
          deliverable: '',
          chiefNotes,
          revisionCount: 0,
          order: workingTasks.length + 1,
        };
        workingTasks.push(newTask);

        emitMutation({
          type: 'create_task',
          tempId,
          code,
          title,
          description,
          priority,
          assigneeId,
          column,
          chiefNotes,
          dispatchImmediately,
        });

        return {
          created: true,
          taskId: tempId,
          code,
          column,
          assigneeId,
          dispatchImmediately,
        };
      },
    },
    {
      name: 'assign_task',
      description: 'Assign an existing task card to one of the four specialist agent actors and optionally start execution immediately.',
      idempotent: false,
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'Task ID or code (e.g., D-01).' },
          assigneeId: { type: 'string', enum: ['sora', 'marcus', 'devon', 'nadia'] },
          chiefNotes: { type: 'string', description: 'Specific briefing notes for the assigned actor.' },
          dispatchImmediately: {
            type: 'boolean',
            description: 'Set true to have this actor start working immediately.',
          },
        },
        required: ['taskId', 'assigneeId', 'chiefNotes'],
      },
      execute: (input: Record<string, unknown>) => {
        const ref = String(input?.taskId ?? '');
        const task = workingTasks.find((t) => t.id === ref || t.code === ref);
        if (!task) return { error: `Task ${ref} not found.` };
        if (!isWorkerId(input?.assigneeId)) return { error: 'Invalid assigneeId.' };

        const assigneeId = input.assigneeId;
        const dispatchImmediately = input.dispatchImmediately !== false;
        const column: 'assigned' | 'in_progress' = dispatchImmediately ? 'in_progress' : 'assigned';
        const chiefNotes = clampString(input?.chiefNotes, 4000);
        const liveStatus = dispatchImmediately
          ? `${ACTOR_ROSTER[assigneeId].name} starting work…`
          : `Assigned to ${ACTOR_ROSTER[assigneeId].name}`;

        task.assigneeId = assigneeId;
        task.column = column;
        task.chiefNotes = chiefNotes;
        task.liveStatus = liveStatus;

        emitMutation({
          type: 'assign_task',
          taskId: task.id,
          assigneeId,
          column,
          chiefNotes,
          liveStatus,
          dispatchImmediately,
        });

        return {
          assigned: true,
          taskId: task.id,
          code: task.code,
          assignee: ACTOR_ROSTER[assigneeId].name,
          column,
          dispatchImmediately,
        };
      },
    },
    {
      name: 'move_task',
      description: 'Move an existing task card to another column without changing its assignee.',
      idempotent: false,
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string' },
          column: { type: 'string', enum: ['backlog', 'assigned', 'in_progress', 'in_review', 'done'] },
          liveStatus: { type: 'string', description: 'Short status summary.' },
          chiefNotes: { type: 'string', description: 'Optional note from Elena.' },
        },
        required: ['taskId', 'column', 'liveStatus'],
      },
      execute: (input: Record<string, unknown>) => {
        const ref = String(input?.taskId ?? '');
        const task = workingTasks.find((t) => t.id === ref || t.code === ref);
        if (!task) return { error: `Task ${ref} not found.` };
        if (!isColumnId(input?.column)) return { error: 'Invalid column.' };

        const liveStatus = clampString(input.liveStatus, 200);
        const chiefNotes = typeof input.chiefNotes === 'string' ? clampString(input.chiefNotes, 4000) : undefined;
        task.column = input.column;
        task.liveStatus = liveStatus;
        if (chiefNotes !== undefined) task.chiefNotes = chiefNotes;

        emitMutation({
          type: 'move_task',
          taskId: task.id,
          column: input.column,
          liveStatus,
          chiefNotes,
        });

        return { moved: true, taskId: task.id, code: task.code, column: input.column };
      },
    },
    {
      name: 'review_task',
      description: 'Approve a completed task to Done or send it back for revision with clear feedback.',
      idempotent: false,
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string' },
          verdict: { type: 'string', enum: ['approve', 'revise'] },
          chiefNotes: { type: 'string', description: 'Review feedback or approval note.' },
          assigneeId: { type: 'string', enum: ['sora', 'marcus', 'devon', 'nadia'] },
          redispatch: { type: 'boolean', description: 'If revising, start the actor immediately.' },
        },
        required: ['taskId', 'verdict', 'chiefNotes'],
      },
      execute: (input: Record<string, unknown>) => {
        const ref = String(input?.taskId ?? '');
        const task = workingTasks.find((t) => t.id === ref || t.code === ref);
        if (!task) return { error: `Task ${ref} not found.` };

        const verdict = input?.verdict === 'revise' ? 'revise' : 'approve';
        const chiefNotes = clampString(input?.chiefNotes, 4000);
        const rawAssignee = input?.assigneeId;
        const assigneeId = isWorkerId(rawAssignee)
          ? rawAssignee
          : isWorkerId(task.assigneeId)
            ? task.assigneeId
            : 'devon';
        const redispatch = verdict === 'revise' && input?.redispatch !== false;

        task.column = verdict === 'approve' ? 'done' : redispatch ? 'in_progress' : 'assigned';
        task.chiefNotes = chiefNotes;
        if (verdict === 'revise') {
          task.assigneeId = assigneeId;
          task.revisionCount += 1;
        }
        task.liveStatus =
          verdict === 'approve'
            ? 'Approved by Elena'
            : `Revision requested by Elena`;

        emitMutation({
          type: 'review_task',
          taskId: task.id,
          verdict,
          chiefNotes,
          assigneeId: verdict === 'revise' ? assigneeId : undefined,
          redispatch,
        });

        return { reviewed: true, taskId: task.id, code: task.code, verdict, column: task.column };
      },
    },
    {
      name: 'steer_active_agent',
      description:
        'Send live mid-run steering guidance directly into an agent actor whose task is currently running.',
      idempotent: false,
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'ID of the currently running task.' },
          guidance: { type: 'string', description: 'Clear redirection or additional constraint for the actor.' },
        },
        required: ['taskId', 'guidance'],
      },
      execute: async (input: Record<string, unknown>) => {
        const ref = String(input?.taskId ?? '');
        const task = workingTasks.find((t) => t.id === ref || t.code === ref);
        const resolvedId = task?.id ?? ref;
        const guidance = clampString(input?.guidance, 1200);
        const active = activeWorkerTurns.get(resolvedId);

        if (!active) {
          return {
            appliedLive: false,
            reason: 'No live turn is currently executing for this task.',
          };
        }

        try {
          active.turn.steer(guidance);
          emitMutation({
            type: 'steered_agent',
            taskId: resolvedId,
            actorId: active.actorId,
            guidance,
            appliedLive: true,
          });
          return {
            appliedLive: true,
            taskId: resolvedId,
            actor: ACTOR_ROSTER[active.actorId].name,
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return { appliedLive: false, reason: message };
        }
      },
    },
  ];
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  // Lightweight backend health endpoint
  app.get('/api/health', async (_req: Request, res: Response) => {
    try {
      const backend = await getBackendInfo();
      res.json({
        ok: true,
        libfxBackend: backend.backend,
        model: MODEL_ID,
        computeSandbox: true,
        activeWorkers: Array.from(activeWorkerTurns.entries()).map(([taskId, info]) => ({
          taskId,
          actorId: info.actorId,
          startedAt: info.startedAt,
        })),
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // Chief of Staff (Elena) SSE endpoint powered by libfx + Gemini
  app.post('/api/chief/chat', async (req: Request, res: Response) => {
    setupSse(res);

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });

    let engine: Awaited<ReturnType<typeof createFxEngine>> | null = null;
    try {
      const apiKey = getApiKey();
      const message = clampString(req.body?.message, 8000).trim();
      const isWorkerReport = req.body?.kind === 'worker_report';
      const reports: WorkerReportDTO[] = Array.isArray(req.body?.reports) ? req.body.reports : [];
      const tasks: BoardTaskDTO[] = Array.isArray(req.body?.tasks) ? req.body.tasks : [];
      const checkpointBase64: string | null =
        typeof req.body?.checkpoint === 'string' ? req.body.checkpoint : null;

      if (!message && (!isWorkerReport || reports.length === 0)) {
        sendSse(res, { type: 'error', message: 'Message cannot be empty.' });
        res.end();
        return;
      }

      const restoredCheckpoint = decodeCheckpoint(checkpointBase64);
      const chiefTools = createChiefTools(tasks, (mutation) => {
        sendSse(res, { type: 'mutation', mutation });
      });

      let lastDiagError = '';
      engine = await createFxEngine({
        provider: 'google',
        model: MODEL_ID,
        credentials: async () => ({ apiKey }),
        fetch: createAiStudioFetch(),
        instructions: buildChiefInstructions(),
        tools: chiefTools,
        checkpoint: restoredCheckpoint,
        onEvent: (ev) => {
          if (ev.type === 'transport.error') {
            lastDiagError = ev.error;
            console.error('[libfx chief transport.error]', ev.error);
          } else if (ev.type === 'transport.response' && ev.status >= 400) {
            console.error('[libfx chief transport.response]', ev.status, ev.model);
          }
        },
      });

      const activeIds = Array.from(activeWorkerTurns.keys());
      const boardHash = computeBoardHash(tasks, activeIds);
      const lastBoardHash = typeof req.body?.lastBoardHash === 'string' ? req.body.lastBoardHash : '';
      const todayKey = new Date().toISOString().slice(0, 10);
      const lastDateKey = typeof req.body?.lastDateKey === 'string' ? req.body.lastDateKey : '';
      const hasCheckpoint = Boolean(restoredCheckpoint);

      const dateBlock = !hasCheckpoint || lastDateKey !== todayKey ? getDateAnchor() : '';
      const boardUnchanged = hasCheckpoint && !isWorkerReport && lastBoardHash === boardHash;
      const snapshotBlock = boardUnchanged
        ? `Board state: unchanged since your last turn (use list_board if you need to inspect it).`
        : `Current Board Snapshot:\n${formatBoardSnapshot(tasks, activeIds)}`;

      let prompt: string;
      if (isWorkerReport && reports.length > 0) {
        const formattedReports = reports
          .slice(0, 8)
          .map((r) => {
            const filesLine =
              Array.isArray(r.filesCreated) && r.filesCreated.length > 0
                ? `Sandbox files created: ${r.filesCreated.join(', ')}`
                : 'Sandbox files created: (none)';
            if (r.outcome === 'failed') {
              return [
                `### ${r.actorName} (${r.actorRole}) → ${r.code} "${r.title}" [INTERRUPTED / FAILED]`,
                `Error / Blocker: ${clampString(r.errorMessage || r.summary, 1000)}`,
                filesLine,
                `Revision count: ${Number(r.revisionCount ?? 0)}`,
              ].join('\n');
            }
            return [
              `### ${r.actorName} (${r.actorRole}) → ${r.code} "${r.title}" [SUBMITTED TO IN REVIEW]`,
              `Worker summary: ${clampString(r.summary, 800)}`,
              filesLine,
              `Revision count: ${Number(r.revisionCount ?? 0)}`,
              r.deliverablePreview
                ? `Deliverable excerpt:\n${clampString(r.deliverablePreview, 1800)}`
                : '',
            ]
              .filter(Boolean)
              .join('\n');
          })
          .join('\n\n');

        prompt = [
          dateBlock,
          snapshotBlock,
          `Internal Team Report(s) delivered automatically to Elena (NOT sent by the human):\n\n${formattedReports}`,
          `Instructions:\n- Review each report above using inspect_deliverable if you need the full text.\n- For submitted work: call review_task with verdict "approve" (moves to Done) if it meets the brief cleanly; OR call review_task with verdict "revise" and redispatch: true ONLY if revisionCount is 0 and there is a clear concrete gap you can specify; OR keep it in In Review if human input/decision is needed.\n- For interrupted/failed runs: do NOT blindly redispatch; explain the blocker clearly and propose the best next step.\n- Deliver a crisp, executive briefing to the human covering what the worker(s) delivered, any sandbox filenames in the Files tab, your review decision, and next steps.`,
        ]
          .filter(Boolean)
          .join('\n\n---\n\n');
      } else {
        prompt = [
          dateBlock,
          snapshotBlock,
          `Message from Human:\n${message}`,
        ]
          .filter(Boolean)
          .join('\n\n---\n\n');
      }

      const turn = engine.prompt(prompt, { signal: abortController.signal });

      let emittedText = '';
      for await (const event of turn) {
        if (event.type === 'text_delta') {
          emittedText += event.delta;
          sendSse(res, { type: 'text_delta', delta: event.delta });
        } else if (event.type === 'tool_start') {
          sendSse(res, {
            type: 'tool_start',
            id: event.id,
            name: event.name,
            input: event.input,
          });
        } else if (event.type === 'tool_end') {
          sendSse(res, {
            type: 'tool_end',
            id: event.id,
            name: event.name,
            content: event.content?.slice(0, 1000) ?? '',
            isError: event.isError,
          });
        }
      }

      const result = await turn.result;
      logUsageMetrics(isWorkerReport ? 'chief:report' : 'chief:human', result.usage);

      if (result.stopReason === 'refused') {
        sendSse(res, {
          type: 'error',
          message:
            emittedText.trim() ||
            'The model request was refused or rate-limited. Check your API quota in Settings > Secrets.',
        });
        return;
      }

      if (result.stopReason === 'cancelled' && !emittedText && !abortController.signal.aborted) {
        sendSse(res, {
          type: 'error',
          message: lastDiagError || 'The AI turn was interrupted before responding. Please try again.',
        });
        return;
      }

      let nextCheckpoint: string | null = null;
      let checkpointBytes = 0;
      try {
        const cp = await engine.checkpoint();
        checkpointBytes = cp.byteLength;
        nextCheckpoint = encodeCheckpoint(cp);
      } catch (cpErr) {
        console.warn('Could not snapshot chief checkpoint:', cpErr);
      }

      sendSse(res, {
        type: 'done',
        stopReason: result.stopReason,
        usage: result.usage,
        checkpoint: nextCheckpoint,
        checkpointBytes,
        boardHash,
        dateKey: todayKey,
        model: MODEL_ID,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('Chief chat error:', err);
      sendSse(res, { type: 'error', message });
    } finally {
      if (engine) {
        try {
          await engine.close();
        } catch {
          // ignore close errors
        }
      }
      if (!res.writableEnded) res.end();
    }
  });

  // Agent Actor Execution SSE endpoint powered by libfx + Gemini
  app.post('/api/agent/run', async (req: Request, res: Response) => {
    setupSse(res);

    const taskId = clampString(req.body?.task?.id, 128);
    const rawActorId = req.body?.actorId;
    if (!taskId || !isWorkerId(rawActorId)) {
      sendSse(res, { type: 'error', message: 'Valid task and actorId are required.' });
      res.end();
      return;
    }

    const actorId: WorkerActorId = rawActorId;
    const task: BoardTaskDTO = req.body.task;
    const checkpointBase64: string | null =
      typeof req.body?.checkpoint === 'string' ? req.body.checkpoint : null;

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });

    let engine: Awaited<ReturnType<typeof createFxEngine>> | null = null;
    try {
      const apiKey = getApiKey();
      const verifiedUser = await extractVerifiedUser(req);
      const workspaceContext = verifiedUser ? { ownerId: verifiedUser.uid, taskId } : undefined;
      const restoredCheckpoint = decodeCheckpoint(checkpointBase64);

      const boardTasks: BoardTaskDTO[] = Array.isArray(req.body?.boardTasks) ? req.body.boardTasks : [];
      const tools = buildWorkerTools(
        actorId,
        boardTasks,
        (status) => sendSse(res, { type: 'status', status }),
        (deliverable) => sendSse(res, { type: 'deliverable', deliverable }),
        workspaceContext,
      );

      engine = await createFxEngine({
        provider: 'google',
        model: MODEL_ID,
        credentials: async () => ({ apiKey }),
        fetch: createAiStudioFetch(),
        instructions: buildWorkerInstructions(actorId, Boolean(workspaceContext)),
        tools,
        checkpoint: restoredCheckpoint,
      });

      const taskBrief = [
        getDateAnchor(),
        `Assigned Task: ${task.code} — ${task.title}`,
        `Priority: ${task.priority}`,
        `Task Description:\n${task.description || '(none provided)'}`,
        task.chiefNotes ? `Elena's Briefing / Revision Notes:\n${task.chiefNotes}` : '',
        task.deliverable
          ? `Existing Draft (revise & improve rather than ignoring):\n${task.deliverable.slice(0, 6000)}`
          : '',
        `Begin executing your assignment now. Use web_search and read_url for live facts/sources whenever relevant, log key steps with your tool, and call submit_deliverable with clickable Markdown links when complete.`,
      ]
        .filter(Boolean)
        .join('\n\n');

      const turn = engine.prompt(taskBrief, { signal: abortController.signal });
      activeWorkerTurns.set(taskId, { actorId, turn, startedAt: Date.now() });

      sendSse(res, {
        type: 'status',
        status: `${ACTOR_ROSTER[actorId].name} is working…`,
      });

      let streamedText = '';
      for await (const event of turn) {
        if (event.type === 'text_delta') {
          streamedText += event.delta;
          sendSse(res, { type: 'text_delta', delta: event.delta });
        } else if (event.type === 'user_message') {
          sendSse(res, { type: 'steered', text: event.text });
        } else if (event.type === 'tool_start') {
          sendSse(res, {
            type: 'tool_start',
            id: event.id,
            name: event.name,
            input: event.input,
          });
        } else if (event.type === 'tool_end') {
          sendSse(res, {
            type: 'tool_end',
            id: event.id,
            name: event.name,
            content: event.content?.slice(0, 800) ?? '',
            isError: event.isError,
          });
        }
      }

      const result = await turn.result;
      logUsageMetrics(`worker:${actorId}:${task.code}`, result.usage);

      if (result.stopReason === 'refused') {
        sendSse(res, {
          type: 'error',
          message:
            streamedText.trim() ||
            'The model request was refused or rate-limited. Check your API quota in Settings > Secrets.',
        });
        return;
      }

      let nextCheckpoint: string | null = null;
      let checkpointBytes = 0;
      try {
        const cp = await engine.checkpoint();
        checkpointBytes = cp.byteLength;
        nextCheckpoint = encodeCheckpoint(cp);
      } catch (cpErr) {
        console.warn('Could not snapshot worker checkpoint:', cpErr);
      }

      sendSse(res, {
        type: 'done',
        stopReason: result.stopReason,
        usage: result.usage,
        finalText: streamedText.slice(0, 4000),
        checkpoint: nextCheckpoint,
        checkpointBytes,
        model: MODEL_ID,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`Worker ${actorId} error on ${taskId}:`, err);
      sendSse(res, { type: 'error', message });
    } finally {
      activeWorkerTurns.delete(taskId);
      if (engine) {
        try {
          await engine.close();
        } catch {
          // ignore close errors
        }
      }
      if (!res.writableEnded) res.end();
    }
  });

  // Direct steering endpoint (invoked when Chief of Staff steers an active task)
  app.post('/api/agent/steer', (req: Request, res: Response) => {
    const taskId = clampString(req.body?.taskId, 128);
    const guidance = clampString(req.body?.guidance, 1200).trim();
    if (!taskId || !guidance) {
      res.status(400).json({ ok: false, error: 'taskId and guidance are required.' });
      return;
    }
    const active = activeWorkerTurns.get(taskId);
    if (!active) {
      res.status(404).json({ ok: false, error: 'No active turn found for this task.' });
      return;
    }
    try {
      active.turn.steer(guidance);
      res.json({ ok: true, actorId: active.actorId, taskId });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Authenticated per-task compute workspace endpoints (list, preview, download, delete)
  app.get('/api/workspace/:taskId/files', requireFirebaseAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const listing = listWorkspaceFiles(req.firebaseUser!.uid, String(req.params.taskId ?? ''));
      res.json(listing);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/workspace/:taskId/file', requireFirebaseAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const relPath = typeof req.query.path === 'string' ? req.query.path : '';
      const file = readWorkspaceFile(req.firebaseUser!.uid, String(req.params.taskId ?? ''), relPath);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.json(file);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/workspace/:taskId/download', requireFirebaseAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      const relPath = typeof req.query.path === 'string' ? req.query.path : '';
      const { filename, buffer } = readWorkspaceFileBuffer(
        req.firebaseUser!.uid,
        String(req.params.taskId ?? ''),
        relPath,
      );
      const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(buffer);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/workspace/:taskId', requireFirebaseAuth, (req: AuthenticatedRequest, res: Response) => {
    try {
      deleteTaskWorkspace(req.firebaseUser!.uid, String(req.params.taskId ?? ''));
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Mount Vite middleware in dev, or serve dist in production
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Dispatch server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
