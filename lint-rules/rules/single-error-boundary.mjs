// Render errors are caught by ErrorBoundary in src/client/error-boundary.tsx,
// which reports them, offers retry and reset, and renders the shared fallback.
// Another boundary subclasses it rather than defining its own lifecycle.
import { isIdentifier } from '../lib/ast.mjs';
import { EXCEPTIONS_SCHEMA, isExceptedFile } from '../lib/exceptions.mjs';
import exceptions from './single-error-boundary.exceptions.json' with { type: 'json' };

const BOUNDARY_MEMBERS = new Set(['componentDidCatch', 'getDerivedStateFromError']);

function memberKeyName(member) {
  if (member.computed) {
    return member.key.type === 'Literal' ? member.key.value : undefined;
  }
  return member.key.type === 'Identifier' ? member.key.name : member.key.value;
}

function checkClass(context, node) {
  if (isIdentifier(node.superClass, 'ErrorBoundary')) {
    return;
  }
  const member = node.body.body.find(
    (candidate) =>
      (candidate.type === 'MethodDefinition' || candidate.type === 'PropertyDefinition') &&
      BOUNDARY_MEMBERS.has(memberKeyName(candidate))
  );
  if (member) {
    context.report({
      node: member,
      message:
        'Use ErrorBoundary from src/client/error-boundary.tsx (its fallback, title, resetKey and showRetry props), or subclass it, instead of defining another error boundary.',
    });
  }
}

export default {
  meta: {
    docs: {
      description:
        'Reject a class defining componentDidCatch or getDerivedStateFromError, other than ErrorBoundary and its subclasses.',
    },
    schema: EXCEPTIONS_SCHEMA,
  },
  create(context) {
    if (isExceptedFile(context, exceptions)) {
      return {};
    }
    return {
      ClassDeclaration(node) {
        checkClass(context, node);
      },
      ClassExpression(node) {
        checkClass(context, node);
      },
    };
  },
};
