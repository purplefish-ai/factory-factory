import { Timestamp } from '@/client/components/timestamp';
import { Progress } from '@/components/ui/progress';
import type { ProviderPlanUsage } from '@/shared/provider-usage';

export function AccountPlanUsage({ usage }: { usage: ProviderPlanUsage }) {
  return usage.status === 'available' && usage.windows.length ? (
    usage.windows.map((window) => (
      <div key={window.id} className="space-y-1 text-xs">
        <div className="flex justify-between gap-2">
          <span>{window.label}</span>
          <span>{Math.round(window.usedPercent)}% used</span>
        </div>
        <Progress
          value={Math.max(0, Math.min(100, window.usedPercent))}
          aria-label={`${window.label} used`}
          className="h-1"
        />
        <p className="text-muted-foreground">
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
    <p className="text-xs text-muted-foreground">{usage.message ?? 'Usage unavailable'}</p>
  );
}
