import type { inferRouterOutputs } from '@trpc/server';
import { toast } from 'sonner';
import { QUERY_RETRY } from '@/client/data/query-options';
import { type AppRouter, trpc } from '@/client/data/trpc';

export type ToolAuditConfig = inferRouterOutputs<AppRouter>['toolAudit']['getConfig'];
export type ToolAuditConnectionTest = inferRouterOutputs<AppRouter>['toolAudit']['testConnection'];

export function useToolAuditConfig() {
  return trpc.toolAudit.getConfig.useQuery(undefined, { retry: QUERY_RETRY.costlyRead });
}

export function useUpdateToolAudit() {
  const utils = trpc.useUtils();
  return trpc.toolAudit.updateConfig.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.toolAudit.getConfig.invalidate(),
        utils.toolAudit.getStatus.invalidate(),
      ]);
    },
    onError: (error) => {
      toast.error("Couldn't save the audit log settings.", { description: error.message });
    },
  });
}

export function useTestToolAuditConnection() {
  return trpc.toolAudit.testConnection.useMutation({
    onError: (error) => {
      toast.error("Couldn't test the connection.", { description: error.message });
    },
  });
}
