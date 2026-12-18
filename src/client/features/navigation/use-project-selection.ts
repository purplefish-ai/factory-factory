import { useEffect, useState } from 'react';
import { useStableCallback } from '@/client/hooks/use-stable-callback';
import { getProjectSlugFromPath, isProjectSettingsPath } from '@/client/lib/project-navigation';
import {
  pickDefaultProjectSlug,
  readSelectedProjectSlug,
  writeSelectedProjectSlug,
} from '@/client/lib/project-selection';

/** The project a URL selects; project settings leave the global selection alone. */
function getSelectingProjectSlug(pathname: string): string | null {
  return isProjectSettingsPath(pathname) ? null : getProjectSlugFromPath(pathname);
}

interface Selection {
  /** A manual choice takes precedence over the URL until navigation. */
  overridePath?: string;
  slug: string;
}

/**
 * The global project selection. A project route selects its project; other
 * routes keep the last selection, falling back to the first project when it
 * names none. Both are worked out while rendering, adjusting the remembered
 * selection in the same render, so no commit shows the previous project.
 */
export function useProjectSelection(
  pathname: string,
  projects: ReadonlyArray<{ slug: string; kind?: string | null }> | undefined
) {
  const routeSlug = getSelectingProjectSlug(pathname);
  const [selection, setSelection] = useState<Selection>(() => ({
    slug: routeSlug ?? readSelectedProjectSlug() ?? '',
  }));

  const overriding = selection.overridePath === pathname;
  let slug = overriding ? selection.slug : (routeSlug ?? selection.slug);
  const firstSlug = pickDefaultProjectSlug(projects);
  if (!routeSlug && firstSlug && !projects?.some((project) => project.slug === slug)) {
    slug = firstSlug;
  }
  if (selection.slug !== slug || (selection.overridePath !== undefined && !overriding)) {
    setSelection({ slug });
  }

  // Storage is outside React; the next visit starts from this selection.
  useEffect(() => {
    if (slug) {
      writeSelectedProjectSlug(slug);
    }
  }, [slug]);

  const selectProjectSlug = useStableCallback((next: string) => {
    setSelection((current) => {
      if (next === current.slug) {
        return current;
      }
      return routeSlug && next !== routeSlug
        ? { slug: next, overridePath: pathname }
        : { slug: next };
    });
  });

  return { selectedProjectSlug: slug, selectProjectSlug };
}
