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

function readBarrel() {
  const path = join(import.meta.dirname, 'index.ts');
  const source = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true
  );
  // Every module the barrel imports or re-exports, so a local import that is
  // exported under another name is caught too.
  const modules = source.statements.flatMap((statement) =>
    (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
    statement.moduleSpecifier &&
    ts.isStringLiteral(statement.moduleSpecifier)
      ? [statement.moduleSpecifier.text]
      : []
  );
  const declared = source.statements.flatMap((statement) => {
    const exported =
      ts.canHaveModifiers(statement) &&
      ts.getModifiers(statement)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword);
    if (!exported) {
      return [];
    }
    if (ts.isVariableStatement(statement)) {
      return statement.declarationList.declarations.map(({ name }) => name.getText(source));
    }
    return 'name' in statement && statement.name && ts.isIdentifier(statement.name)
      ? [statement.name.text]
      : [];
  });
  const reexported = source.statements.filter(ts.isExportDeclaration).flatMap((statement) => {
    const clause = statement.exportClause;
    if (!(clause && ts.isNamedExports(clause))) {
      return ['*'];
    }
    return clause.elements.flatMap((element) => [
      element.name.text,
      (element.propertyName ?? element.name).text,
    ]);
  });
  return { modules, names: [...declared, ...reexported] };
}

describe('workspace feature barrel', () => {
  const { modules, names } = readBarrel();

  it('reads the barrel', () => {
    expect(modules.length).toBeGreaterThan(0);
  });

  it.each(Object.entries(LAZY_COMPONENTS))(
    'keeps %s out, so it stays behind its lazy import',
    (component, module) => {
      expect(names).not.toContain(component);
      expect(modules).not.toContain(module);
    }
  );
});
