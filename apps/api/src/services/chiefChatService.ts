import type { DatabaseStore } from '@dispatch/db';
import type { CoordinationStore, ServerConfig } from '@dispatch/platform';
import {
  runChiefSseTurn,
  type McpVaultStore,
  type SseResponseLike,
  type TemporalOrchestrator,
} from '@dispatch/runtime';

export interface ChiefChatServiceDeps {
  config: ServerConfig;
  db: DatabaseStore | null;
  coord: CoordinationStore | null;
  vault: McpVaultStore | null;
  temporal: TemporalOrchestrator | null;
}

/**
 * Dedicated application service for stateless Chief of Staff (Elena) orchestration
 * and checkpoint persistence.
 */
export class ChiefChatService {
  private readonly deps: ChiefChatServiceDeps;

  constructor(deps: ChiefChatServiceDeps) {
    this.deps = deps;
  }

  async streamTurn(
    ownerId: string,
    body: Record<string, unknown>,
    res: SseResponseLike,
  ): Promise<void> {
    await runChiefSseTurn({
      ownerId,
      body,
      config: this.deps.config,
      db: this.deps.db,
      coord: this.deps.coord,
      vault: this.deps.vault,
      temporal: this.deps.temporal,
      res,
    });
  }
}
