import type { LandMode, ProjectDTO, ProjectKind } from '@dispatch/contracts';

export const PROJECT_KIND_LABEL: Record<ProjectKind, string> = {
  general: 'General',
  writing: 'Writing',
  research: 'Research',
  code: 'Code',
};

export const LAND_MODE_LABEL: Record<LandMode, string> = {
  on_ready: 'Lands when ready',
  on_approval: 'Waits for you',
};

/** One line that tells people what a project holds and how its work lands. */
export function describeProject(project: Pick<ProjectDTO, 'kind' | 'landMode'>): string {
  return `${PROJECT_KIND_LABEL[project.kind]} · ${LAND_MODE_LABEL[project.landMode]}`;
}
