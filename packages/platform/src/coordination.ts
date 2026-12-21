import crypto from 'crypto';
import { Redis } from 'ioredis';
import type { ServerConfig } from './config.js';
import { withSpan } from './telemetry.js';

export interface StreamEventEntry {
  id: string;
  payload: Record<string, unknown>;
}

export interface BoardEventPayload {
  type: string;
  ownerId: string;
  taskId?: string;
  actorId?: string;
  /** Run or Elena turn a browser can attach to, for `run_started` and `chief_turn_started`. */
  runId?: string;
  timestamp: string;
}

export interface CoordinationStore {
  ping(): Promise<boolean>;
  close(): Promise<void>;

  get(key: string): Promise<string | null>;
  setEx(key: string, ttlSeconds: number, value: string): Promise<void>;
  getDel(key: string): Promise<string | null>;
  del(key: string): Promise<void>;
  listKeys(prefix: string): Promise<string[]>;

  acquireLock(key: string, ttlMs: number): Promise<string | null>;
  releaseLock(key: string, token: string): Promise<void>;

  checkRateLimit(key: string, maxRequests: number, windowMs: number): Promise<boolean>;

  appendRunEvent(runId: string, payload: Record<string, unknown>, ttlSeconds?: number): Promise<string>;
  readRunEventsSince(runId: string, lastEventId?: string | null): Promise<StreamEventEntry[]>;
  subscribeRunEvents(
    runId: string,
    onEvent: (entry: StreamEventEntry) => void,
  ): Promise<() => Promise<void>>;

  pushSteer(runId: string, guidance: string): Promise<void>;
  popSteers(runId: string): Promise<string[]>;

  publishBoardEvent(ownerId: string, event: Omit<BoardEventPayload, 'ownerId' | 'timestamp'>): Promise<void>;
  subscribeBoardEvents(
    ownerId: string,
    onEvent: (event: BoardEventPayload) => void,
  ): Promise<() => Promise<void>>;
}

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

export class RedisCoordinationStore implements CoordinationStore {
  private readonly client: Redis;
  private readonly subClient: Redis;
  private readonly runSubscribers = new Map<string, Set<(entry: StreamEventEntry) => void>>();
  private readonly boardSubscribers = new Map<string, Set<(event: BoardEventPayload) => void>>();
  private subInitialized = false;

  constructor(redisUrl: string) {
    const opts = {
      maxRetriesPerRequest: 2,
      enableReadyCheck: true,
      lazyConnect: false,
    };
    this.client = new Redis(redisUrl, opts);
    this.subClient = new Redis(redisUrl, opts);
    this.client.on('error', () => {});
    this.subClient.on('error', () => {});
  }

  private ensurePubSubListener(): void {
    if (this.subInitialized) return;
    this.subInitialized = true;
    this.subClient.on('message', (channel: string, message: string) => {
      try {
        if (channel.startsWith('dispatch:runpub:')) {
          const runId = channel.slice('dispatch:runpub:'.length);
          const handlers = this.runSubscribers.get(runId);
          if (!handlers || handlers.size === 0) return;
          const entry = JSON.parse(message) as StreamEventEntry;
          for (const fn of handlers) fn(entry);
        } else if (channel.startsWith('dispatch:board:')) {
          const ownerId = channel.slice('dispatch:board:'.length);
          const handlers = this.boardSubscribers.get(ownerId);
          if (!handlers || handlers.size === 0) return;
          const ev = JSON.parse(message) as BoardEventPayload;
          for (const fn of handlers) fn(ev);
        }
      } catch {
        // ignore malformed pubsub messages
      }
    });
  }

  async ping(): Promise<boolean> {
    try {
      const pong = await this.client.ping();
      return pong === 'PONG';
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await Promise.allSettled([this.client.quit(), this.subClient.quit()]);
  }

  async get(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  async setEx(key: string, ttlSeconds: number, value: string): Promise<void> {
    await this.client.set(key, value, 'EX', Math.max(1, Math.round(ttlSeconds)));
  }

  async getDel(key: string): Promise<string | null> {
    return this.client.getdel(key);
  }

  async del(key: string): Promise<void> {
    await this.client.del(key);
  }

  async listKeys(prefix: string): Promise<string[]> {
    const pattern = `${prefix}*`;
    const found: string[] = [];
    let cursor = '0';
    for (let i = 0; i < 32; i++) {
      const [nextCursor, batch] = await this.client.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
      if (Array.isArray(batch)) {
        for (const k of batch) {
          if (k.startsWith(prefix)) found.push(k);
        }
      }
      cursor = nextCursor;
      if (cursor === '0' || found.length >= 200) break;
    }
    return Array.from(new Set(found));
  }

  async acquireLock(key: string, ttlMs: number): Promise<string | null> {
    const token = crypto.randomBytes(16).toString('hex');
    const res = await this.client.set(key, token, 'PX', Math.max(100, ttlMs), 'NX');
    return res === 'OK' ? token : null;
  }

  async releaseLock(key: string, token: string): Promise<void> {
    await this.client.eval(RELEASE_LOCK_LUA, 1, key, token);
  }

  async checkRateLimit(key: string, maxRequests: number, windowMs: number): Promise<boolean> {
    const bucket = `dispatch:rl:${key}:${Math.floor(Date.now() / windowMs)}`;
    const count = await this.client.incr(bucket);
    if (count === 1) {
      await this.client.pexpire(bucket, windowMs + 1000);
    }
    return count <= maxRequests;
  }

  async appendRunEvent(
    runId: string,
    payload: Record<string, unknown>,
    ttlSeconds = 3600,
  ): Promise<string> {
    const seqKey = `dispatch:stream:seq:${runId}`;
    const listKey = `dispatch:stream:events:${runId}`;
    const seq = await this.client.incr(seqKey);
    const id = String(seq);
    const entry: StreamEventEntry = { id, payload };
    const serialized = JSON.stringify(entry);
    await withSpan(
      'redis.append_run_event',
      { 'db.system': 'redis', 'db.operation': 'RPUSH+PUBLISH' },
      async () => {
        const pipe = this.client.multi();
        pipe.rpush(listKey, serialized);
        pipe.ltrim(listKey, -2000, -1);
        pipe.expire(listKey, ttlSeconds);
        pipe.expire(seqKey, ttlSeconds);
        pipe.publish(`dispatch:runpub:${runId}`, serialized);
        await pipe.exec();
      },
      'dispatch.redis',
    );
    return id;
  }

  async readRunEventsSince(runId: string, lastEventId?: string | null): Promise<StreamEventEntry[]> {
    const raw = await this.client.lrange(`dispatch:stream:events:${runId}`, 0, -1);
    const lastSeq = lastEventId ? Number(lastEventId) : 0;
    const out: StreamEventEntry[] = [];
    for (const item of raw) {
      try {
        const parsed = JSON.parse(item) as StreamEventEntry;
        if (!Number.isFinite(lastSeq) || Number(parsed.id) > lastSeq) {
          out.push(parsed);
        }
      } catch {
        // skip invalid entry
      }
    }
    return out;
  }

  async subscribeRunEvents(
    runId: string,
    onEvent: (entry: StreamEventEntry) => void,
  ): Promise<() => Promise<void>> {
    this.ensurePubSubListener();
    const channel = `dispatch:runpub:${runId}`;
    let set = this.runSubscribers.get(runId);
    if (!set) {
      set = new Set();
      this.runSubscribers.set(runId, set);
      await this.subClient.subscribe(channel);
    }
    set.add(onEvent);
    return async () => {
      const current = this.runSubscribers.get(runId);
      if (!current) return;
      current.delete(onEvent);
      if (current.size === 0) {
        this.runSubscribers.delete(runId);
        await this.subClient.unsubscribe(channel).catch(() => {});
      }
    };
  }

  async pushSteer(runId: string, guidance: string): Promise<void> {
    const key = `dispatch:steer:${runId}`;
    const pipe = this.client.multi();
    pipe.rpush(key, guidance);
    pipe.expire(key, 3600);
    await pipe.exec();
  }

  async popSteers(runId: string): Promise<string[]> {
    const key = `dispatch:steer:${runId}`;
    const items = await this.client.lrange(key, 0, -1);
    if (items.length > 0) {
      await this.client.ltrim(key, items.length, -1);
    }
    return items;
  }

  async publishBoardEvent(
    ownerId: string,
    event: Omit<BoardEventPayload, 'ownerId' | 'timestamp'>,
  ): Promise<void> {
    const full: BoardEventPayload = {
      ...event,
      ownerId,
      timestamp: new Date().toISOString(),
    };
    await withSpan(
      'redis.publish_board_event',
      { 'db.system': 'redis', 'db.operation': 'PUBLISH', 'dispatch.event_type': event.type },
      async () => {
        await this.client.publish(`dispatch:board:${ownerId}`, JSON.stringify(full));
      },
      'dispatch.redis',
    );
  }

  async subscribeBoardEvents(
    ownerId: string,
    onEvent: (event: BoardEventPayload) => void,
  ): Promise<() => Promise<void>> {
    this.ensurePubSubListener();
    const channel = `dispatch:board:${ownerId}`;
    let set = this.boardSubscribers.get(ownerId);
    if (!set) {
      set = new Set();
      this.boardSubscribers.set(ownerId, set);
      await this.subClient.subscribe(channel);
    }
    set.add(onEvent);
    return async () => {
      const current = this.boardSubscribers.get(ownerId);
      if (!current) return;
      current.delete(onEvent);
      if (current.size === 0) {
        this.boardSubscribers.delete(ownerId);
        await this.subClient.unsubscribe(channel).catch(() => {});
      }
    };
  }
}

export class UpstashCoordinationStore implements CoordinationStore {
  private readonly baseUrl: string;
  private readonly token: string;

  constructor(baseUrl: string, token: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.token = token;
  }

  private async cmd<T = unknown>(args: Array<string | number>): Promise<T> {
    const res = await fetch(this.baseUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
    });
    if (!res.ok) {
      throw new Error(`Upstash HTTP ${res.status}`);
    }
    const body = (await res.json()) as { result: T; error?: string };
    if (body.error) throw new Error(body.error);
    return body.result;
  }

  async ping(): Promise<boolean> {
    try {
      const pong = await this.cmd<string>(['PING']);
      return pong === 'PONG';
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {}

  async get(key: string): Promise<string | null> {
    return this.cmd<string | null>(['GET', key]);
  }

  async setEx(key: string, ttlSeconds: number, value: string): Promise<void> {
    await this.cmd(['SET', key, value, 'EX', Math.max(1, Math.round(ttlSeconds))]);
  }

  async getDel(key: string): Promise<string | null> {
    return this.cmd<string | null>(['GETDEL', key]);
  }

  async del(key: string): Promise<void> {
    await this.cmd(['DEL', key]);
  }

  async listKeys(prefix: string): Promise<string[]> {
    const pattern = `${prefix}*`;
    const found: string[] = [];
    let cursor = '0';
    for (let i = 0; i < 32; i++) {
      const res = await this.cmd<[string, string[]]>(['SCAN', cursor, 'MATCH', pattern, 'COUNT', 100]);
      const nextCursor = String(res?.[0] ?? '0');
      const batch = Array.isArray(res?.[1]) ? res[1] : [];
      for (const k of batch) {
        if (k.startsWith(prefix)) found.push(k);
      }
      cursor = nextCursor;
      if (cursor === '0' || found.length >= 200) break;
    }
    return Array.from(new Set(found));
  }

  async acquireLock(key: string, ttlMs: number): Promise<string | null> {
    const token = crypto.randomBytes(16).toString('hex');
    const res = await this.cmd<string | null>(['SET', key, token, 'PX', Math.max(100, ttlMs), 'NX']);
    return res === 'OK' ? token : null;
  }

  async releaseLock(key: string, token: string): Promise<void> {
    await this.cmd(['EVAL', RELEASE_LOCK_LUA, 1, key, token]);
  }

  async checkRateLimit(key: string, maxRequests: number, windowMs: number): Promise<boolean> {
    const bucket = `dispatch:rl:${key}:${Math.floor(Date.now() / windowMs)}`;
    const count = await this.cmd<number>(['INCR', bucket]);
    if (count === 1) {
      await this.cmd(['PEXPIRE', bucket, windowMs + 1000]);
    }
    return count <= maxRequests;
  }

  async appendRunEvent(
    runId: string,
    payload: Record<string, unknown>,
    ttlSeconds = 3600,
  ): Promise<string> {
    const seq = await this.cmd<number>(['INCR', `dispatch:stream:seq:${runId}`]);
    const id = String(seq);
    const serialized = JSON.stringify({ id, payload });
    await this.cmd(['RPUSH', `dispatch:stream:events:${runId}`, serialized]);
    await this.cmd(['EXPIRE', `dispatch:stream:events:${runId}`, ttlSeconds]);
    await this.cmd(['EXPIRE', `dispatch:stream:seq:${runId}`, ttlSeconds]);
    return id;
  }

  async readRunEventsSince(runId: string, lastEventId?: string | null): Promise<StreamEventEntry[]> {
    const raw = (await this.cmd<string[]>(['LRANGE', `dispatch:stream:events:${runId}`, 0, -1])) ?? [];
    const lastSeq = lastEventId ? Number(lastEventId) : 0;
    const out: StreamEventEntry[] = [];
    for (const item of raw) {
      try {
        const parsed = JSON.parse(item) as StreamEventEntry;
        if (!Number.isFinite(lastSeq) || Number(parsed.id) > lastSeq) {
          out.push(parsed);
        }
      } catch {
        // ignore
      }
    }
    return out;
  }

  async subscribeRunEvents(
    runId: string,
    onEvent: (entry: StreamEventEntry) => void,
  ): Promise<() => Promise<void>> {
    let lastId = '0';
    let closed = false;
    const timer = setInterval(async () => {
      if (closed) return;
      try {
        const entries = await this.readRunEventsSince(runId, lastId);
        for (const entry of entries) {
          lastId = entry.id;
          onEvent(entry);
        }
      } catch {
        // retry on next tick
      }
    }, 350);
    return async () => {
      closed = true;
      clearInterval(timer);
    };
  }

  async pushSteer(runId: string, guidance: string): Promise<void> {
    await this.cmd(['RPUSH', `dispatch:steer:${runId}`, guidance]);
    await this.cmd(['EXPIRE', `dispatch:steer:${runId}`, 3600]);
  }

  async popSteers(runId: string): Promise<string[]> {
    const key = `dispatch:steer:${runId}`;
    const items = (await this.cmd<string[]>(['LRANGE', key, 0, -1])) ?? [];
    if (items.length > 0) {
      await this.cmd(['LTRIM', key, items.length, -1]);
    }
    return items;
  }

  async publishBoardEvent(
    ownerId: string,
    event: Omit<BoardEventPayload, 'ownerId' | 'timestamp'>,
  ): Promise<void> {
    const full: BoardEventPayload = {
      ...event,
      ownerId,
      timestamp: new Date().toISOString(),
    };
    const key = `dispatch:board:rev:${ownerId}`;
    await this.cmd(['SET', key, JSON.stringify(full), 'EX', 300]);
  }

  async subscribeBoardEvents(
    ownerId: string,
    onEvent: (event: BoardEventPayload) => void,
  ): Promise<() => Promise<void>> {
    let lastTs = '';
    let closed = false;
    const timer = setInterval(async () => {
      if (closed) return;
      try {
        const raw = await this.get(`dispatch:board:rev:${ownerId}`);
        if (!raw) return;
        const parsed = JSON.parse(raw) as BoardEventPayload;
        if (parsed.timestamp && parsed.timestamp !== lastTs) {
          lastTs = parsed.timestamp;
          onEvent(parsed);
        }
      } catch {
        // retry
      }
    }, 1000);
    return async () => {
      closed = true;
      clearInterval(timer);
    };
  }
}

export function createCoordinationStore(
  config: Pick<ServerConfig, 'redisUrl' | 'upstashRedisRestUrl' | 'upstashRedisRestToken'>,
): CoordinationStore | null {
  if (config.redisUrl) {
    return new RedisCoordinationStore(config.redisUrl);
  }
  if (config.upstashRedisRestUrl && config.upstashRedisRestToken) {
    return new UpstashCoordinationStore(config.upstashRedisRestUrl, config.upstashRedisRestToken);
  }
  return null;
}

