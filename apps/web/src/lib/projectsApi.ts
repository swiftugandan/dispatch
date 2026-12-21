import type {
  ChangedFileDTO,
  FileVersionsDTO,
  LandMode,
  ProjectCommitDTO,
  ProjectDTO,
  ProjectKind,
  ProjectTreeEntryDTO,
  TaskChangesResponse,
  WorkerActorId,
} from '@dispatch/contracts';
import { apiJson } from './store';

const enc = encodeURIComponent;

// --- Projects ---

export async function listProjects(): Promise<ProjectDTO[]> {
  return (await apiJson<{ projects: ProjectDTO[] }>('/api/projects')).projects ?? [];
}

export async function createProject(input: { name: string; kind: ProjectKind }): Promise<ProjectDTO> {
  return (
    await apiJson<{ project: ProjectDTO }>('/api/projects', { method: 'POST', body: JSON.stringify(input) })
  ).project;
}

export async function updateProject(
  projectId: string,
  patch: { name?: string; kind?: ProjectKind; landMode?: LandMode; requiredChecks?: string[] },
): Promise<ProjectDTO> {
  return (
    await apiJson<{ project: ProjectDTO }>(`/api/projects/${enc(projectId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })
  ).project;
}

export async function fetchProjectHistory(projectId: string): Promise<ProjectCommitDTO[]> {
  return (await apiJson<{ commits: ProjectCommitDTO[] }>(`/api/projects/${enc(projectId)}/history`)).commits ?? [];
}

/** The project's files on its default branch, or at `ref` (a commit id). */
export async function fetchProjectTree(projectId: string, ref?: string | null): Promise<ProjectTreeEntryDTO[]> {
  const query = ref ? `?ref=${enc(ref)}` : '';
  return (await apiJson<{ entries: ProjectTreeEntryDTO[] }>(`/api/projects/${enc(projectId)}/tree${query}`)).entries ?? [];
}

export async function fetchProjectFile(projectId: string, path: string, ref?: string | null): Promise<FileVersionsDTO> {
  const query = `?path=${enc(path)}${ref ? `&ref=${enc(ref)}` : ''}`;
  return (await apiJson<{ file: FileVersionsDTO }>(`/api/projects/${enc(projectId)}/file${query}`)).file;
}

// --- A task's change ---

export async function fetchTaskChanges(taskId: string): Promise<TaskChangesResponse> {
  return apiJson<TaskChangesResponse>(`/api/tasks/${enc(taskId)}/changes`);
}

export async function fetchTaskFileVersions(taskId: string, path: string): Promise<FileVersionsDTO> {
  return (await apiJson<{ file: FileVersionsDTO }>(`/api/tasks/${enc(taskId)}/changes/file?path=${enc(path)}`)).file;
}

export async function reviewTask(taskId: string, verdict: 'approve' | 'revise', notes: string): Promise<void> {
  await apiJson(`/api/tasks/${enc(taskId)}/review`, { method: 'POST', body: JSON.stringify({ verdict, notes }) });
}

export async function retryTask(taskId: string): Promise<{ runId: string }> {
  return apiJson<{ runId: string }>(`/api/tasks/${enc(taskId)}/retry`, { method: 'POST' });
}

export async function discardTask(taskId: string): Promise<void> {
  await apiJson(`/api/tasks/${enc(taskId)}/discard`, { method: 'POST' });
}

// --- Turns running on the server ---

export async function stopSpecialistRun(taskId: string): Promise<boolean> {
  return (await apiJson<{ stopped: boolean }>('/api/agent/stop', { method: 'POST', body: JSON.stringify({ taskId }) }))
    .stopped;
}

export async function fetchActiveChiefTurn(): Promise<{ turnId: string; kind: string } | null> {
  return (await apiJson<{ turn: { turnId: string; kind: string } | null }>('/api/chief/active')).turn ?? null;
}

export async function stopChiefTurn(turnId: string): Promise<void> {
  await apiJson('/api/chief/stop', { method: 'POST', body: JSON.stringify({ turnId }) });
}

export type { ChangedFileDTO, WorkerActorId };
