import { formatEffortLabel, formatModelLabel } from '@/shared/session-option-labels';

/** Options shared by the chat defaults and adversarial review selects. */
export const PROVIDER_OPTIONS = [
  { value: 'CLAUDE', label: 'Claude' },
  { value: 'CODEX', label: 'Codex' },
] as const;

export const PROVIDER_DEFAULT_EFFORT = '__provider_default__';

type CatalogOption = { value: string; label: string };

/**
 * Catalog options, plus the saved value when the catalog no longer lists it.
 * `missingLabel` names a saved value the loaded catalog lacks; while the
 * catalog is loading (or failed to load) the raw value is shown instead.
 */
export function withSavedOption(
  options: readonly CatalogOption[] | undefined,
  saved: string,
  missingLabel = saved
): CatalogOption[] {
  if (!options) {
    return [{ value: saved, label: saved }];
  }
  return options.some((option) => option.value === saved)
    ? [...options]
    : [{ value: saved, label: missingLabel }, ...options];
}

export function modelOptions(
  options: readonly CatalogOption[] | undefined,
  saved: string,
  missingLabel?: string
) {
  return withSavedOption(options, saved, missingLabel).map(({ value, label }) => ({
    value,
    label: formatModelLabel(value, label),
  }));
}

export function effortOptions(options: readonly CatalogOption[] | undefined, saved: string | null) {
  return [
    { value: PROVIDER_DEFAULT_EFFORT, label: 'Provider default' },
    ...(saved ? withSavedOption(options, saved) : (options ?? [])).map(({ value, label }) => ({
      value,
      label: formatEffortLabel(value, label),
    })),
  ];
}

export const toEffort = (value: string) => (value === PROVIDER_DEFAULT_EFFORT ? null : value);
