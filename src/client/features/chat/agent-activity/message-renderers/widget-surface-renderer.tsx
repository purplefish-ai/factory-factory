import {
  A2uiSurface,
  createBinderlessComponentImplementation,
  createComponentImplementation,
} from '@a2ui/react';
import {
  Catalog,
  type ComponentContext,
  MessageProcessor,
  type ResolvedChildRef,
} from '@a2ui/web_core';
import { CardApi, ColumnApi, RowApi, TextApi } from '@a2ui/web_core/catalogs/basic/v1';
import { createContext, Fragment, type ReactNode, use, useLayoutEffect, useState } from 'react';
import { z } from 'zod';
import { logProtocolError } from '@/lib/debug';
import { cn } from '@/lib/utils';
import {
  A2UI_BASIC_CATALOG_ID,
  A2UI_TEST_RUN_CATALOG_ID,
  TestRunReviewSchema,
  type WidgetPublication,
  type WidgetSurface,
} from '@/shared/acp-protocol/protocol/widget-surface';
import { TestRunReviewCard } from './test-run-review-card';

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

const basicCatalog = new Catalog(A2UI_BASIC_CATALOG_ID, '1.0', [Text, Column, Row, Card], []);
const WidgetDraftContext = createContext<((text: string) => void) | undefined>(undefined);

function TestRunReviewView({ context }: { context: ComponentContext }) {
  const onDraftFollowup = use(WidgetDraftContext);
  const report = TestRunReviewSchema.parse(context.componentModel.componentTree);
  return <TestRunReviewCard report={report} onDraftFollowup={onDraftFollowup} />;
}

function createTestRunCatalog() {
  // Derive the SDK schema from the shared boundary validator. The JSON Schema
  // keeps this independent of the Zod version bundled inside the A2UI SDK.
  const catalog = Catalog.fromJson({
    catalogId: A2UI_TEST_RUN_CATALOG_ID,
    protocolVersion: '1.0',
    components: { TestRunReview: z.toJSONSchema(TestRunReviewSchema, { io: 'input' }) },
  });
  const api = catalog.components.get('TestRunReview');
  if (!api) {
    throw new Error('Missing test run widget catalog entry');
  }
  const TestRunReview = createBinderlessComponentImplementation(api, TestRunReviewView);
  return new Catalog(A2UI_TEST_RUN_CATALOG_ID, '1.0', [TestRunReview], []);
}

const testRunCatalog = createTestRunCatalog();

function createWidgetProcessor(message: WidgetSurface) {
  const processor = new MessageProcessor([basicCatalog, testRunCatalog]);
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
  testRunTitle,
  onDraftFollowup,
}: {
  processor: ReturnType<typeof createWidgetProcessor> | null;
  surfaceId: string;
  fallback: string;
  testRunTitle?: string;
  onDraftFollowup?: (text: string) => void;
}) {
  const surface = processor?.model.surfacesMap.get(surfaceId);
  if (!surface) {
    return <p className="m-0 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{fallback}</p>;
  }
  const testRun = testRunTitle !== undefined;
  return (
    <section
      aria-label={testRunTitle ?? 'Agent widget'}
      data-testid="agent-widget-surface"
      className={cn(
        'min-w-0 text-sm',
        testRun
          ? 'max-w-2xl'
          : 'max-h-72 max-w-lg space-y-2 overflow-auto rounded-lg border border-border/70 bg-muted/35 px-3 py-2.5'
      )}
    >
      {!testRun && <p className="m-0 text-xs font-medium text-muted-foreground">Agent widget</p>}
      <WidgetDraftContext value={onDraftFollowup}>
        <A2uiSurface surface={surface} />
      </WidgetDraftContext>
    </section>
  );
}

export function WidgetSurfaceRenderer({
  widget,
  onDraftFollowup,
}: {
  widget: WidgetPublication;
  onDraftFollowup?: (text: string) => void;
}) {
  const surfaceMessage = widget.surface;
  const { createSurface } = surfaceMessage;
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
      surfaceId={createSurface.surfaceId}
      fallback={widget.fallback}
      testRunTitle={
        createSurface.catalogId === A2UI_TEST_RUN_CATALOG_ID
          ? (createSurface.components[0]?.title ?? 'Test run review')
          : undefined
      }
      onDraftFollowup={onDraftFollowup}
    />
  );
}
