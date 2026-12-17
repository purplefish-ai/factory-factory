import { z } from 'zod';
import { type PrismaModelName, prismaModelNames } from '@/backend/services/registry';
import { promptRecoveryProfile } from '@/shared/schemas/prompt-recovery.schema';
import {
  type RecoveryMetadata,
  currentRecoveryProfile,
  recoveryExclusions,
  recoveryMetadataSchema,
} from '@/shared/schemas/recovery-envelope.schema';

const coverage: Record<
  PrismaModelName,
  Omit<RecoveryMetadata['coverage'][number], 'model'>
> = currentRecoveryProfile.coverage;

export function assertRecoveryModelCoverage(modelNames: readonly string[]): void {
  const names = new Set(modelNames);
  if (
    names.size !== Object.keys(coverage).length ||
    Object.keys(coverage).some((name) => !names.has(name))
  ) {
    throw new Error('Recovery model coverage does not match the current registry');
  }
}
export function createBaseRecoveryManifest(): RecoveryMetadata & {
  profile: typeof promptRecoveryProfile;
} {
  assertRecoveryModelCoverage(prismaModelNames);
  return recoveryMetadataSchema.safeExtend({ profile: z.literal(promptRecoveryProfile) }).parse({
    version: 1,
    profile: promptRecoveryProfile,
    status: 'PARTIAL',
    capabilities: currentRecoveryProfile.capabilities,
    coverage: Object.entries(coverage).map(([model, entry]) => ({
      model,
      ...entry,
    })),
    exclusions: recoveryExclusions(promptRecoveryProfile),
  });
}
