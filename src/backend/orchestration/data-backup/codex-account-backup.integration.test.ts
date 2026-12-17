import { createHash } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import { clearIntegrationDatabase } from '@/backend/testing/integration-db';
import { useIntegrationDatabase } from '@/backend/testing/use-integration-database';
import { exportDataSchema } from '@/shared/schemas/export-data.schema';
import { dataBackupService } from './data-backup.service';
vi.mock('@/backend/db', () => ({
  get prisma() {
    return db.prisma;
  },
}));
const db = useIntegrationDatabase();
beforeEach(async () => {
  await clearIntegrationDatabase(db.prisma);
  await db.prisma.project.create({
    data: { id: 'p', name: 'P', slug: 'p', repoPath: '/tmp/p', worktreeBasePath: '/tmp/w' },
  });
  await db.prisma.workspace.create({ data: { id: 'w', projectId: 'p', name: 'W' } });
  await db.prisma.codexAccount.create({
    data: { id: 'managed-b', label: 'Work', kind: 'MANAGED', identityKey: 'a'.repeat(64) },
  });
  await db.prisma.codexAccount.upsert({
    where: { id: 'codex-native-default' },
    update: {},
    create: { id: 'codex-native-default', label: 'Native default', kind: 'NATIVE_DEFAULT' },
  });
  for (const [id, codexAccountId] of [
    ['managed-chat', 'managed-b'],
    ['native-chat', 'codex-native-default'],
  ]) {
    await db.prisma.agentSession.create({
      data: {
        id,
        workspaceId: 'w',
        workflow: 'followup',
        provider: 'CODEX',
        model: 'default',
        codexAccountId,
      },
    });
  }
});
it('roundtrips managed bindings into a fresh database and isolates imported native homes', async () => {
  const exported = exportDataSchema.parse(await dataBackupService.exportData('test'));
  expect(exported.meta.schemaVersion).toBe(8);
  expect(exported.data.codexAccounts).toHaveLength(2);
  await clearIntegrationDatabase(db.prisma);
  await dataBackupService.importData(exported);
  expect(await db.prisma.agentSession.findUnique({ where: { id: 'managed-chat' } })).toMatchObject({
    codexAccountId: 'managed-b',
  });
  const native = await db.prisma.agentSession.findUniqueOrThrow({ where: { id: 'native-chat' } });
  expect(native.codexAccountId).not.toBe('codex-native-default');
  expect(
    await db.prisma.codexAccount.findUnique({ where: { id: native.codexAccountId! } })
  ).toMatchObject({ kind: 'MANAGED', identityKey: null });
  expect(await db.prisma.codexAccount.count()).toBe(3);
});
it('repeatedly roundtrips an imported native fallback identity with one import suffix', async () => {
  await db.prisma.codexAccount.update({
    where: { id: 'codex-native-default' },
    data: { identityKey: `native-email:${'b'.repeat(64)}` },
  });
  let backup = exportDataSchema.parse(await dataBackupService.exportData('test'));
  for (let round = 0; round < 3; round += 1) {
    await clearIntegrationDatabase(db.prisma);
    await dataBackupService.importData(backup);
    backup = exportDataSchema.parse(await dataBackupService.exportData('test'));
    const session = backup.data.agentSessions.find((row) => row.id === 'native-chat');
    const account = backup.data.codexAccounts.find((row) => row.id === session?.codexAccountId);
    expect(account?.kind).toBe('MANAGED');
    expect(account?.identityKey).toMatch(/^native-email:b{64}:imported:[A-Za-z0-9_-]+$/);
    expect(account?.identityKey?.match(/:imported:/g)).toHaveLength(1);
  }
});

it('imports published version 6 without account fields as legacy native bindings', async () => {
  const exported = await dataBackupService.exportData('test');
  const { codexAccounts: _accounts, ...historicalData } = exported.data;
  const historical = {
    ...exported,
    meta: { ...exported.meta, schemaVersion: 6 },
    data: {
      ...historicalData,
      agentSessions: exported.data.agentSessions.map(({ codexAccountId: _account, ...row }) => row),
    },
  };
  const normalized = exportDataSchema.parse(historical);
  expect(normalized.meta.schemaVersion).toBe(6);
  expect(normalized.data.codexAccounts).toEqual([]);
  expect(normalized.data.agentSessions.every((row) => row.codexAccountId === null)).toBe(true);
  await clearIntegrationDatabase(db.prisma);
  await dataBackupService.importData(normalized);
  expect(await db.prisma.agentSession.findMany({ orderBy: { id: 'asc' } })).toEqual([
    expect.objectContaining({ id: 'managed-chat', codexAccountId: null }),
    expect.objectContaining({ id: 'native-chat', codexAccountId: null }),
  ]);
});

it.each([6, 7])(
  'rejects missing account metadata even when an account-bearing backup claims version %s',
  async (schemaVersion) => {
    const exported = await dataBackupService.exportData('test');
    const invalid = {
      ...exported,
      meta: { ...exported.meta, schemaVersion },
      data: { ...exported.data, codexAccounts: [] },
    };
    expect(exportDataSchema.safeParse(invalid).success).toBe(false);
    await expect(dataBackupService.importData(invalid as typeof exported)).rejects.toThrow(
      /account metadata/
    );
    expect(await db.prisma.codexAccount.count()).toBe(2);
  }
);

it('restores Claude bindings as unresolved profiles and exports only account metadata', async () => {
  const configDir = '/private/claude-work-profile';
  const identityKey = 'b'.repeat(64);
  await db.prisma.claudeAccount.create({
    data: { id: 'claude-work', label: 'Claude Work', identityKey, configDir, enabled: false },
  });
  await db.prisma.agentSession.create({
    data: {
      id: 'claude-work-chat',
      workspaceId: 'w',
      workflow: 'followup',
      provider: 'CLAUDE',
      model: 'sonnet',
      claudeAccountId: 'claude-work',
    },
  });
  const exported = exportDataSchema.parse(await dataBackupService.exportData('test'));
  expect(JSON.stringify(exported)).not.toContain(configDir);
  expect(exported.data.claudeAccounts).toEqual([
    { id: 'claude-work', label: 'Claude Work', identityKey, enabled: false },
  ]);
  expect(exported.data.agentSessions.find((row) => row.id === 'claude-work-chat')).toMatchObject({
    claudeAccountId: 'claude-work',
  });

  await clearIntegrationDatabase(db.prisma);
  await dataBackupService.importData(exported);
  expect(await db.prisma.claudeAccount.findUnique({ where: { id: 'claude-work' } })).toMatchObject({
    configDir: null,
    identityKey,
    label: 'Claude Work',
    enabled: false,
  });
  expect(
    await db.prisma.agentSession.findUnique({ where: { id: 'claude-work-chat' } })
  ).toMatchObject({ claudeAccountId: 'claude-work' });
});

it('restores profiles when both the backed-up ID and its derived remap are occupied', async () => {
  const id = 'claude-work';
  const identityKey = 'b'.repeat(64);
  const oldRemap = `imported-claude-${createHash('sha256').update(identityKey).digest('hex')}`;
  await db.prisma.claudeAccount.createMany({
    data: [
      { id, label: 'Existing profile', identityKey: 'c'.repeat(64) },
      { id: oldRemap, label: 'Existing imported profile', identityKey: 'd'.repeat(64) },
    ],
  });
  const exported = exportDataSchema.parse(await dataBackupService.exportData('test'));
  await dataBackupService.importData(
    exportDataSchema.parse({
      ...exported,
      data: {
        ...exported.data,
        claudeAccounts: [{ id, label: ' Restored profile ', identityKey, enabled: false }],
      },
    })
  );
  const restored = await db.prisma.claudeAccount.findUniqueOrThrow({ where: { identityKey } });
  expect(restored.id).not.toBe(id);
  expect(restored.id).not.toBe(oldRemap);
  expect(restored).toMatchObject({ enabled: false, label: 'Restored profile', configDir: null });
});

it('requires Claude account coverage in an account-bearing recovery envelope', async () => {
  await db.prisma.claudeAccount.create({
    data: { id: 'claude-work', label: 'Work', identityKey: 'b'.repeat(64) },
  });
  const exported = await dataBackupService.exportData('test');
  if (!('recovery' in exported.meta)) {
    throw new Error('Expected a recovery envelope');
  }
  const recovery = exported.meta.recovery;
  const withoutClaudeCoverage = {
    ...exported,
    meta: {
      ...exported.meta,
      recovery: {
        ...recovery,
        coverage: recovery.coverage.filter(({ model }) => model !== 'ClaudeAccount'),
      },
    },
  };
  expect(() => exportDataSchema.parse(withoutClaudeCoverage)).toThrow(/Claude account coverage/i);
  const { claudeAccounts: _accounts, ...legacyData } = withoutClaudeCoverage.data;
  // Stripping accounts cannot downgrade the current profile.
  expect(exportDataSchema.safeParse({ ...withoutClaudeCoverage, data: legacyData }).success).toBe(
    false
  );
  if (!('recovery' in legacyData)) {
    throw new Error('Expected recovery data');
  }
  const { prompts: _section, ...sections } = legacyData.recovery;
  const { prompts: _capability, ...capabilities } = recovery.capabilities;
  expect(
    exportDataSchema.safeParse({
      ...exported,
      data: { ...legacyData, recovery: sections },
      meta: {
        ...exported.meta,
        recovery: {
          ...recovery,
          profile: 'base-json-question-responses-1',
          capabilities,
          coverage: withoutClaudeCoverage.meta.recovery.coverage.filter(
            ({ model }) => !['HumanSubmission', 'PromptAuthority', 'PromptAttempt'].includes(model)
          ),
        },
      },
    }).success
  ).toBe(true);
});
