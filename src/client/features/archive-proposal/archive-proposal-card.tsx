import { useState } from 'react';
import { QueryState } from '@/client/components/query-state';
import { StatusCallout } from '@/client/components/status-callout';
import { STALE_TIME_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import type {
  ArchiveProposal,
  ArchiveProposalReference,
  ConfirmArchiveResult,
} from '@/shared/chief-of-staff-tools';

type Props = {
  proposal: ArchiveProposal;
  /** Runs the server-side re-check and archive for the ticked rows. */
  onConfirm: (workspaceIds: string[]) => Promise<ConfirmArchiveResult>;
};

function outcomeText(result: ConfirmArchiveResult['results'][number]) {
  if (result.outcome === 'archived') {
    return 'Archived';
  }
  return result.outcome === 'skipped' ? `Skipped: ${result.reason}` : `Failed: ${result.error}`;
}

/** Presentational card: the model drafts, only this card's button archives. */
export function ArchiveProposalEditor({ proposal, onConfirm }: Props) {
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<ConfirmArchiveResult['results']>();
  const [failure, setFailure] = useState<string>();
  const selected = proposal.items.filter((item) => !unticked.has(item.workspaceId));
  const outcomes = new Map(results?.map((result) => [result.workspaceId, result]));

  const toggle = (id: string, checked: boolean) =>
    setUnticked((current) => {
      const next = new Set(current);
      if (checked) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });

  const archiveSelected = async () => {
    setBusy(true);
    setFailure(undefined);
    try {
      const done = await onConfirm(selected.map((item) => item.workspaceId));
      setResults(done.results);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Archiving failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-label="Proposed archive"
      className="mt-2 space-y-3 rounded-lg border bg-card p-3 text-sm"
    >
      <h3 className="font-medium">Proposed archive</h3>
      <p className="text-xs text-muted-foreground">
        Workspaces idle for at least {proposal.idleForDays} day
        {proposal.idleForDays === 1 ? '' : 's'}. Each is checked again when you click Archive.
      </p>
      {proposal.items.length === 0 ? (
        <p className="text-muted-foreground">No workspace qualifies for archiving.</p>
      ) : (
        <ul className="space-y-2">
          {proposal.items.map((item) => {
            const outcome = outcomes.get(item.workspaceId);
            return (
              <li key={item.workspaceId} className="space-y-1">
                <div className="flex items-center gap-2">
                  <Checkbox
                    aria-label={`Archive ${item.name}`}
                    checked={!unticked.has(item.workspaceId)}
                    disabled={busy || results !== undefined}
                    onCheckedChange={(checked) => toggle(item.workspaceId, checked === true)}
                  />
                  <span className="min-w-0 truncate font-medium">{item.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{item.projectName}</span>
                </div>
                <ul className="ml-6 list-disc pl-4 text-xs text-muted-foreground">
                  {item.checks.map((check) => (
                    <li key={check.condition}>{check.detail}</li>
                  ))}
                </ul>
                {outcome && (
                  <p role="status" className="ml-6 text-xs">
                    {outcomeText(outcome)}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {proposal.rejected.length > 0 && (
        <div className="text-xs text-muted-foreground">
          <p>Not eligible right now:</p>
          <ul className="list-disc pl-4">
            {proposal.rejected.map((item) => (
              <li key={item.workspaceId}>
                {item.workspaceId}: {item.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
      {failure && (
        <StatusCallout tone="danger" role="alert">
          {failure}
        </StatusCallout>
      )}
      {results === undefined && proposal.items.length > 0 && (
        <Button
          size="sm"
          disabled={busy || selected.length === 0}
          onClick={() => void archiveSelected()}
        >
          {busy
            ? 'Archiving…'
            : `Archive ${selected.length} workspace${selected.length === 1 ? '' : 's'}`}
        </Button>
      )}
    </section>
  );
}

/**
 * Wired card for chat. It displays only what the server says about the IDs the
 * tool named, and confirms through the trusted-local procedure.
 */
export function ArchiveProposalCard({ reference }: { reference: ArchiveProposalReference }) {
  const utils = trpc.useUtils();
  const described = trpc.chiefOfStaff.describeArchive.useQuery(reference, {
    meta: { errorToast: false },
    staleTime: STALE_TIME_MS.none,
  });
  const mutation = trpc.chiefOfStaff.confirmArchive.useMutation({
    meta: { errorToast: false },
  });
  const idleForDays = reference.idleForDays;
  const onConfirm = async (workspaceIds: string[]) => {
    const result = await mutation.mutateAsync({ workspaceIds, idleForDays });
    await utils.workspace.listForProject.invalidate();
    return result;
  };
  return (
    <QueryState query={described} errorTitle="Couldn't load the archive proposal">
      {(proposal) => <ArchiveProposalEditor proposal={proposal} onConfirm={onConfirm} />}
    </QueryState>
  );
}
