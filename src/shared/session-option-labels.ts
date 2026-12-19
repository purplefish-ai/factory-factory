/** Catalog, live ACP and saved selections can all spell the same model differently. */
export function formatModelLabel(value: string, label = value): string {
  const original = label || value;
  const short = original.replace(/^gpt-(?=\d)/i, '');
  // Match the provider's version and model name against the ID before changing
  // spacing. Descriptive labels and non-GPT models keep their own typography.
  if (`gpt-${short.replaceAll(' ', '-')}`.toLowerCase() !== value.toLowerCase()) {
    return original;
  }
  return short.replace(
    /^(\d+(?:\.\d+)*)[ -]([a-z])/i,
    (_, version: string, initial: string) => `${version}-${initial.toUpperCase()}`
  );
}

export function formatEffortLabel(value: string, label = value): string {
  if (value === 'xhigh' && /^(xhigh|extra high)$/i.test(label)) {
    return 'Extra High';
  }
  if (label && label.toLowerCase() !== value.toLowerCase()) {
    return label;
  }
  return value
    .split(/[-_]/)
    .filter((part) => part.length > 0)
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1))
    .join(' ');
}
