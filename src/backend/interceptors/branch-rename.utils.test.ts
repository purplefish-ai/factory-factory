import { describe, expect, it, vi } from 'vitest';
import { extractMatchingCommands, generateBranchName } from './branch-rename.utils';

describe('extractMatchingCommands', () => {
  it('warns for invalid command fields and still checks alternate names', () => {
    const warn = vi.fn();
    const event = {
      toolUseId: 'tool',
      toolName: 'Bash',
      input: { command: 123, cmd: 'git status' },
    };
    expect(extractMatchingCommands(event, /git/, { warn })).toEqual(['git status']);
    expect(warn).toHaveBeenCalledExactlyOnceWith('[Tool Input] Bash.command has unexpected type', {
      toolName: 'Bash',
      key: 'command',
      actualType: 'number',
    });
  });

  it.each([
    ['global', /git push/g],
    ['sticky', /git push/y],
  ])('matches every candidate with a %s regex', (_name, commandRegex) => {
    const event = {
      toolUseId: 'tool',
      toolName: 'git push tool',
      input: {
        command: 'git push command',
        cmd: 'git push cmd',
        title: 'git push title',
      },
    };

    expect(extractMatchingCommands(event, commandRegex)).toEqual([
      'git push command',
      'git push cmd',
      'git push title',
      'git push tool',
    ]);
    expect(commandRegex.lastIndex).toBe(0);
  });
});

describe('generateBranchName', () => {
  it.each([
    [
      { branchPrefix: 'owner', workspaceName: 'Fix Authentication Bug' },
      'owner/fix-authentication-bug',
    ],
    [{ branchPrefix: '', workspaceName: 'Add user login' }, 'add-user-login'],
    [
      { branchPrefix: 'user', workspaceName: 'Fix: the @#$ weird (bug) [123]' },
      'user/fix-the-weird-bug-123',
    ],
    [{ branchPrefix: 'user', workspaceName: '' }, ''],
    [{ branchPrefix: '', workspaceName: '---hello world---' }, 'hello-world'],
  ])('normalizes $workspaceName to $expected', (input, expected) => {
    expect(generateBranchName(input)).toBe(expected);
  });

  it('limits the generated slug to 30 characters', () => {
    expect(
      generateBranchName({
        branchPrefix: '',
        workspaceName: 'This is a very long workspace name that should be truncated',
      })
    ).toHaveLength(30);
  });
});
