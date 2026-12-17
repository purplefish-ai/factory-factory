import { expect, expectTypeOf, it } from 'vitest';
import {
  type InteractiveWorkspaceSource,
  workspaceCreationSourceSchema,
} from './workspace-creation-source';

it('limits workspace.create to the four interactive sources', () => {
  expectTypeOf<InteractiveWorkspaceSource['type']>().toEqualTypeOf<
    'MANUAL' | 'RESUME_BRANCH' | 'GITHUB_ISSUE' | 'LINEAR_ISSUE'
  >();
  for (const type of ['CHILD_WORKSPACE', 'PERIODIC_TASK', 'EVENT_AGENT']) {
    expect(
      workspaceCreationSourceSchema.safeParse({
        type,
        projectId: 'project',
        name: 'Internal',
        parentWorkspaceId: 'parent',
        periodicTaskId: 'task',
        initialPrompt: 'Run',
      }).success
    ).toBe(false);
  }
});

it('keeps launch options scoped to the sources that accept them', () => {
  const fields = {
    projectId: 'project',
    name: 'Feature',
    startupModePreset: 'plan',
    provider: 'CODEX',
    initialPrompt: '',
    model: ' model ',
  };
  expect(workspaceCreationSourceSchema.parse({ type: 'MANUAL', ...fields })).toMatchObject({
    model: 'model',
    startupModePreset: 'plan',
    initialPrompt: '',
  });
  expect(
    workspaceCreationSourceSchema.safeParse({
      type: 'MANUAL',
      ...fields,
      parentWorkspaceId: 'parent',
    }).success
  ).toBe(false);
  expect(
    workspaceCreationSourceSchema.parse({ type: 'RESUME_BRANCH', branchName: 'branch', ...fields })
  ).toEqual({
    type: 'RESUME_BRANCH',
    branchName: 'branch',
    projectId: 'project',
    name: 'Feature',
  });
  for (const issue of [
    { type: 'GITHUB_ISSUE', issueNumber: 1 },
    { type: 'LINEAR_ISSUE', issueId: 'abc', issueIdentifier: 'ENG-1' },
  ]) {
    const source = workspaceCreationSourceSchema.parse({ ...issue, issueUrl: 'url', ...fields });
    expect(source).toMatchObject({
      startupModePreset: 'plan',
      provider: 'CODEX',
      initialPrompt: '',
    });
    expect(source).not.toHaveProperty('model');
  }
});
