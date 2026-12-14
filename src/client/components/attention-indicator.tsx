import { useUnreadAttention } from '@/client/hooks/use-attention-visit';
import type { AttentionRow } from '@/client/lib/workspace-attention';

export function AttentionIndicator({ workspace }: { workspace: AttentionRow }) {
  const unread = useUnreadAttention(workspace);
  return unread ? (
    <span
      role="img"
      aria-label="Unread request"
      title="Unread request"
      className="size-1.5 shrink-0 self-center rounded-full bg-info"
    />
  ) : null;
}
