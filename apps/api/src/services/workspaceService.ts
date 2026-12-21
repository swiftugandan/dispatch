import { AppError, safeWorkspaceError } from '@dispatch/contracts';
import type {
  StoredFileListing,
  StoredFilePreview,
  WorkspaceObjectStore,
} from '@dispatch/platform';

const INVALID_PATH_PREFIXES = [
  'Invalid task identifier',
  'File path is required',
  'Invalid path character',
  'Use relative paths',
  'Path traversal outside',
  'Access outside the',
  'File path is too long',
];

function classifyReadError(err: unknown): { status: number; code: string } {
  const msg = err instanceof Error ? err.message : '';
  if (INVALID_PATH_PREFIXES.some((prefix) => msg.startsWith(prefix))) {
    return { status: 400, code: 'INVALID_WORKSPACE_PATH' };
  }
  return { status: 404, code: 'WORKSPACE_FILE_NOT_FOUND' };
}

export class WorkspaceService {
  private readonly objectStore: WorkspaceObjectStore | null;

  constructor(objectStore: WorkspaceObjectStore | null) {
    this.objectStore = objectStore;
  }

  private assertStore(): WorkspaceObjectStore {
    if (!this.objectStore) {
      throw new AppError(
        503,
        'OBJECT_STORAGE_NOT_CONFIGURED',
        'S3-compatible object storage (MinIO/S3) is not configured on this Dispatch server.',
      );
    }
    return this.objectStore;
  }

  async listFiles(ownerId: string, taskId: string): Promise<StoredFileListing> {
    const store = this.assertStore();
    try {
      return await store.listFiles(ownerId, taskId);
    } catch (err) {
      throw new AppError(
        400,
        'WORKSPACE_LIST_ERROR',
        safeWorkspaceError(err, 'Could not list workspace files.'),
      );
    }
  }

  async readFilePreview(
    ownerId: string,
    taskId: string,
    relPath: string,
  ): Promise<StoredFilePreview> {
    const store = this.assertStore();
    try {
      return await store.readFilePreview(ownerId, taskId, relPath);
    } catch (err) {
      const { status, code } = classifyReadError(err);
      throw new AppError(status, code, safeWorkspaceError(err, 'Workspace file could not be read.'));
    }
  }

  async readFileBuffer(
    ownerId: string,
    taskId: string,
    relPath: string,
  ): Promise<{ filename: string; buffer: Buffer }> {
    const store = this.assertStore();
    try {
      return await store.readFileBuffer(ownerId, taskId, relPath);
    } catch (err) {
      const { status, code } = classifyReadError(err);
      throw new AppError(
        status,
        code,
        safeWorkspaceError(err, 'Workspace file could not be downloaded.'),
      );
    }
  }

  async deleteTaskWorkspace(ownerId: string, taskId: string): Promise<void> {
    const store = this.assertStore();
    try {
      await store.deleteTaskWorkspace(ownerId, taskId);
    } catch (err) {
      throw new AppError(
        400,
        'WORKSPACE_DELETE_ERROR',
        safeWorkspaceError(err, 'Could not delete workspace.'),
      );
    }
  }
}
