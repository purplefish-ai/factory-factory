import { useCallback, useEffect, useState } from 'react';
import { getProjectSlugFromPath } from '@/client/lib/project-navigation';
import { readSelectedProjectSlug, writeSelectedProjectSlug } from '@/client/lib/project-selection';

function isProjectSettingsPath(pathname: string): boolean {
  return /^\/projects\/[^/]+\/settings\/?$/i.test(pathname);
}

/**
 * The project a URL selects. Project settings have their own URL owner and
 * leave the global selection alone.
 */
function getSelectingProjectSlug(pathname: string): string | null {
  return isProjectSettingsPath(pathname) ? null : getProjectSlugFromPath(pathname);
}

interface Selection {
  /** The path the selection was last adjusted for. */
  pathname: string;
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
  projects: ReadonlyArray<{ slug: string }> | undefined
) {
  const routeSlug = getSelectingProjectSlug(pathname);
  const [selection, setSelection] = useState<Selection>(() => ({
    pathname,
    slug: routeSlug ?? readSelectedProjectSlug() ?? '',
  }));

  let slug = selection.pathname === pathname ? selection.slug : (routeSlug ?? selection.slug);
  const firstSlug = projects?.[0]?.slug;
  if (!routeSlug && firstSlug && !projects?.some((project) => project.slug === slug)) {
    slug = firstSlug;
  }
  if (selection.pathname !== pathname || selection.slug !== slug) {
    setSelection({ pathname, slug });
  }

  // Storage is outside React; the next visit starts from this selection.
  useEffect(() => {
    if (slug) {
      writeSelectedProjectSlug(slug);
    }
  }, [slug]);

  const selectProjectSlug = useCallback((next: string) => {
    setSelection((current) => ({ ...current, slug: next }));
  }, []);

  return { selectedProjectSlug: slug, selectProjectSlug };
}
