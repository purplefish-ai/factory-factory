import { useEffect, useMemo } from 'react';
import { logProtocolError } from '@/lib/debug';
import { cn } from '@/lib/utils';
import type { WidgetPublication } from '@/shared/acp-protocol/protocol/widget-surface';
import { TestRunReviewCard } from './test-run-review-card';
import { resolveWidgetSurface, type WidgetNode } from './widget-surface-tree';

// Widget data is untrusted: every string reaches the DOM as a React text child, never as HTML.
function WidgetNodeView({ node }: { node: WidgetNode }) {
  switch (node.kind) {
    case 'Text':
      return (
        <p
          className={cn(
            'm-0 min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]',
            node.caption && 'text-xs text-muted-foreground'
          )}
        >
          {node.text}
        </p>
      );
    case 'Column':
      return (
        <div className="flex min-w-0 flex-col gap-1">
          {node.children.map((child) => (
            <WidgetNodeView key={child.id} node={child} />
          ))}
        </div>
      );
    case 'Row':
      return (
        <div className="flex min-w-0 flex-wrap gap-3">
          {node.children.map((child) => (
            <WidgetNodeView key={child.id} node={child} />
          ))}
        </div>
      );
    case 'Card':
      return (
        <div className="min-w-0">
          <WidgetNodeView node={node.child} />
        </div>
      );
  }
}

export function WidgetSurfaceRenderer({
  widget,
  onDraftFollowup,
}: {
  widget: WidgetPublication;
  onDraftFollowup?: (text: string) => void;
}) {
  const resolved = useMemo(() => resolveWidgetSurface(widget.surface), [widget.surface]);

  useEffect(() => {
    if (!resolved) {
      logProtocolError('[chat] Could not prepare an agent widget', {
        code: 'a2ui-widget-processing-failed',
      });
    }
  }, [resolved]);

  if (!resolved) {
    return (
      <p className="m-0 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{widget.fallback}</p>
    );
  }
  if (resolved.kind === 'test-run') {
    return (
      <section
        aria-label={resolved.report.title}
        data-testid="agent-widget-surface"
        className="min-w-0 max-w-2xl text-sm"
      >
        <TestRunReviewCard report={resolved.report} onDraftFollowup={onDraftFollowup} />
      </section>
    );
  }
  return (
    <section
      aria-label="Agent widget"
      data-testid="agent-widget-surface"
      className="min-w-0 max-h-72 max-w-lg space-y-2 overflow-auto rounded-lg border border-border/70 bg-muted/35 px-3 py-2.5 text-sm"
    >
      <p className="m-0 text-xs font-medium text-muted-foreground">Agent widget</p>
      <WidgetNodeView node={resolved.root} />
    </section>
  );
}
