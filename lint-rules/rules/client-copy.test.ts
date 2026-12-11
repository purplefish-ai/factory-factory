import { describe, expect, it } from 'vitest';
import { describeRuleFixtures, readProjectConfig } from '../testing/rule-fixtures';

const RULE = 'factory/client-copy';
const overrides = readProjectConfig().overrides.filter(
  (override) => override.rules[RULE] !== undefined
);

describe('client copy', () => {
  it('is checked in src/client and src/components, outside tests, stories and fixtures', () => {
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

describeRuleFixtures('client-copy', {
  rejected: [
    "toast.success('Settings saved successfully');",
    "toast('PR approved!');",
    'toast.error(`Deleted ${name}!`);',
    "toast.error(\"Couldn't save.\", { description: 'Saved successfully' });",
    "runInBackground(refresh(), 'Refreshed successfully');",
    'const x = <ConfirmDialog title="Are you sure?" confirmText="Delete" />;',
    'const x = <ConfirmDialog title="Delete automation?" confirmText="Confirm" />;',
    'const x = <Dialog description="Are you sure you want to delete this?" />;',
    'const x = <Button pendingLabel="Saving...">Save</Button>;',
    "const x = <Button pendingLabel={pending ? 'Archiving...' : undefined}>Archive</Button>;",
    'const x = <p>Loading...</p>;',
    "const x = <p>{isPending ? 'Loading...' : null}</p>;",
    'const x = <IconButton label="Open Sub-agent" />;',
    'const x = <span>Stop sub-agent</span>;',
    'const x = <Button>Confirm</Button>;',
    "toast.promise(save(), { loading: 'Saving...', success: 'Saved' });",
    "toast.promise(save(), { loading: 'Saving…', success: 'Saved successfully' });",
    'const x = <Dialog confirmLabel="Confirm" />;',
    'const x = <ConfirmDialog title="Delete automation?" pendingText="Deleting..." />;',
    'const x = <IconButton aria-label="Stop sub-agent" />;',
    'const x = <p>Done!</p>;',
  ],
  accepted: [
    "toast.success('PR approved');",
    'toast.error("Couldn\'t load projects.", { description: error.message });',
    'runInBackground(refresh(), "Couldn\'t refresh data.");',
    'const x = <ConfirmDialog title="Delete automation?" confirmText="Delete" />;',
    'const x = <Button pendingLabel="Saving…">Save</Button>;',
    'const x = <p>Loading…</p>;',
    'const x = <IconButton label="Open subagent" />;',
    'const x = <code>git log main...HEAD</code>;',
    'const x = <code><span>git log main...HEAD</span></code>;',
    'const x = <OutputBlock><span>{status}</span> Saved successfully!</OutputBlock>;',
    "const x = <OutputBlock><p>{'npm install...'}</p></OutputBlock>;",
    "const placeholder = 'sk-...';",
    'const x = <Input placeholder="Search..." />;',
    "const x = <p>{'...'}</p>;",
    "const ok = value !== 'Confirm';",
    "logger.info('Saved successfully!');",
  ],
});
