import { describeRuleFixtures } from '../testing/rule-fixtures';

describeRuleFixtures('no-raw-details', {
  rejected: [
    'const x = <details><summary>Raw payload</summary>{raw}</details>;',
    'const x = <details open className="text-xs">{children}</details>;',
  ],
  accepted: [
    'const x = <Disclosure summary="Raw payload">{raw}</Disclosure>;',
    'const x = <Details />;',
    'const label = "<details>";',
  ],
});
