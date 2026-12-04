import { useProjectHeaderNavigation } from '@/client/features/navigation';

export function useWorkspaceProjectNavigation() {
  const { selectedProjectSlug, projects, handleProjectChange, handleCurrentProjectSelect } =
    useProjectHeaderNavigation();

  return {
    slug: selectedProjectSlug,
    projects,
    handleProjectChange,
    handleCurrentProjectSelect,
  };
}
