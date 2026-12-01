import { z } from 'zod';

export const A2UI_BASIC_CATALOG_ID =
  'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';

const MaxComponents = 64;
const MaxDepth = 12;
const MaxPublicationBytes = 24 * 1024;

const IdentifierSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,64}$/)
  .refine((value) => !Object.hasOwn(Object.prototype, value), 'Reserved identifier');
const ComponentTextSchema = z.string().max(1024);
const TextBindingSchema = z.strictObject({ '@path': z.string().regex(/^\/[a-zA-Z0-9_-]{1,64}$/) });
const ChildListSchema = z.array(IdentifierSchema).min(1).max(MaxComponents);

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
    if (depth > MaxDepth) {
      return `Component tree exceeds depth ${MaxDepth}`;
    }
    visited.add(id);
    pending.push(...childrenOf(component).map((child) => ({ id: child, depth: depth + 1 })));
  }
  return visited.size === byId.size ? undefined : 'Every component must be reachable from root';
}

export const WidgetSurfaceSchema = z.strictObject({
  version: z.literal('1.0'),
  createSurface: z
    .strictObject({
      surfaceId: IdentifierSchema,
      catalogId: z.literal(A2UI_BASIC_CATALOG_ID),
      components: z.array(WidgetComponentSchema).min(1).max(MaxComponents),
      dataModel: z.record(IdentifierSchema, ComponentTextSchema).optional(),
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
    }),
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
