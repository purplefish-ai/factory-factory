import {
  A2UI_BASIC_CATALOG_ID,
  A2UI_TEST_RUN_CATALOG_ID,
  type TestRunReview,
  TestRunReviewSchema,
  WIDGET_MAX_COMPONENTS,
  WIDGET_MAX_DEPTH,
  WIDGET_RESERVED_DATA_KEYS,
  type WidgetSurface,
} from '@/shared/acp-protocol/protocol/widget-surface';

type BasicSurface = Extract<
  WidgetSurface['createSurface'],
  { catalogId: typeof A2UI_BASIC_CATALOG_ID }
>;
type BasicComponent = BasicSurface['components'][number];
type DataModel = NonNullable<BasicSurface['dataModel']>;

/** A basic-catalog component with its binding resolved and its children attached. */
export type WidgetNode =
  | { id: string; kind: 'Text'; text: string; caption: boolean }
  | { id: string; kind: 'Column' | 'Row'; children: WidgetNode[] }
  | { id: string; kind: 'Card'; child: WidgetNode };

export type ResolvedWidget =
  | { kind: 'basic'; root: WidgetNode }
  | { kind: 'test-run'; report: TestRunReview };

const BindingPath = /^\/([a-zA-Z0-9_-]{1,64})$/;

/**
 * Reads a `@path` binding from the flat data model. Only the data model's own
 * string values are returned: inherited, reserved and accessor properties are
 * never read.
 */
export function readBinding(dataModel: DataModel | undefined, path: string): string | undefined {
  const key = BindingPath.exec(path)?.[1];
  if (!(dataModel && key) || WIDGET_RESERVED_DATA_KEYS.has(key)) {
    return undefined;
  }
  const value: unknown = Object.getOwnPropertyDescriptor(dataModel, key)?.value;
  return typeof value === 'string' ? value : undefined;
}

/**
 * Builds the tree under `root`. The shared schema has already validated the
 * surface; these checks keep the walk bounded if it receives anything else.
 * Any unknown component, missing child, cycle, missing binding or excess size or
 * depth rejects the whole surface, so the caller shows the plain-text fallback.
 */
function resolveBasicTree(surface: BasicSurface): WidgetNode | undefined {
  if (surface.components.length > WIDGET_MAX_COMPONENTS) {
    return undefined;
  }
  const byId = new Map<string, BasicComponent>();
  for (const component of surface.components) {
    if (byId.has(component.id)) {
      return undefined;
    }
    byId.set(component.id, component);
  }

  const visited = new Set<string>();
  const resolveChildren = (ids: string[], depth: number) => {
    const children: WidgetNode[] = [];
    for (const id of ids) {
      const child = resolveNode(id, depth);
      if (!child) {
        return undefined;
      }
      children.push(child);
    }
    return children;
  };
  const resolveNode = (id: string, depth: number): WidgetNode | undefined => {
    const component = byId.get(id);
    if (!component || depth > WIDGET_MAX_DEPTH || visited.has(id)) {
      return undefined;
    }
    visited.add(id);
    switch (component.component) {
      case 'Text': {
        const text =
          typeof component.text === 'string'
            ? component.text
            : readBinding(surface.dataModel, component.text['@path']);
        return text === undefined
          ? undefined
          : { id, kind: 'Text', text, caption: component.variant === 'caption' };
      }
      case 'Column':
      case 'Row': {
        const children = resolveChildren(component.children, depth + 1);
        return children && { id, kind: component.component, children };
      }
      case 'Card': {
        const child = resolveNode(component.child, depth + 1);
        return child && { id, kind: 'Card', child };
      }
      default:
        // A schema component without a case here fails typecheck; input the
        // schema never accepted still falls back at runtime.
        (component) satisfies never;
        return undefined;
    }
  };
  return resolveNode('root', 1);
}

/** Resolves a published surface for rendering, or `undefined` to show the fallback. */
export function resolveWidgetSurface({ createSurface }: WidgetSurface): ResolvedWidget | undefined {
  if (createSurface.catalogId === A2UI_BASIC_CATALOG_ID) {
    const root = resolveBasicTree(createSurface);
    return root && { kind: 'basic', root };
  }
  if (
    createSurface.catalogId !== A2UI_TEST_RUN_CATALOG_ID ||
    createSurface.components.length !== 1
  ) {
    return undefined;
  }
  const report = TestRunReviewSchema.safeParse(createSurface.components[0]);
  return report.success ? { kind: 'test-run', report: report.data } : undefined;
}
