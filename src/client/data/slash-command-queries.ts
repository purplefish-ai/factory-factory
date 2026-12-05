import { STALE_TIME_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';

/**
 * The only reader of `project.listSlashCommands`; `factory/query-owner` keeps
 * other files on it. The server reads the commands from disk (the project's
 * and the user's `.claude/commands`), so a read is reused for the external
 * stale time rather than repeated each time the board's create form opens.
 */
export function useProjectSlashCommands(projectId: string) {
  return trpc.project.listSlashCommands.useQuery(
    { projectId },
    { staleTime: STALE_TIME_MS.external }
  );
}
