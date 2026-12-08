import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import type { TestRunReview } from '@/shared/acp-protocol/protocol/widget-surface';

type TestSuite = TestRunReview['suites'][number];

function formatDuration(durationMs: number): string {
  if (durationMs < 1000) {
    return `${durationMs} ms`;
  }
  return `${(durationMs / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} s`;
}

function TestRunTotals({ report }: { report: TestRunReview }) {
  const passed = report.suites.reduce((count, suite) => count + suite.passed, 0);
  const failed = report.suites.reduce((count, suite) => count + suite.failed, 0);

  return (
    <dl
      aria-label="Test run totals"
      className="grid grid-cols-3 divide-x divide-border border-y bg-muted/35 py-2.5 tabular-nums"
    >
      <div className="min-w-0 px-3 sm:px-4">
        <dt className="text-xs text-muted-foreground">Passed</dt>
        <dd className="text-lg font-semibold text-success [overflow-wrap:anywhere]">
          {passed.toLocaleString()}
        </dd>
      </div>
      <div className="min-w-0 px-3 sm:px-4">
        <dt className="text-xs text-muted-foreground">Failed</dt>
        <dd
          className={
            failed
              ? 'text-lg font-semibold text-destructive [overflow-wrap:anywhere]'
              : 'text-lg font-semibold [overflow-wrap:anywhere]'
          }
        >
          {failed.toLocaleString()}
        </dd>
      </div>
      <div className="min-w-0 px-3 sm:px-4">
        <dt className="text-xs text-muted-foreground">Duration</dt>
        <dd className="text-lg font-semibold [overflow-wrap:anywhere]">
          {formatDuration(report.durationMs)}
        </dd>
      </div>
    </dl>
  );
}

function TestSuiteRow({
  suite,
  label,
  selected,
  onSelect,
}: {
  suite: TestSuite;
  label: string;
  selected: boolean;
  onSelect?: (checked: boolean) => void;
}) {
  return (
    <li className="border-t border-border">
      <Collapsible className="group/suite">
        <div className="flex min-w-0 items-center gap-2.5 py-2">
          {onSelect && (
            <Checkbox
              checked={selected}
              aria-label={`Select ${label}`}
              className="relative after:absolute after:-inset-2 [@media(any-pointer:coarse)]:after:-inset-[11px]"
              onCheckedChange={(checked) => onSelect(checked === true)}
            />
          )}
          <div className="min-w-0 flex-1">
            {suite.failure ? (
              <CollapsibleTrigger asChild>
                <Button
                  type="button"
                  size="compact"
                  variant="ghost"
                  className="-ms-2 h-auto min-h-7 max-w-[calc(100%+0.5rem)] justify-start text-start whitespace-normal"
                >
                  <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
                  <CaretDownIcon
                    aria-hidden="true"
                    className="text-muted-foreground transition-transform group-data-[state=open]/suite:rotate-180 motion-reduce:transition-none"
                  />
                </Button>
              </CollapsibleTrigger>
            ) : (
              <div className="py-1 text-xs font-medium [overflow-wrap:anywhere]">{label}</div>
            )}
            <div className="text-xs text-muted-foreground">
              {suite.passed.toLocaleString()} passed
              {suite.failed > 0 && ` · ${suite.failed.toLocaleString()} failed`}
            </div>
          </div>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {formatDuration(suite.durationMs)}
          </span>
        </div>
        {suite.failure && (
          <CollapsibleContent className="mb-2.5 space-y-1 rounded-md bg-muted/45 px-3 py-2 text-xs [overflow-wrap:anywhere]">
            <p className="font-mono">{suite.failure.test}</p>
            <p className="whitespace-pre-wrap text-muted-foreground">{suite.failure.detail}</p>
          </CollapsibleContent>
        )}
      </Collapsible>
    </li>
  );
}

type TestRunReviewCardProps = {
  report: TestRunReview;
  onDraftFollowup?: (text: string) => void;
};

export function TestRunReviewCard({ report, onDraftFollowup }: TestRunReviewCardProps) {
  const failedSuites = report.suites.filter((suite) => suite.failed > 0);
  const [filter, setFilter] = useState<'failed' | 'all'>(
    failedSuites.length > 0 ? 'failed' : 'all'
  );
  const [selected, setSelected] = useState(
    () => new Set(failedSuites.slice(0, 1).map(({ id }) => id))
  );
  const [drafted, setDrafted] = useState(false);
  const selectedSuites = report.suites.filter((suite) => selected.has(suite.id));
  const selectedFailures = selectedSuites.filter((suite) => suite.failed > 0);
  const shownSuites = filter === 'failed' ? failedSuites : report.suites;
  const suiteNameCounts = new Map<string, number>();
  for (const { name } of report.suites) {
    suiteNameCounts.set(name, (suiteNameCounts.get(name) ?? 0) + 1);
  }

  function suiteLabel({ id, name }: TestSuite) {
    return (suiteNameCounts.get(name) ?? 0) > 1 ? `${name} (${id})` : name;
  }

  function selectSuite(id: string, checked: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
    setDrafted(false);
  }

  function draftFollowup(kind: 'investigate' | 'rerun') {
    const chosenSuites = kind === 'investigate' ? selectedFailures : selectedSuites;
    if (!onDraftFollowup || chosenSuites.length === 0) {
      return;
    }
    const names = new Intl.ListFormat(undefined, { type: 'conjunction' }).format(
      chosenSuites.map(suiteLabel)
    );
    const draft =
      kind === 'investigate'
        ? `Investigate the failures in ${names}. Explain the first concrete cause you find and suggest the smallest fix.`
        : `Rerun ${names}. Report which tests still fail and whether their output changed.`;
    onDraftFollowup(draft);
    setDrafted(true);
  }

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card text-card-foreground">
      <header className="px-3 py-3 sm:px-4">
        <h3 className="text-base font-semibold [overflow-wrap:anywhere]">{report.title}</h3>
        <p className="mt-0.5 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {report.command} · {report.suites.length}{' '}
          {report.suites.length === 1 ? 'suite' : 'suites'}
        </p>
      </header>
      <TestRunTotals report={report} />
      <div className="px-3 pt-2 sm:px-4">
        <fieldset className="flex min-w-0 flex-wrap gap-1 pb-2">
          <legend className="sr-only">Filter test suites</legend>
          <Button
            type="button"
            variant={filter === 'failed' ? 'secondary' : 'ghost'}
            size="sm"
            aria-pressed={filter === 'failed'}
            onClick={() => setFilter('failed')}
          >
            Failures ({failedSuites.length})
          </Button>
          <Button
            type="button"
            variant={filter === 'all' ? 'secondary' : 'ghost'}
            size="sm"
            aria-pressed={filter === 'all'}
            onClick={() => setFilter('all')}
          >
            All suites ({report.suites.length})
          </Button>
        </fieldset>
        {shownSuites.length ? (
          <ul className="max-h-72 overflow-y-auto">
            {shownSuites.map((suite) => (
              <TestSuiteRow
                key={suite.id}
                suite={suite}
                label={suiteLabel(suite)}
                selected={selected.has(suite.id)}
                onSelect={onDraftFollowup ? (checked) => selectSuite(suite.id, checked) : undefined}
              />
            ))}
          </ul>
        ) : (
          <p className="pb-3 text-xs text-muted-foreground">No failed suites.</p>
        )}
      </div>
      {onDraftFollowup && (
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/35 px-3 py-2.5 sm:px-4">
          <div className="text-xs text-muted-foreground">
            <p>{selectedSuites.length} selected</p>
            <p role="status">{drafted ? 'Draft added to composer.' : ''}</p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={selectedSuites.length === 0}
              onClick={() => draftFollowup('rerun')}
            >
              Draft rerun
            </Button>
            <Button
              type="button"
              size="sm"
              className="bg-brand text-brand-foreground hover:bg-brand/90"
              disabled={selectedFailures.length === 0}
              onClick={() => draftFollowup('investigate')}
            >
              Draft investigation
            </Button>
          </div>
        </footer>
      )}
    </div>
  );
}
