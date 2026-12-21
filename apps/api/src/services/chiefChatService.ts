import crypto from 'crypto';
import { AppError } from '@dispatch/contracts';
import type { DatabaseStore } from '@dispatch/db';
import type { CoordinationStore } from '@dispatch/platform';
import type { TemporalOrchestrator } from '@dispatch/runtime';

export interface ChiefChatServiceDeps {
  db: DatabaseStore | null;
  coord: CoordinationStore | null;
  temporal: TemporalOrchestrator | null;
}

const RUN_META_TTL_SECONDS = 3600;
const chiefActiveKey = (ownerId: string) => `dispatch:chief:active:${ownerId}`;

/**
 * Hands a person's message to Elena's workflow. Her turn runs on a worker; the caller follows
 * its event stream by turn id, from this browser tab or any other.
 */
export class ChiefChatService {
  constructor(private readonly deps: ChiefChatServiceDeps) {}

  private require() {
    const { db, coord, temporal } = this.deps;
    if (!db || !coord || !temporal) {
      throw new AppError(
        503,
        'EXECUTION_ENGINE_UNAVAILABLE',
        'PostgreSQL, Redis and Temporal must be configured to talk to Elena.',
      );
    }
    return { db, coord, temporal };
  }

  async sendMessage(ownerId: string, message: string): Promise<{ turnId: string }> {
    const { db, coord, temporal } = this.require();
    const turnId = `run_${crypto.randomBytes(10).toString('hex')}`;
    await db.appendMessage(ownerId, { sender: 'human', content: message });
    await coord.publishBoardEvent(ownerId, { type: 'chief_message_added' }).catch(() => {});
    // Registered before the workflow starts so the caller can attach to the stream at once.
    await coord.setEx(`dispatch:run:meta:${turnId}`, RUN_META_TTL_SECONDS, JSON.stringify({ ownerId, kind: 'chief' }));
    await temporal.sendChiefInput(ownerId, { kind: 'human', turnId, message });
    return { turnId };
  }

  async stopTurn(ownerId: string, turnId: string): Promise<void> {
    const { coord, temporal } = this.require();
    await temporal.stopChiefTurn(ownerId, turnId);
    const active = await coord.get(chiefActiveKey(ownerId)).catch(() => null);
    if (!active?.includes(turnId)) {
      // The message was still queued, so the workflow dropped it and no turn will close its
      // stream: close it here.
      await coord.appendRunEvent(turnId, { type: 'error', message: 'Stopped before Elena started on it.' }).catch(() => '');
      await coord.appendRunEvent(turnId, { type: 'run_finished' }).catch(() => '');
    }
  }

  /** Elena's running turn, if any, so a browser that loads mid-turn can attach to it. */
  async activeTurn(ownerId: string): Promise<{ turnId: string; kind: string } | null> {
    const { coord } = this.deps;
    if (!coord) return null;
    const raw = await coord.get(chiefActiveKey(ownerId)).catch(() => null);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as { turnId?: string; kind?: string };
      return parsed.turnId ? { turnId: parsed.turnId, kind: parsed.kind ?? 'human' } : null;
    } catch {
      return null;
    }
  }
}
