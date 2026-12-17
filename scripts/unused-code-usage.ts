import { join, relative } from 'node:path';
import ts from 'typescript';

type Consumer = 'test' | 'story' | 'other';

function consumer(file: string): Consumer {
  if (/(^|\/)\.storybook\/|\.(stories|story-fixtures)\.[cm]?[jt]sx?$/.test(file)) {
    return 'story';
  }
  if (
    /(^|\/)(__tests__|testing|test-utils)\/|\.(test|spec|test-helpers|test-harness|test-support|fixture)\.[cm]?[jt]sx?$/.test(
      file
    )
  ) {
    return 'test';
  }
  return 'other';
}

function unalias(checker: ts.TypeChecker, symbol: ts.Symbol) {
  return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

type Candidate = {
  kind: 'export' | 'method';
  name: string;
  definition: string;
  consumers: Set<Consumer>;
  references: Set<string>;
};

function site(file: string, node: ts.Node): string {
  const line = node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1;
  return `${file}:${line}`;
}

function unwrap(expression: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isTypeAssertionExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isNonNullExpression(expression)
  ) {
    expression = expression.expression;
  }
  return expression;
}

function isFunction(declaration: ts.Declaration) {
  if (!ts.isVariableDeclaration(declaration) || !declaration.initializer) {
    return ts.isFunctionDeclaration(declaration);
  }
  const value = unwrap(declaration.initializer);
  return ts.isArrowFunction(value) || ts.isFunctionExpression(value);
}

function declarations(
  checker: ts.TypeChecker,
  source: ts.SourceFile,
  file: string,
  candidates: Map<ts.Declaration, Candidate>
) {
  function add(node: ts.Declaration, kind: Candidate['kind'], name: string) {
    candidates.set(node, {
      kind,
      name,
      definition: site(file, node),
      consumers: new Set(),
      references: new Set(),
    });
  }
  const moduleSymbol = checker.getSymbolAtLocation(source);
  for (const symbol of moduleSymbol ? checker.getExportsOfModule(moduleSymbol) : []) {
    const node = unalias(checker, symbol).valueDeclaration;
    if (node?.getSourceFile() === source && isFunction(node)) {
      add(node, 'export', symbol.name);
    }
  }
  if (!file.startsWith('src/backend/services/')) {
    return;
  }
  for (const statement of source.statements) {
    if (!ts.isClassDeclaration(statement) || !statement.name) {
      continue;
    }
    for (const member of statement.members) {
      if (
        ts.isMethodDeclaration(member) &&
        member.body &&
        ts.isIdentifier(member.name) &&
        !(
          ts.getCombinedModifierFlags(member) &
          (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)
        )
      ) {
        add(member, 'method', `${statement.name.text}.${member.name.text}`);
      }
    }
  }
}

function reference(checker: ts.TypeChecker, node: ts.Identifier | ts.StringLiteral) {
  const parent = node.parent;
  // Lazy React routes consume their default export without naming it.
  if (
    ts.isStringLiteral(node) &&
    ts.isCallExpression(parent) &&
    parent.expression.kind === ts.SyntaxKind.ImportKeyword
  ) {
    const module = checker.getSymbolAtLocation(node);
    return module && checker.getExportsOfModule(module).find((entry) => entry.name === 'default');
  }
  if (ts.isShorthandPropertyAssignment(parent)) {
    return checker.getShorthandAssignmentValueSymbol(parent);
  }
  if (ts.isBindingElement(parent) && ts.isObjectBindingPattern(parent.parent)) {
    const key = parent.propertyName ?? parent.name;
    return key === node
      ? checker.getTypeAtLocation(parent.parent).getProperty(node.text)
      : undefined;
  }
  if (ts.isElementAccessExpression(parent) && ts.isStringLiteral(node)) {
    return checker.getTypeAtLocation(parent.expression).getProperty(node.text);
  }
  return ts.isIdentifier(node) ? checker.getSymbolAtLocation(node) : undefined;
}

function usage(consumers: Set<Consumer>) {
  if (consumers.size === 0) {
    return 'unreferenced';
  }
  if (consumers.size === 2) {
    return 'tests-and-stories';
  }
  return consumers.has('test') ? 'test-only' : 'story-only';
}

/** Review aid only. Count value references, including passing a callback without calling it. */
export function collectUsage(root: string) {
  const config = ts.getParsedCommandLineOfConfigFile(
    join(root, 'tsconfig.json'),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic(diagnostic) {
        throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
      },
    }
  );
  if (!config || config.errors.length) {
    throw new Error('Unable to parse tsconfig.json for usage analysis');
  }
  const program = ts.createProgram(config.fileNames, config.options);
  const checker = program.getTypeChecker();
  const candidates = new Map<ts.Declaration, Candidate>();
  const structuralMethods = new Set<string>();
  const sources = program
    .getSourceFiles()
    .filter(
      (source) => !source.isDeclarationFile && !program.isSourceFileFromExternalLibrary(source)
    )
    .map((source) => ({ source, file: relative(root, source.fileName).replaceAll('\\', '/') }))
    .filter(({ file }) => !file.startsWith('prisma/generated/'))
    .sort((a, b) => a.file.localeCompare(b.file));

  for (const { source, file } of sources) {
    if (file.startsWith('src/') && consumer(file) === 'other') {
      declarations(checker, source, file, candidates);
    }
  }
  for (const { source, file } of sources) {
    const role = consumer(file);
    function visit(node: ts.Node): void {
      // Imports and re-exports name bindings. Only their consumers are evidence of use.
      if (
        ts.isImportDeclaration(node) ||
        ts.isExportDeclaration(node) ||
        (ts.isExportAssignment(node) && ts.isIdentifier(unwrap(node.expression))) ||
        ts.isTypeNode(node)
      ) {
        return;
      }
      if (ts.isIdentifier(node) || ts.isStringLiteral(node)) {
        const symbol = reference(checker, node);
        for (const declaration of symbol ? (unalias(checker, symbol).declarations ?? []) : []) {
          // Structural ports (for example, the shutdown graph) hide the
          // concrete class. Avoid reporting same-named methods as unused.
          if (
            role === 'other' &&
            (ts.isMethodSignature(declaration) || ts.isPropertySignature(declaration))
          ) {
            structuralMethods.add(node.text);
          }
          const candidate = candidates.get(declaration);
          if (!candidate || node.parent === declaration) {
            continue;
          }
          candidate.consumers.add(role);
          if (role !== 'other') {
            candidate.references.add(site(file, node));
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  const order = new Intl.Collator('en', { numeric: true });
  return [...candidates.entries()]
    .filter(([declaration, { consumers }]) => {
      if (consumers.has('other')) {
        return false;
      }
      return ts.isMethodDeclaration(declaration)
        ? !structuralMethods.has(declaration.name.getText())
        : consumers.size > 0;
    })
    .map(([, { consumers, references, ...item }]) => ({
      ...item,
      usage: usage(consumers),
      references: [...references],
    }))
    .sort((a, b) => order.compare(a.definition, b.definition));
}
