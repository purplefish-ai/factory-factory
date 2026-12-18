import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  discoverProductionTypeScriptFiles,
  isProductionTypeScriptFile,
  parseTypeScriptImports,
  REPOSITORY_ROOT,
  resolveRepositoryModule,
} from '@/backend/testing/typescript-import-test-utils';

const TRPC_ROOT = resolve(REPOSITORY_ROOT, 'src/backend/trpc');

const TRPC_RUNTIME_FILES = discoverProductionTypeScriptFiles(TRPC_ROOT);

const ALLOWED_PURE_BACKEND_IMPORTS = new Map<string, ReadonlySet<string>>([
  // This projection's runtime closure is the shared config schema and Zod only;
  // it reads no service or application graph, unlike the settings use case.
  ['src/backend/orchestration/project-query-projection', new Set(['toPublicProject'])],
  // Every dependency of the archive rule is injected; it imports only shared types.
  [
    'src/backend/orchestration/chief-of-staff/archive-candidates.orchestrator',
    new Set(['evaluateArchiveCandidate']),
  ],
  ['src/backend/services/github', new Set(['classifyGitHubCLIError'])],
  [
    'src/backend/services/workspace',
    new Set([
      'computePendingRequestType',
      'toWorkspaceDerivedStateInput',
      'getWorkspaceInitPolicy',
      'parseGithubUrl',
    ]),
  ],
]);

function isBackendRuntimeModule(repositoryPath: string): boolean {
  return /^src\/backend\/(?:services|orchestration|db)(?:\/|$)/.test(repositoryPath);
}

function importViolation(moduleSpecifier: string, binding: string): string {
  return `${moduleSpecifier}#${binding}`;
}

function findNamedBindingViolations(
  moduleSpecifier: string,
  namedBindings: ts.NamedImportBindings
): string[] {
  if (ts.isNamespaceImport(namedBindings)) {
    return [importViolation(moduleSpecifier, '*')];
  }

  const allowedBindings = ALLOWED_PURE_BACKEND_IMPORTS.get(moduleSpecifier);
  return namedBindings.elements.flatMap((element) => {
    if (element.isTypeOnly) {
      return [];
    }

    const importedName = element.propertyName?.text ?? element.name.text;
    return allowedBindings?.has(importedName)
      ? []
      : [importViolation(moduleSpecifier, importedName)];
  });
}

function findImportDeclarationViolations(
  importer: string,
  statement: ts.ImportDeclaration
): string[] {
  if (!ts.isStringLiteral(statement.moduleSpecifier)) {
    return [];
  }

  const moduleSpecifier = resolveRepositoryModule(importer, statement.moduleSpecifier.text);
  if (!(moduleSpecifier && isBackendRuntimeModule(moduleSpecifier))) {
    return [];
  }

  const importClause = statement.importClause;
  if (!importClause) {
    return [importViolation(moduleSpecifier, 'side-effect')];
  }
  if (importClause.isTypeOnly) {
    return [];
  }

  const violations = importClause.name ? [importViolation(moduleSpecifier, 'default')] : [];
  if (importClause.namedBindings) {
    violations.push(...findNamedBindingViolations(moduleSpecifier, importClause.namedBindings));
  }
  return violations;
}

function findForbiddenBackendImports(
  source: string,
  importer = 'src/backend/trpc/runtime-imports.ts'
): string[] {
  const { importDeclarations } = parseTypeScriptImports(source, importer);
  return importDeclarations.flatMap((statement) =>
    findImportDeclarationViolations(importer, statement)
  );
}

describe('tRPC context dependencies', () => {
  it('discovers every supported production TypeScript extension', () => {
    expect(
      ['router.ts', 'router.tsx', 'router.mts', 'router.cts'].every(isProductionTypeScriptFile)
    ).toBe(true);
    expect(
      ['router.test.ts', 'router.spec.tsx', 'router.d.ts'].some(isProductionTypeScriptFile)
    ).toBe(false);

    const parsed = parseTypeScriptImports(
      "import { z } from 'zod'; export const element = <div />;",
      'runtime.tsx'
    );
    expect(parsed.importDeclarations).toHaveLength(1);
  });

  it('discovers all production tRPC modules and helpers', () => {
    expect(TRPC_RUNTIME_FILES).toEqual(
      expect.arrayContaining([
        'src/backend/trpc/index.ts',
        'src/backend/trpc/issue-filter.ts',
        'src/backend/trpc/log-file-reader.ts',
        'src/backend/trpc/trpc.ts',
      ])
    );
    expect(TRPC_RUNTIME_FILES.some((file) => file.endsWith('.test.ts'))).toBe(false);
  });

  it.each(TRPC_RUNTIME_FILES)('%s uses context runtime dependencies', (file) => {
    const source = readFileSync(resolve(REPOSITORY_ROOT, file), 'utf8');

    expect(findForbiddenBackendImports(source, file), file).toEqual([]);
  });

  describe('import classification', () => {
    it('rejects unknown named runtime bindings without spanning import declarations', () => {
      const source = `
        import { z } from 'zod';
        import {
          parseGithubUrl,
          unknownRuntime as renamedRuntime,
        } from '@/backend/services/workspace';
        import type { WorkspaceWithProject } from '@/backend/orchestration/types';
      `;

      expect(findForbiddenBackendImports(source)).toEqual([
        'src/backend/services/workspace#unknownRuntime',
      ]);
    });

    it('rejects namespace, default, and side-effect imports from runtime modules', () => {
      expect(
        findForbiddenBackendImports(`
          import runtimeDefault from '@/backend/services/session';
          import * as workspaceRuntime from '@/backend/services/workspace';
          import '@/backend/orchestration/workspace-lifecycle/reconciliation.service';
        `)
      ).toEqual([
        'src/backend/services/session#default',
        'src/backend/services/workspace#*',
        'src/backend/orchestration/workspace-lifecycle/reconciliation.service#side-effect',
      ]);
    });

    it('rejects relative and absolute imports of backend runtime modules', () => {
      const absoluteSessionPath = resolve(process.cwd(), 'src/backend/services/session/index.ts');

      expect(
        findForbiddenBackendImports(
          `
            import { workspaceService } from '../services/workspace';
            import sessionRuntime from '${absoluteSessionPath}';
          `,
          'src/backend/trpc/new.trpc.ts'
        )
      ).toEqual([
        'src/backend/services/workspace#workspaceService',
        'src/backend/services/session/index#default',
      ]);
    });

    it('allows only the named pure public projector from its orchestration module', () => {
      expect(
        findForbiddenBackendImports(`
        import { toPublicProject as projectResponse } from '@/backend/orchestration/project-query-projection';
      `)
      ).toEqual([]);
      expect(
        findForbiddenBackendImports(`
        import { otherBinding } from '@/backend/orchestration/project-query-projection';
        import * as projection from '@/backend/orchestration/project-query-projection';
        import { updateProjectSettings } from '@/backend/orchestration/project-settings.orchestrator';
      `)
      ).toEqual([
        'src/backend/orchestration/project-query-projection#otherBinding',
        'src/backend/orchestration/project-query-projection#*',
        'src/backend/orchestration/project-settings.orchestrator#updateProjectSettings',
      ]);
    });

    it('allows type-only imports and explicitly approved pure helpers', () => {
      expect(
        findForbiddenBackendImports(`
          import type { ClosedSessionTranscript } from '@/backend/services/session';
          import {
            classifyGitHubCLIError,
            type GitHubCLIHealthStatus,
          } from '@/backend/services/github';
          import { parseGithubUrl as parseRepositoryUrl } from '@/backend/services/workspace';
        `)
      ).toEqual([]);
    });
  });
});
