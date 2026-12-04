import { describeRuleFixtures } from '../testing/rule-fixtures';

describeRuleFixtures('no-raw-pre', {
  rejected: [
    'const x = <pre className="max-h-40 overflow-y-auto rounded bg-muted">{raw}</pre>;',
    'const x = <pre>{JSON.stringify(input, null, 2)}</pre>;',
  ],
  accepted: [
    'const x = <OutputBlock maxHeight="md">{raw}</OutputBlock>;',
    'const x = <Pre />;',
    'const x = <code>{raw}</code>;',
  ],
});
