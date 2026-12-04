import { getMutationKey } from '@trpc/react-query';
import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';
import { useState } from 'react';
import { toast } from 'sonner';
import { createPatchRollback, useOptimisticConfigPatch } from '@/client/data/optimistic-patch';
import { type AppRouter, trpc } from '@/client/data/trpc';

export type VoiceConfigPatch = inferRouterInputs<AppRouter>['voice']['updateConfig'];
export type VoiceConfig = inferRouterOutputs<AppRouter>['voice']['getConfig'];

const voiceRollback = createPatchRollback<VoiceConfig>();

export function useVoiceConfig() {
  return trpc.voice.getConfig.useQuery();
}

/** Saves voice settings one at a time, showing each change before the server confirms it. */
export function useUpdateVoiceConfig() {
  const utils = trpc.useUtils();
  const { mutationOptions, isSaving } = useOptimisticConfigPatch<VoiceConfig, VoiceConfigPatch>({
    mutationKey: getMutationKey(trpc.voice.updateConfig),
    scopeId: 'voice-config',
    cache: {
      cancel: () => utils.voice.getConfig.cancel(),
      getData: () => utils.voice.getConfig.getData(),
      setData: (updater) => utils.voice.getConfig.setData(undefined, updater),
      invalidate: () => utils.voice.getConfig.invalidate(),
    },
    rollback: voiceRollback,
    // The config only says whether a key is stored, never the key.
    visible: ({ apiKey: _apiKey, ...visible }) => visible,
    saveError: { title: "Couldn't save voice settings." },
    refreshError: "Couldn't refresh voice settings.",
  });
  const mutation = trpc.voice.updateConfig.useMutation(mutationOptions);
  return { ...mutation, isSaving };
}

/**
 * The Deepgram API key being entered and whether that exact text was
 * validated. Validity is tied to the validated text rather than a bare
 * boolean, so a validation that resolves after the user edited the field
 * cannot mark the new, unvalidated text as valid.
 */
export function useDeepgramKeyDraft() {
  const [apiKey, setApiKey] = useState('');
  const [validatedKey, setValidatedKey] = useState<string | null>(null);
  const validateApiKey = trpc.voice.validateApiKey.useMutation({
    onSuccess: (result, variables) => {
      if (result.valid) {
        setValidatedKey(variables.apiKey);
        toast.success('Deepgram API key is valid');
      } else {
        // A validation call for a key the user has since edited away from
        // must not clear the valid state of whatever they're validating
        // now — only clobber if this failure is actually for the key still
        // in the field.
        if (variables.apiKey === apiKey) {
          setValidatedKey(null);
        }
        toast.error(`Couldn't validate the Deepgram API key. ${result.error ?? 'Unknown error'}`);
      }
    },
    onError: (error, variables) => {
      if (variables.apiKey === apiKey) {
        setValidatedKey(null);
      }
      toast.error(`Couldn't validate the Deepgram API key. ${error.message}`);
    },
  });
  return {
    apiKey,
    onApiKeyChange: (value: string) => {
      setApiKey(value);
      setValidatedKey(null);
    },
    validated: validatedKey !== null && validatedKey === apiKey,
    validating: validateApiKey.isPending,
    onValidate: () => {
      if (apiKey) {
        validateApiKey.mutate({ apiKey });
      }
    },
    /** Clears the field once the key is saved. */
    reset: () => {
      setApiKey('');
      setValidatedKey(null);
    },
  };
}

export type DeepgramKeyDraft = ReturnType<typeof useDeepgramKeyDraft>;
