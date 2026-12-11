import { describe, expect, it } from 'vitest';
import { describeRuleFixtures, readProjectConfig } from '../testing/rule-fixtures';

const RULE = 'factory/client-copy';
const overrides = readProjectConfig().overrides.filter(
  (override) => override.rules[RULE] !== undefined
);

describe('client copy', () => {
  it('is checked in src/client and src/components, outside tests and stories', () => {
    expect(overrides.map((override) => [override.files, override.rules[RULE]])).toEqual([
      [['src/client/**/*.{ts,tsx}', 'src/components/**/*.{ts,tsx}'], 'error'],
      [['**/*.test.ts', '**/*.test.tsx'], 'off'],
      [['**/*.stories.tsx'], 'off'],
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
    "const placeholder = 'sk-...';",
    'const x = <Input placeholder="Search..." />;',
    "const x = <p>{'...'}</p>;",
    "const ok = value !== 'Confirm';",
    "logger.info('Saved successfully!');",
  ],
});
