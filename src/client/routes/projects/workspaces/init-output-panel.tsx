import { FollowLog } from '@/client/features/workspace/follow-log';
import { cn } from '@/lib/utils';

interface InitOutputPanelProps {
  output: string | null;
  className: string;
  emptyMessage?: string;
}

export function InitOutputPanel({
  output,
  className,
  emptyMessage = 'Waiting for output…',
}: InitOutputPanelProps) {
  return <FollowLog output={output} emptyMessage={emptyMessage} className={cn('p-2', className)} />;
}
