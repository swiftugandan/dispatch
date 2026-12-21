import type { FxEngineTurn } from 'libfx/node';
import type { WorkerActorId } from '../../src/shared/types.ts';

export interface ActiveWorkerEntry {
  ownerId: string;
  taskId: string;
  actorId: WorkerActorId;
  turn: FxEngineTurn;
  startedAt: number;
}

export class ActiveWorkerRegistry {
  private readonly turns = new Map<string, ActiveWorkerEntry>();

  private key(ownerId: string, taskId: string): string {
    return `${ownerId}:${taskId}`;
  }

  get(ownerId: string, taskId: string): ActiveWorkerEntry | undefined {
    const entry = this.turns.get(this.key(ownerId, taskId));
    if (!entry || entry.ownerId !== ownerId) return undefined;
    return entry;
  }

  has(ownerId: string, taskId: string): boolean {
    return this.turns.has(this.key(ownerId, taskId));
  }

  set(entry: ActiveWorkerEntry): void {
    this.turns.set(this.key(entry.ownerId, entry.taskId), entry);
  }

  deleteIfSame(ownerId: string, taskId: string, turn: FxEngineTurn): void {
    const k = this.key(ownerId, taskId);
    if (this.turns.get(k)?.turn === turn) {
      this.turns.delete(k);
    }
  }

  getActiveTaskIdsForOwner(ownerId: string): string[] {
    const ids: string[] = [];
    for (const entry of this.turns.values()) {
      if (entry.ownerId === ownerId) ids.push(entry.taskId);
    }
    return ids;
  }

  getAllTaskIds(): string[] {
    return Array.from(this.turns.values()).map((entry) => entry.taskId);
  }

  get size(): number {
    return this.turns.size;
  }

  clear(): void {
    this.turns.clear();
  }
}
