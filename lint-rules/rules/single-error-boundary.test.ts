import { describe, expect, it } from 'vitest';
import { describeRuleFixtures, readProjectConfig } from '../testing/rule-fixtures';

const RULE = 'factory/single-error-boundary';
const overrides = readProjectConfig().overrides.filter(
  (override) => override.rules[RULE] !== undefined
);

describe('error boundaries', () => {
  it('are checked in src/client and src/components, outside tests, stories and fixtures', () => {
    expect(overrides.map((override) => override.rules[RULE])).toEqual(['error', 'off']);
    expect(overrides[0]?.files).toEqual([
      'src/client/**/*.{ts,tsx}',
      'src/components/**/*.{ts,tsx}',
    ]);
    expect(overrides[1]?.files).toEqual([
      '**/*.test.ts',
      '**/*.test.tsx',
      '**/*.stories.tsx',
      'e2e/**',
      'src/**/{testing,test-utils}/**',
      'src/**/*.{test-helpers,test-support,test-harness}.{ts,tsx}',
      'src/**/*.{story-fixtures,fixture}.{ts,tsx}',
      'src/client/routes/*-fixture.tsx',
      'src/client/**/*-story.tsx',
    ]);
  });
});

const at = (file: string, source: string) => ({ file, source });

describeRuleFixtures('single-error-boundary', {
  rejected: [
    `class PanelBoundary extends Component {
      static getDerivedStateFromError() { return { failed: true }; }
      render() { return this.props.children; }
    }`,
    `class PanelBoundary extends React.Component {
      componentDidCatch(error) { report(error); }
      render() { return this.props.children; }
    }`,
    `const Boundary = class extends Component {
      static getDerivedStateFromError = () => ({ failed: true });
      componentDidCatch() {}
    };`,
    'class PanelBoundary extends Component { [`componentDidCatch`]() {} }',
  ],
  accepted: [
    `class WidgetErrorBoundary extends ErrorBoundary {
      componentDidCatch(error, info) { super.componentDidCatch(error, info); }
    }`,
    `class Store extends Component {
      render() { return null; }
    }`,
    at(
      'src/client/error-boundary.tsx',
      `export class ErrorBoundary extends Component {
        static getDerivedStateFromError(error) { return { error }; }
        componentDidCatch(error, info) {}
      }`
    ),
  ],
});
