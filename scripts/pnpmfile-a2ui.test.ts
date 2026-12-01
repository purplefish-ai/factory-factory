import { describe, expect, it } from 'vitest';
import { hooks } from '../.pnpmfile.mjs';

function rendererPackage(name = '@a2ui/react', version = '0.16.1') {
  return {
    name,
    version,
    dependencies: { zod: '^3.25.76' },
    peerDependencies: { react: '^19.0.0', zod: '^3.25.76' },
  };
}

describe('A2UI renderer pnpm compatibility', () => {
  it('keeps Zod as a dependency but drops its peer requirement for the pinned renderer', () => {
    expect(hooks.readPackage(rendererPackage())).toEqual({
      name: '@a2ui/react',
      version: '0.16.1',
      dependencies: { zod: '^3.25.76' },
      peerDependencies: { react: '^19.0.0' },
    });
  });

  it.each([
    ['@a2ui/react', '0.16.2'],
    ['@a2ui/other', '0.16.1'],
  ])('preserves the package manifest for %s at %s', (name, version) => {
    const original = rendererPackage(name, version);

    expect(hooks.readPackage(original)).toEqual(rendererPackage(name, version));
  });
});
