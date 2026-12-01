import { A2uiSurface, createComponentImplementation } from '@a2ui/react';
import { Catalog, MessageProcessor, type ResolvedChildRef } from '@a2ui/web_core';
import { CardApi, ColumnApi, RowApi, TextApi } from '@a2ui/web_core/catalogs/basic/v1';
import { Fragment, type ReactNode, useLayoutEffect, useState } from 'react';
import { logProtocolError } from '@/lib/debug';
import { cn } from '@/lib/utils';
import {
  A2UI_BASIC_CATALOG_ID,
  type WidgetPublication,
  type WidgetSurface,
} from '@/shared/acp-protocol/protocol/widget-surface';

const Text = createComponentImplementation(TextApi, ({ props }) => (
  <p
    className={cn(
      'm-0 min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]',
      props.variant === 'caption' && 'text-xs text-muted-foreground'
    )}
  >
    {typeof props.text === 'string' ? props.text : ''}
  </p>
));

function renderChildren(
  children: (string | ResolvedChildRef)[],
  renderChild: (id: string, basePath?: string) => ReactNode
) {
  return children.map((child) => {
    const id = typeof child === 'string' ? child : child.id;
    const basePath = typeof child === 'string' ? undefined : child.basePath;
    return <Fragment key={id}>{renderChild(id, basePath)}</Fragment>;
  });
}

const Column = createComponentImplementation(ColumnApi, ({ props, buildChild }) => (
  <div className="flex min-w-0 flex-col gap-1">
    {renderChildren(props.children ?? [], buildChild)}
  </div>
));

const Row = createComponentImplementation(RowApi, ({ props, buildChild }) => (
  <div className="flex min-w-0 flex-wrap gap-3">
    {renderChildren(props.children ?? [], buildChild)}
  </div>
));

const Card = createComponentImplementation(CardApi, ({ props, buildChild }) => (
  <div className="min-w-0">{props.child && buildChild(props.child)}</div>
));

const catalog = new Catalog(A2UI_BASIC_CATALOG_ID, '1.0', [Text, Column, Row, Card], []);

function createWidgetProcessor(message: WidgetSurface) {
  const processor = new MessageProcessor([catalog]);
  if (processor.processMessagesWithErrors(message).length > 0) {
    processor.dispose();
    throw new Error('Unable to process the widget surface');
  }
  return processor;
}

function WidgetSurfaceView({
  processor,
  surfaceId,
  fallback,
}: {
  processor: ReturnType<typeof createWidgetProcessor> | null;
  surfaceId: string;
  fallback: string;
}) {
  const surface = processor?.model.surfacesMap.get(surfaceId);
  if (!surface) {
    return <p className="m-0 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{fallback}</p>;
  }
  return (
    <section
      aria-label="Agent widget"
      data-testid="agent-widget-surface"
      className="max-h-72 max-w-lg min-w-0 space-y-2 overflow-auto rounded-lg border border-border/70 bg-muted/35 px-3 py-2.5 text-sm"
    >
      <p className="m-0 text-xs font-medium text-muted-foreground">Agent widget</p>
      <A2uiSurface surface={surface} />
    </section>
  );
}

export function WidgetSurfaceRenderer({ widget }: { widget: WidgetPublication }) {
  const surfaceMessage = widget.surface;
  const [resolved, setResolved] = useState<{
    message: WidgetSurface;
    processor: ReturnType<typeof createWidgetProcessor>;
  } | null>(null);

  // Once the lazy chunk is loaded, initialize the bounded surface before paint
  // so the transcript does not briefly size the row for its plain-text fallback.
  useLayoutEffect(() => {
    let processor: ReturnType<typeof createWidgetProcessor>;
    try {
      processor = createWidgetProcessor(surfaceMessage);
    } catch {
      logProtocolError('[chat] Could not prepare an agent widget', {
        code: 'a2ui-widget-processing-failed',
      });
      return;
    }
    setResolved({ message: surfaceMessage, processor });
    return () => processor.dispose();
  }, [surfaceMessage]);

  return (
    <WidgetSurfaceView
      processor={resolved?.message === surfaceMessage ? resolved.processor : null}
      surfaceId={surfaceMessage.createSurface.surfaceId}
      fallback={widget.fallback}
    />
  );
}
