import crypto from 'crypto';
import path from 'path';
import type { ServerConfig } from './config.js';
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { WORKSPACE_LIMITS, assertValidTaskId } from '@dispatch/contracts';

export interface StoredFileEntry {
  path: string;
  size: number;
  updatedAt: string;
}

export interface StoredFileListing {
  files: StoredFileEntry[];
  totalBytes: number;
  maxBytes: number;
  fileCount: number;
  maxFiles: number;
}

export interface StoredFilePreview {
  path: string;
  size: number;
  content: string;
  truncated: boolean;
  isBinary: boolean;
}

export interface StoredFileBuffer {
  path: string;
  filename: string;
  buffer: Buffer;
}

export interface WorkspaceObjectStore {
  ping(): Promise<boolean>;
  listFiles(ownerId: string, taskId: string): Promise<StoredFileListing>;
  readFilePreview(ownerId: string, taskId: string, relPath: string): Promise<StoredFilePreview>;
  readFileBuffer(ownerId: string, taskId: string, relPath: string): Promise<StoredFileBuffer>;
  writeFile(
    ownerId: string,
    taskId: string,
    relPath: string,
    content: Buffer | string,
  ): Promise<{ path: string; bytesWritten: number; created: boolean }>;
  deleteFile(ownerId: string, taskId: string, relPath: string): Promise<{ deleted: boolean; path: string }>;
  deleteTaskWorkspace(ownerId: string, taskId: string): Promise<void>;
}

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
  if (normalized.length > 240) {
    throw new Error('File path is too long.');
  }
  return normalized;
}

export function buildWorkspacePrefix(ownerId: string, taskId: string): string {
  const safeTask = assertValidTaskId(taskId);
  const ownerHash = crypto.createHash('sha256').update(ownerId).digest('hex').slice(0, 24);
  return `workspaces/${ownerHash}/${safeTask}/`;
}

export function isProbablyBinary(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export interface S3StoreConfig {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
}

export class S3WorkspaceObjectStore implements WorkspaceObjectStore {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: S3StoreConfig) {
    this.bucket = config.bucket;
    this.client = new S3Client({
      region: config.region,
      ...(config.endpoint ? { endpoint: config.endpoint } : {}),
      forcePathStyle: config.forcePathStyle ?? true,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  async ping(): Promise<boolean> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      return true;
    } catch {
      return false;
    }
  }

  async listFiles(ownerId: string, taskId: string): Promise<StoredFileListing> {
    const prefix = buildWorkspacePrefix(ownerId, taskId);
    const files: StoredFileEntry[] = [];
    let totalBytes = 0;
    let continuationToken: string | undefined;

    do {
      const resp = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          ContinuationToken: continuationToken,
          MaxKeys: 200,
        }),
      );
      for (const obj of resp.Contents ?? []) {
        if (!obj.Key || !obj.Key.startsWith(prefix)) continue;
        const rel = obj.Key.slice(prefix.length);
        if (!rel || rel.endsWith('/')) continue;
        const size = Number(obj.Size ?? 0);
        totalBytes += size;
        files.push({
          path: rel,
          size,
          updatedAt: (obj.LastModified ?? new Date()).toISOString(),
        });
      }
      continuationToken = resp.IsTruncated ? resp.NextContinuationToken : undefined;
    } while (continuationToken);

    files.sort((a, b) => a.path.localeCompare(b.path));
    return {
      files,
      totalBytes,
      maxBytes: WORKSPACE_LIMITS.maxTotalBytes,
      fileCount: files.length,
      maxFiles: WORKSPACE_LIMITS.maxFiles,
    };
  }

  async readFileBuffer(ownerId: string, taskId: string, relPath: string): Promise<StoredFileBuffer> {
    const cleanRel = normalizeWorkspaceRelPath(relPath);
    const key = `${buildWorkspacePrefix(ownerId, taskId)}${cleanRel}`;
    try {
      const resp = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      if (!resp.Body) {
        throw new Error(`File not found: ${cleanRel}`);
      }
      const bytes = await resp.Body.transformToByteArray();
      if (bytes.byteLength > WORKSPACE_LIMITS.maxTotalBytes) {
        throw new Error('File exceeds download size limit.');
      }
      return {
        path: cleanRel,
        filename: path.posix.basename(cleanRel),
        buffer: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      };
    } catch (err) {
      const name = (err as { name?: string })?.name;
      if (name === 'NoSuchKey' || name === 'NotFound') {
        throw new Error(`File not found: ${cleanRel}`, { cause: err });
      }
      throw err;
    }
  }

  async readFilePreview(ownerId: string, taskId: string, relPath: string): Promise<StoredFilePreview> {
    const { path: cleanRel, buffer } = await this.readFileBuffer(ownerId, taskId, relPath);
    const truncated = buffer.byteLength > WORKSPACE_LIMITS.maxPreviewBytes;
    const slice = truncated ? buffer.subarray(0, WORKSPACE_LIMITS.maxPreviewBytes) : buffer;
    const binary = isProbablyBinary(slice);
    return {
      path: cleanRel,
      size: buffer.byteLength,
      content: binary ? '' : slice.toString('utf8'),
      truncated,
      isBinary: binary,
    };
  }

  async writeFile(
    ownerId: string,
    taskId: string,
    relPath: string,
    content: Buffer | string,
  ): Promise<{ path: string; bytesWritten: number; created: boolean }> {
    const cleanRel = normalizeWorkspaceRelPath(relPath);
    const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
    if (bytes.byteLength > WORKSPACE_LIMITS.maxFileWriteBytes) {
      throw new Error(`File exceeds ${WORKSPACE_LIMITS.maxFileWriteBytes} byte limit.`);
    }

    const listing = await this.listFiles(ownerId, taskId);
    const existing = listing.files.find((f) => f.path === cleanRel);
    if (!existing && listing.fileCount >= WORKSPACE_LIMITS.maxFiles) {
      throw new Error(`Workspace file limit (${WORKSPACE_LIMITS.maxFiles}) reached.`);
    }
    const prevSize = existing?.size ?? 0;
    if (listing.totalBytes - prevSize + bytes.byteLength > WORKSPACE_LIMITS.maxTotalBytes) {
      throw new Error('Workspace total storage quota (5 MB) exceeded.');
    }

    const key = `${buildWorkspacePrefix(ownerId, taskId)}${cleanRel}`;
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: bytes,
      }),
    );

    return {
      path: cleanRel,
      bytesWritten: bytes.byteLength,
      created: !existing,
    };
  }

  async deleteFile(
    ownerId: string,
    taskId: string,
    relPath: string,
  ): Promise<{ deleted: boolean; path: string }> {
    const cleanRel = normalizeWorkspaceRelPath(relPath);
    const key = `${buildWorkspacePrefix(ownerId, taskId)}${cleanRel}`;
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
    return { deleted: true, path: cleanRel };
  }

  async deleteTaskWorkspace(ownerId: string, taskId: string): Promise<void> {
    const prefix = buildWorkspacePrefix(ownerId, taskId);
    const listing = await this.listFiles(ownerId, taskId);
    if (listing.files.length === 0) return;
    await this.client.send(
      new DeleteObjectsCommand({
        Bucket: this.bucket,
        Delete: {
          Objects: listing.files.map((f) => ({ Key: `${prefix}${f.path}` })),
          Quiet: true,
        },
      }),
    );
  }
}

export function createWorkspaceObjectStore(
  config: Pick<
    ServerConfig,
    | 'objectStorageEndpoint'
    | 'objectStorageRegion'
    | 'objectStorageBucket'
    | 'objectStorageAccessKeyId'
    | 'objectStorageSecretAccessKey'
    | 'objectStorageForcePathStyle'
  >,
): WorkspaceObjectStore | null {
  if (
    !config.objectStorageBucket ||
    !config.objectStorageAccessKeyId ||
    !config.objectStorageSecretAccessKey
  ) {
    return null;
  }
  return new S3WorkspaceObjectStore({
    endpoint: config.objectStorageEndpoint || undefined,
    region: config.objectStorageRegion || 'us-east-1',
    bucket: config.objectStorageBucket,
    accessKeyId: config.objectStorageAccessKeyId,
    secretAccessKey: config.objectStorageSecretAccessKey,
    forcePathStyle: config.objectStorageForcePathStyle,
  });
}

