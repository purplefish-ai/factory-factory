import {
  projectWorkspacePRCollection,
  type WorkspacePRRow,
} from '@/backend/services/workspace/resources/workspace-pr.accessor';
import {
  flattenWorkspaceRatchet,
  type WorkspaceRatchetFields,
  type WorkspaceRatchetRow,
} from '@/backend/services/workspace/resources/workspace-ratchet.accessor';
import {
  flattenWorkspaceRunScript,
  type WorkspaceRunScriptFields,
  type WorkspaceRunScriptRow,
} from '@/backend/services/workspace/resources/workspace-run-script.accessor';
import type { RatchetState } from '@/shared/core';
import type { Prisma, WorkspacePRDiscovery } from '@prisma-gen/client';
import {
  projectWorkspaceFamily,
  workspaceFamilyInclude,
  type WorkspaceFamilyFields,
} from './workspace-family-projection';
import { projectConversationSummary } from './workspace-metadata.accessor';
import { flattenPRDiscovery } from './workspace-pr-discovery.accessor';

/** Flatten side-table inputs at the read boundary; Ratchet state is derived, never stored. */
export type Flattened<T> = Omit<
  T,
  | 'prMonitoring'
  | 'prs'
  | 'prDiscovery'
  | 'runScript'
  | '_count'
  | 'conversationMetadata'
  | 'parentWorkspace'
> &
  WorkspaceFamilyFields &
  WorkspaceRatchetFields &
  ReturnType<typeof projectWorkspacePRCollection> &
  WorkspaceRunScriptFields & {
    ratchetState: RatchetState;
    conversationSummary: ReturnType<typeof projectConversationSummary>;
  };

export function flatten<
  T extends {
    prMonitoring?: WorkspaceRatchetRow | null;
    prs?: WorkspacePRRow[];
    prDiscovery?: WorkspacePRDiscovery | null;
    runScript?: WorkspaceRunScriptRow | null;
    _count?: { prEvents: number; prDeliveries?: number; childWorkspaces?: number };
    parentWorkspace?: Parameters<typeof projectWorkspaceFamily>[0]['parentWorkspace'];
    conversationMetadata?: Parameters<typeof projectConversationSummary>[0];
  },
>(row: T): Flattened<T> {
  const {
    prMonitoring,
    prs = [],
    prDiscovery,
    runScript,
    _count,
    conversationMetadata,
    parentWorkspace,
    ...rest
  } = row;
  const ratchetFields = flattenWorkspaceRatchet(
    prMonitoring,
    _count?.prEvents ?? 0,
    _count?.prDeliveries ?? 0
  );
  return {
    ...rest,
    ...projectWorkspaceFamily({ parentWorkspace, _count }),
    conversationSummary: projectConversationSummary(conversationMetadata),
    ...ratchetFields,
    ...projectWorkspacePRCollection(prs, ratchetFields.ratchetEnabled, true),
    ...flattenPRDiscovery(prDiscovery),
    ...flattenWorkspaceRunScript(runScript),
  };
}

/**
 * Included on every read that has to reproduce the old flat workspace shape.
 * The PR `observation` blob is omitted because flattening never projects it.
 */
export const sideTables = {
  conversationMetadata: true,
  prMonitoring: true,
  prs: { orderBy: { id: 'asc' }, omit: { observation: true } },
  prDiscovery: true,
  runScript: true,
  ...workspaceFamilyInclude,
} satisfies Prisma.WorkspaceInclude;

export type SideTableInclude = typeof sideTables;
