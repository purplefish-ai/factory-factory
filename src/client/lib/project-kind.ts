import { ProjectKind } from '@/shared/core/enums';

export function isChiefOfStaffKind(kind: string | null | undefined): boolean {
  return kind === ProjectKind.CHIEF_OF_STAFF;
}

/**
 * Puts the Chief of Staff project first, leaving every other project in the
 * order the server returned. The project is pinned wherever projects are listed
 * or switched.
 */
export function pinChiefOfStaffFirst<T extends { kind?: string | null }>(projects: T[]): T[] {
  if (!projects.some((project) => isChiefOfStaffKind(project.kind))) {
    return projects;
  }
  return [
    ...projects.filter((project) => isChiefOfStaffKind(project.kind)),
    ...projects.filter((project) => !isChiefOfStaffKind(project.kind)),
  ];
}

/**
 * True when no project of the user's own exists: the list is empty or holds only
 * the built-in Chief of Staff. Onboarding keys off this, not the raw list.
 */
export function hasNoCodeProjects(
  projects: ReadonlyArray<{ kind?: string | null }> | undefined
): boolean | undefined {
  return projects?.every((project) => isChiefOfStaffKind(project.kind));
}
