import crypto from 'crypto';
import {
  DEFAULT_PROJECT_LIMITS,
  type BoardTaskDTO,
  type ProjectDTO,
  type ProjectKind,
} from '@dispatch/contracts';
import { toProjectDTO, type DatabaseStore, type ProjectRecord } from '@dispatch/db';
import type { ServerConfig } from '@dispatch/platform';
import { REVIEW_CONTEXT, type CodeHost } from './codeHost.js';
import { ForgejoCodeHost } from './forgejoHost.js';
import { GitHubCodeHost } from './githubHost.js';

/** Builds the configured code host, or null when git workspaces are disabled. */
export function createCodeHost(config: ServerConfig): CodeHost | null {
  if (config.codeHost === 'forgejo') {
    if (!config.forgejoUrl) throw new Error('CODE_HOST=forgejo needs FORGEJO_URL.');
    if (!config.forgejoToken && !config.forgejoTokenFile) {
      throw new Error('CODE_HOST=forgejo needs FORGEJO_TOKEN or FORGEJO_TOKEN_FILE.');
    }
    return new ForgejoCodeHost({
      baseUrl: config.forgejoUrl,
      publicUrl: config.forgejoPublicUrl,
      org: config.forgejoOrg,
      token: config.forgejoToken || undefined,
      tokenFile: config.forgejoTokenFile || undefined,
    });
  }
  if (config.codeHost === 'github') {
    if (!config.githubAppId) throw new Error('CODE_HOST=github needs GITHUB_APP_ID.');
    if (!config.githubAppPrivateKey && !config.githubAppPrivateKeyFile) {
      throw new Error('CODE_HOST=github needs GITHUB_APP_PRIVATE_KEY or GITHUB_APP_PRIVATE_KEY_FILE.');
    }
    if (!config.githubOrg) throw new Error('CODE_HOST=github needs GITHUB_ORG, the organisation the App is installed on.');
    return new GitHubCodeHost({
      appId: config.githubAppId,
      privateKey: config.githubAppPrivateKey || undefined,
      privateKeyFile: config.githubAppPrivateKeyFile || undefined,
      org: config.githubOrg,
      apiUrl: config.githubApiUrl,
    });
  }
  return null;
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'project'
  );
}

/** Status contexts a project's default branch requires: Elena's review, then any CI checks. */
export function requiredContexts(project: Pick<ProjectRecord, 'requiredChecks'>): string[] {
  return [REVIEW_CONTEXT, ...project.requiredChecks.filter((c) => c.trim() && c !== REVIEW_CONTEXT)];
}

/**
 * Projects tie a Dispatch owner to repositories on the code host. Creating one creates the
 * repository, protects its default branch and registers the webhook, so a project is usable the
 * moment it exists.
 */
export class ProjectService {
  /** Default projects being created in this process, so concurrent callers share one. */
  private readonly creatingDefault = new Map<string, Promise<ProjectRecord>>();

  constructor(
    private readonly db: DatabaseStore,
    private readonly host: CodeHost,
    private readonly config: Pick<ServerConfig, 'webhookBaseUrl' | 'webhookSecret'>,
  ) {}

  get codeHost(): CodeHost {
    return this.host;
  }

  toDTO(project: ProjectRecord): ProjectDTO {
    return toProjectDTO(project, this.host.repoWebUrl(project.repo));
  }

  pullRequestUrl(project: ProjectRecord, number: number | null | undefined): string | null {
    return number ? this.host.pullRequestWebUrl(project.repo, number) : null;
  }

  async list(ownerId: string): Promise<ProjectRecord[]> {
    const projects = await this.db.listProjects(ownerId);
    if (projects.some((p) => p.isDefault)) return projects;
    return [await this.ensureDefault(ownerId), ...projects];
  }

  async ensureDefault(ownerId: string): Promise<ProjectRecord> {
    const existing = await this.db.getDefaultProject(ownerId);
    if (existing) return existing;
    const pending = this.creatingDefault.get(ownerId);
    if (pending) return pending;
    const creation = this.create(ownerId, { name: 'Workspace', kind: 'general', isDefault: true })
      .catch(async (err) => {
        // Another process created it first; the database allows one default per owner.
        const winner = await this.db.getDefaultProject(ownerId);
        if (winner) return winner;
        throw err;
      })
      .finally(() => this.creatingDefault.delete(ownerId));
    this.creatingDefault.set(ownerId, creation);
    return creation;
  }

  async create(
    ownerId: string,
    opts: { name: string; kind: ProjectKind; isDefault?: boolean; requiredChecks?: string[] },
  ): Promise<ProjectRecord> {
    const ownerTag = crypto.createHash('sha256').update(ownerId).digest('hex').slice(0, 6);
    const suffix = crypto.randomBytes(2).toString('hex');
    const repoName = `${slugify(opts.name)}-${ownerTag}${suffix}`;
    const repo = await this.host.ensureRepository({
      name: repoName,
      description: `Dispatch project "${opts.name}"`,
      defaultBranch: 'main',
    });
    const record = await this.db.createProject(ownerId, {
      name: opts.name.trim().slice(0, 80) || 'Project',
      kind: opts.kind,
      host: this.host.kind,
      repo,
      defaultBranch: 'main',
      landMode: 'on_ready',
      requiredChecks: opts.requiredChecks ?? [],
      limits: DEFAULT_PROJECT_LIMITS,
      isDefault: opts.isDefault ?? false,
    });
    await this.applyHostSettings(record);
    return record;
  }

  /** Re-applies branch protection and the webhook after settings change. Idempotent. */
  async applyHostSettings(project: ProjectRecord): Promise<void> {
    await this.host.protectBranch(project.repo, project.defaultBranch, requiredContexts(project));
    if (this.config.webhookBaseUrl && this.config.webhookSecret) {
      await this.host.ensureWebhook(
        project.repo,
        `${this.config.webhookBaseUrl}/api/hooks/code-host`,
        this.config.webhookSecret,
      );
    }
  }

  /** The task's project, assigning the owner's default project to tasks that have none. */
  async projectForTask(ownerId: string, task: Pick<BoardTaskDTO, 'id' | 'projectId'>): Promise<ProjectRecord> {
    if (task.projectId) {
      const project = await this.db.getProject(ownerId, task.projectId);
      if (project) return project;
    }
    const fallback = await this.ensureDefault(ownerId);
    await this.db.updateTask(ownerId, task.id, { projectId: fallback.id });
    return fallback;
  }
}
