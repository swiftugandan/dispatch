import path from 'path';

export interface WorkspaceFileEntry {
  path: string;
  size: number;
  updatedAt: string;
}

export interface WorkspaceFileListing {
  files: WorkspaceFileEntry[];
  totalBytes: number;
  fileCount: number;
  /** True when the listing stopped at the entry limit. */
  truncated: boolean;
}

export interface WorkspaceFilePreview {
  path: string;
  size: number;
  content: string;
  truncated: boolean;
  isBinary: boolean;
}

/**
 * Normalizes a path an agent or person gives for a file inside a task's working tree, and rejects
 * anything that could leave the tree or touch git's own metadata.
 */
export function normalizeWorkspaceRelPath(rawRelPath: string): string {
  const trimmed = String(rawRelPath ?? '').trim();
  if (!trimmed) {
    throw new Error('File path is required.');
  }
  if (trimmed.includes('\0') || trimmed.includes('\\')) {
    throw new Error('Invalid path character.');
  }
  if (trimmed.startsWith('/')) {
    throw new Error('Use relative paths inside the task workspace.');
  }
  const normalized = path.posix.normalize(trimmed);
  if (
    !normalized ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.includes('/../')
  ) {
    throw new Error('Path traversal outside the task workspace is blocked.');
  }
  if (normalized.split('/').some((segment) => segment === '.git')) {
    throw new Error('Paths inside .git are not allowed.');
  }
  if (normalized.length > 240) {
    throw new Error('File path is too long.');
  }
  return normalized;
}

export function isProbablyBinary(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}
