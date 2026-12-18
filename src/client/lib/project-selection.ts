import { localStore } from '@/client/lib/browser-storage';
import { isChiefOfStaffKind } from '@/client/lib/project-kind';

export const SELECTED_PROJECT_KEY = 'factoryfactory_selected_project_slug';

export function readSelectedProjectSlug(
  storage: Pick<Storage, 'getItem'> = localStore
): string | null {
  try {
    return storage.getItem(SELECTED_PROJECT_KEY);
  } catch {
    return null;
  }
}

export function writeSelectedProjectSlug(
  slug: string,
  storage: Pick<Storage, 'setItem'> = localStore
): void {
  try {
    storage.setItem(SELECTED_PROJECT_KEY, slug);
  } catch {
    // Non-blocking: selection still updates even if localStorage is unavailable.
  }
}

/** The project to open when none is saved: the user's own first, else whatever is listed. */
export function pickDefaultProjectSlug(
  projects: ReadonlyArray<{ slug: string; kind?: string | null }> | undefined
): string | undefined {
  return (projects?.find((project) => !isChiefOfStaffKind(project.kind)) ?? projects?.[0])?.slug;
}

export function resolveSelectedProjectSlug(
  projects: Array<{ slug: string; kind?: string }> | undefined
): string | undefined {
  if (!projects || projects.length === 0) {
    return undefined;
  }

  const storedSlug = readSelectedProjectSlug();
  if (storedSlug && projects.some((project) => project.slug === storedSlug)) {
    return storedSlug;
  }

  return pickDefaultProjectSlug(projects);
}
