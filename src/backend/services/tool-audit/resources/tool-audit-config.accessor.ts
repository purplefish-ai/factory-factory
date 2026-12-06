import { randomUUID } from 'node:crypto';
import { prisma } from '@/backend/db';
import type { ToolAuditConfig } from '@prisma-gen/client';

const SINGLETON_ID = 'singleton';

export type ToolAuditConfigData = Omit<ToolAuditConfig, 'id' | 'installationId' | 'updatedAt'>;

export const toolAuditConfigAccessor = {
  /** The saved row, or null when it has never been saved (the feature is off). */
  get(): Promise<ToolAuditConfig | null> {
    return prisma.toolAuditConfig.findUnique({ where: { id: SINGLETON_ID } });
  },

  /** Save the settings. The installation ID is created once and then kept. */
  save(data: ToolAuditConfigData): Promise<ToolAuditConfig> {
    return prisma.toolAuditConfig.upsert({
      where: { id: SINGLETON_ID },
      create: { id: SINGLETON_ID, installationId: randomUUID(), ...data },
      update: data,
    });
  },
};
