import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { useEffect, useRef, useState } from 'react';
import { Timestamp } from '@/client/components/timestamp';
import { POLL_INTERVAL_MS, STALE_TIME_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Progress } from '@/components/ui/progress';
import { Spinner } from '@/components/ui/spinner';
import { CONTEXT_WARNING_THRESHOLD, type TokenStats } from '@/lib/chat-protocol';
import { cn } from '@/lib/utils';
import type { ProviderPlanUsage, UsageProvider } from '@/shared/provider-usage';
import { formatSessionCost, getUsageColorClass } from './usage-stats-utils';

export interface UsageControlProps {
  tokenStats?: TokenStats;
  planUsage?: ProviderPlanUsage;
  busy?: boolean;
  compacting?: boolean;
  disabled?: boolean;
  refreshing?: boolean;
  error?: boolean;
  onCompact?: () => void;
  onRefresh: () => void;
  onOpenChange?: (open: boolean) => void;
}

function usageColor(percent: number | null) {
  return getUsageColorClass(percent);
}

function getPlanWindows(planUsage: ProviderPlanUsage | undefined) {
  return planUsage?.status === 'available' ? planUsage.windows : [];
}

function getContextUsage(tokenStats: TokenStats | undefined) {
  const used = tokenStats?.contextUsedTokens;
  const capacity = tokenStats?.contextWindow;
  if (
    used == null ||
    !Number.isFinite(used) ||
    used < 0 ||
    capacity == null ||
    !Number.isFinite(capacity) ||
    capacity <= 0
  ) {
    return null;
  }
  return { used, capacity, percent: Math.min((used / capacity) * 100, 100) };
}

function canCompact(
  context: ReturnType<typeof getContextUsage>,
  onCompact: UsageControlProps['onCompact']
) {
  return Boolean(context && onCompact);
}

export function UsageControl({
  tokenStats,
  planUsage,
  busy,
  compacting,
  disabled,
  refreshing,
  error,
  onCompact,
  onRefresh,
  onOpenChange,
}: UsageControlProps) {
  const context = getContextUsage(tokenStats);
  const percent = context?.percent ?? null;
  const windows = getPlanWindows(planUsage);
  const highestPlanUsage = Math.max(0, ...windows.map((window) => window.usedPercent));
  const planWarning = highestPlanUsage >= CONTEXT_WARNING_THRESHOLD * 100;
  const label = `Usage${percent === null ? '' : `: ${Math.round(percent)}% context`}${planWarning ? ', plan limit nearly reached' : ''}`;

  return (
    <Popover onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="compact"
          aria-label={label}
          aria-busy={compacting}
          className={cn('shrink-0 tabular-nums', usageColor(percent))}
        >
          {compacting ? (
            <Spinner aria-hidden="true" />
          ) : (
            <svg
              aria-hidden="true"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              className="-rotate-90"
            >
              <circle
                cx="8"
                cy="8"
                r="6"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                className="opacity-20"
              />
              {percent !== null && (
                <circle
                  cx="8"
                  cy="8"
                  r="6"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  pathLength="100"
                  strokeDasharray={`${percent} 100`}
                  strokeLinecap="round"
                />
              )}
            </svg>
          )}
          <span className="@max-sm/composer:hidden">
            {percent === null ? 'Usage' : `${Math.round(percent)}%`}
          </span>
          {planWarning && (
            <span
              aria-hidden="true"
              className={cn('size-1 rounded-full bg-current', usageColor(highestPlanUsage))}
            />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="top"
        className="max-h-[var(--radix-popover-content-available-height)] w-72 space-y-4 overflow-y-auto p-4 text-xs"
      >
        <div>
          <p className="mb-2 font-medium">Context</p>
          {context ? (
            <>
              <div className="mb-2 flex justify-between gap-2 text-muted-foreground">
                <span>
                  {context.used.toLocaleString()} / {context.capacity.toLocaleString()} tokens
                </span>
                <span>{Math.round(percent ?? 0)}% used</span>
              </div>
              <UsageMeter percent={percent ?? 0} label="Context used" />
            </>
          ) : (
            <p className="text-muted-foreground">Context unavailable</p>
          )}
          {compacting && (
            <p role="status" className="mt-2 text-muted-foreground">
              Compacting context…
            </p>
          )}
        </div>
        {tokenStats?.sessionCost && (
          <div className="flex items-center justify-between gap-2 border-t pt-3">
            <span className="font-medium">Session cost</span>
            <span className="min-w-0 break-words text-right text-muted-foreground tabular-nums">
              {formatSessionCost(tokenStats.sessionCost)}
            </span>
          </div>
        )}
        <div className="space-y-3 border-t pt-3">
          <p className="font-medium">Plan limits</p>
          <PlanWindows
            planUsage={planUsage}
            windows={windows}
            error={error}
            refreshing={refreshing}
          />
        </div>
        <div className="flex items-center justify-between gap-2 border-t pt-3">
          <span className="min-w-0 truncate text-2xs text-muted-foreground">
            {planUsage ? (
              <>
                Updated <Timestamp value={planUsage.updatedAt} format="datetime" />
              </>
            ) : (
              'No reading yet'
            )}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="outline"
              size="xs"
              onClick={onCompact}
              disabled={!canCompact(context, onCompact) || busy || disabled}
              pending={compacting}
              pendingLabel="Compacting…"
            >
              Compact
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Refresh usage"
              pending={refreshing}
              onClick={onRefresh}
            >
              <ArrowClockwiseIcon aria-hidden="true" />
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** A usage bar that takes the usage text color: muted, then warning, then danger. */
function UsageMeter({ percent, label }: { percent: number; label: string }) {
  return (
    <Progress
      value={Math.min(100, Math.max(0, percent))}
      aria-label={label}
      className={cn('h-1 [&>div]:bg-current', usageColor(percent))}
    />
  );
}

function PlanWindows({
  planUsage,
  windows,
  error,
  refreshing,
}: {
  planUsage?: ProviderPlanUsage;
  windows: ProviderPlanUsage['windows'];
  error?: boolean;
  refreshing?: boolean;
}) {
  return (
    <>
      {' '}
      {error ? (
        <p className="text-muted-foreground">Couldn't refresh plan limits. Try again.</p>
      ) : windows.length > 0 ? (
        windows.map((window) => (
          <div key={window.id} className="space-y-1.5">
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">{window.label}</span>
              <span className={usageColor(window.usedPercent)}>
                {Math.round(window.usedPercent)}% used
              </span>
            </div>
            <UsageMeter percent={window.usedPercent} label={`${window.label} used`} />
            <p className="text-2xs text-muted-foreground">
              {window.resetsAt === null ? (
                'Reset time unavailable'
              ) : (
                <>
                  Resets <Timestamp value={window.resetsAt * 1000} format="datetime" />
                </>
              )}
            </p>
          </div>
        ))
      ) : (
        <p className="inline-flex items-center gap-2 text-muted-foreground">
          {!planUsage?.message && refreshing && <Spinner className="size-3" aria-hidden="true" />}
          {planUsage?.message ?? (refreshing ? 'Loading plan limits…' : 'Plan limits unavailable')}
        </p>
      )}
    </>
  );
}

interface ProviderUsageControlProps extends Omit<
  UsageControlProps,
  'planUsage' | 'refreshing' | 'error' | 'onRefresh' | 'onOpenChange'
> {
  provider: UsageProvider;
  claudeAccountId?: string | null;
  codexAccountId?: string | null;
}

/** Read account limits once, on completion, and only poll while details are open. */
export function ProviderUsageControl({
  provider,
  claudeAccountId,
  codexAccountId,
  ...props
}: ProviderUsageControlProps) {
  const [open, setOpen] = useState(false);
  const query = trpc.session.getProviderUsage.useQuery(
    {
      provider,
      ...(provider === 'CODEX' && codexAccountId ? { codexAccountId } : {}),
      ...(provider === 'CLAUDE' && claudeAccountId ? { claudeAccountId } : {}),
    },
    {
      staleTime: STALE_TIME_MS.background,
      refetchInterval: open ? POLL_INTERVAL_MS.background : false,
    }
  );
  const wasBusy = useRef(Boolean(props.busy || props.compacting));
  const { refetch } = query;
  useEffect(() => {
    const busy = Boolean(props.busy || props.compacting);
    if (wasBusy.current && !busy) {
      void refetch();
    }
    wasBusy.current = busy;
  }, [props.busy, props.compacting, refetch]);

  return (
    <UsageControl
      {...props}
      planUsage={query.data}
      refreshing={query.isFetching}
      error={query.isError}
      onRefresh={() => {
        void refetch();
      }}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          void refetch();
        }
      }}
    />
  );
}
