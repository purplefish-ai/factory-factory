import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import type { z } from 'zod/v3';

const require = createRequire(import.meta.url);
const requireFromCore = createRequire(require.resolve('@a2ui/web_core'));
const commonjs: typeof z = requireFromCore('zod').z;
const esm: typeof z = requireFromCore(
  requireFromCore.resolve('zod').replace(/index\.cjs$/, 'index.js')
).z;

describe.each([
  ['CommonJS', commonjs],
  ['ESM', esm],
] as const)('A2UI Zod collection limits (%s)', (_build, zod) => {
  it.each([
    [
      'array maximum',
      (item: z.ZodType<string>) => zod.array(item).max(1),
      ['first', 'second'],
      ['ok'],
    ],
    [
      'array exact length',
      (item: z.ZodType<string>) => zod.array(item).length(1),
      ['first', 'second'],
      ['ok'],
    ],
    [
      'set maximum',
      (item: z.ZodType<string>) => zod.set(item).max(1),
      new Set(['first', 'second']),
      new Set(['ok']),
    ],
  ] as const)('skips item validation above the %s', async (_limit, schemaFor, oversized, valid) => {
    const validateItem = vi.fn(() => true);
    const schema = schemaFor(zod.string().refine(validateItem));
    const sync = schema.safeParse(oversized);
    const asynchronous = await schema.safeParseAsync(oversized);

    for (const result of [sync, asynchronous]) {
      expect(result.success).toBe(false);
      expect(result.error?.issues).toMatchObject([{ code: 'too_big', maximum: 1 }]);
    }
    expect(validateItem).not.toHaveBeenCalled();
    expect(schema.safeParse(valid)).toEqual({ success: true, data: valid });
    expect(validateItem).toHaveBeenCalledOnce();
  });
});
