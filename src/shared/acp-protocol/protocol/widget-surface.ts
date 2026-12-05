import { z } from 'zod';

export const A2UI_BASIC_CATALOG_ID =
  'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';
export const A2UI_TEST_RUN_CATALOG_ID = 'urn:factory-factory:widgets:test-run-review:v1';

export const WIDGET_MAX_COMPONENTS = 64;
export const WIDGET_MAX_DEPTH = 12;
const MaxPublicationBytes = 24 * 1024;
const MaxTestRunSuites = 12;
const MaxSuiteTestCount = 100_000;
const MaxDurationMs = 24 * 60 * 60 * 1000;

const IdentifierSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,64}$/)
  .refine((value) => !Object.hasOwn(Object.prototype, value), 'Reserved identifier');
/** Data model keys no binding may name; the renderer refuses them too. */
export const WIDGET_RESERVED_DATA_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);
const DataKeySchema = IdentifierSchema.refine(
  (value) => !WIDGET_RESERVED_DATA_KEYS.has(value),
  'Reserved data model key'
);
const ComponentTextSchema = z.string().max(1024);
const TextBindingSchema = z.strictObject({ '@path': z.string().regex(/^\/[a-zA-Z0-9_-]{1,64}$/) });
const ChildListSchema = z.array(IdentifierSchema).min(1).max(WIDGET_MAX_COMPONENTS);

const WidgetComponentSchema = z.discriminatedUnion('component', [
  z.strictObject({
    id: IdentifierSchema,
    component: z.literal('Text'),
    text: z.union([ComponentTextSchema, TextBindingSchema]),
    variant: z.enum(['body', 'caption']).optional(),
  }),
  z.strictObject({
    id: IdentifierSchema,
    component: z.literal('Column'),
    children: ChildListSchema,
  }),
  z.strictObject({
    id: IdentifierSchema,
    component: z.literal('Row'),
    children: ChildListSchema,
  }),
  z.strictObject({
    id: IdentifierSchema,
    component: z.literal('Card'),
    child: IdentifierSchema,
  }),
]);

type WidgetComponent = z.infer<typeof WidgetComponentSchema>;

function childrenOf(component: WidgetComponent): string[] {
  if (component.component === 'Text') {
    return [];
  }
  return component.component === 'Card' ? [component.child] : component.children;
}

function validateTree(components: WidgetComponent[]): string | undefined {
  const byId = new Map(components.map((component) => [component.id, component]));
  if (byId.size !== components.length) {
    return 'Component IDs must be unique';
  }

  const visited = new Set<string>();
  const pending = [{ id: 'root', depth: 1 }];
  while (pending.length > 0) {
    const next = pending.pop();
    if (!next) {
      break;
    }
    const { id, depth } = next;
    const component = byId.get(id);
    if (!component) {
      return `Missing component "${id}"`;
    }
    if (visited.has(id)) {
      return `Component "${id}" has a cycle or multiple parents`;
    }
    if (depth > WIDGET_MAX_DEPTH) {
      return `Component tree exceeds depth ${WIDGET_MAX_DEPTH}`;
    }
    visited.add(id);
    pending.push(...childrenOf(component).map((child) => ({ id: child, depth: depth + 1 })));
  }
  return visited.size === byId.size ? undefined : 'Every component must be reachable from root';
}

const BasicSurfaceSchema = z
  .strictObject({
    surfaceId: IdentifierSchema,
    catalogId: z.literal(A2UI_BASIC_CATALOG_ID),
    components: z.array(WidgetComponentSchema).min(1).max(WIDGET_MAX_COMPONENTS),
    dataModel: z.record(DataKeySchema, ComponentTextSchema).optional(),
  })
  .superRefine(({ components, dataModel }, context) => {
    const treeError = validateTree(components);
    if (treeError) {
      context.addIssue({ code: 'custom', path: ['components'], message: treeError });
      return;
    }
    components.forEach((component, index) => {
      if (component.component === 'Text' && typeof component.text !== 'string') {
        const field = component.text['@path'].slice(1);
        if (!(dataModel && Object.hasOwn(dataModel, field))) {
          context.addIssue({
            code: 'custom',
            path: ['components', index, 'text', '@path'],
            message: 'Text binding must reference a string in dataModel',
          });
        }
      }
    });
  });

const LabelSchema = z.string().trim().min(1).max(96);
const ShortTextSchema = z.string().trim().min(1).max(160);
const TestCountSchema = z.number().int().min(0).max(MaxSuiteTestCount);
const DurationSchema = z.number().int().min(0).max(MaxDurationMs);

const TestRunSuiteSchema = z
  .strictObject({
    id: IdentifierSchema,
    name: LabelSchema,
    passed: TestCountSchema,
    failed: TestCountSchema,
    durationMs: DurationSchema,
    failure: z
      .strictObject({
        test: ShortTextSchema,
        detail: ComponentTextSchema.trim().min(1),
      })
      .optional(),
  })
  .refine(({ failed, failure }) => failure === undefined || failed > 0, {
    path: ['failure'],
    message: 'Failure details require at least one failed test',
  });

export const TestRunReviewSchema = z
  .strictObject({
    id: z.literal('root'),
    component: z.literal('TestRunReview'),
    title: LabelSchema,
    command: ShortTextSchema,
    durationMs: DurationSchema,
    suites: z.array(TestRunSuiteSchema).min(1).max(MaxTestRunSuites),
  })
  .refine(({ suites }) => new Set(suites.map((suite) => suite.id)).size === suites.length, {
    path: ['suites'],
    message: 'Suite IDs must be unique',
  });

const TestRunSurfaceSchema = z.strictObject({
  surfaceId: IdentifierSchema,
  catalogId: z.literal(A2UI_TEST_RUN_CATALOG_ID),
  components: z.array(TestRunReviewSchema).length(1),
});

export const WidgetSurfaceSchema = z.strictObject({
  version: z.literal('1.0'),
  createSurface: z.discriminatedUnion('catalogId', [BasicSurfaceSchema, TestRunSurfaceSchema]),
});

export const WidgetPublicationSchema = z
  .strictObject({
    publicationId: IdentifierSchema,
    fallback: z.string().trim().min(1).max(512),
    surface: WidgetSurfaceSchema,
  })
  .refine(
    (publication) =>
      new TextEncoder().encode(JSON.stringify(publication)).length <= MaxPublicationBytes,
    `Widget publication exceeds ${MaxPublicationBytes} bytes`
  );

export type WidgetSurface = z.infer<typeof WidgetSurfaceSchema>;
export type WidgetPublication = z.infer<typeof WidgetPublicationSchema>;
export type TestRunReview = z.infer<typeof TestRunReviewSchema>;
