// The workspace barrel is imported by the shell and the board, so anything it
// re-exports loads eagerly. The route panels and viewers below must stay behind
// their route and viewer lazy imports (docs/architecture/client-loading.md).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const LAZY_COMPONENTS = {
  MainViewContent: './main-view-content',
  WorkspaceContentView: './workspace-content-view',
  RightPanel: './right-panel',
  FileViewer: './file-viewer',
  DiffViewer: './diff-viewer',
};

function barrelExports() {
  const path = join(import.meta.dirname, 'index.ts');
  const source = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true
  );
  return source.statements.filter(ts.isExportDeclaration).flatMap((statement) => {
    const from =
      statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
        ? statement.moduleSpecifier.text
        : undefined;
    const clause = statement.exportClause;
    if (!(clause && ts.isNamedExports(clause))) {
      return [{ name: '*', local: '*', from }];
    }
    return clause.elements.map((element) => ({
      name: element.name.text,
      local: (element.propertyName ?? element.name).text,
      from,
    }));
  });
}

describe('workspace feature barrel', () => {
  const exports = barrelExports();

  it('reads the barrel', () => {
    expect(exports.length).toBeGreaterThan(0);
  });

  it.each(Object.entries(LAZY_COMPONENTS))(
    'keeps %s out, so it stays behind its lazy import',
    (component, module) => {
      expect(
        exports.filter(({ name, local }) => name === component || local === component)
      ).toEqual([]);
      expect(exports.filter(({ from }) => from === module)).toEqual([]);
    }
  );
});
