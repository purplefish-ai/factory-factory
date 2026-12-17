import type { z } from 'zod';
import { MetadataSearchAccessor } from '@/backend/services/search/resources/metadata-search.accessor';
import { SearchInputSchema, SearchResultSchema } from '@/shared/search';

export function createMetadataSearchService() {
  const accessor = new MetadataSearchAccessor();
  return {
    stop: () => accessor.stop(),
    async search(input: z.input<typeof SearchInputSchema>, signal?: AbortSignal) {
      const parsed = SearchInputSchema.parse(input);
      const query = parsed.query.replace(/\s+/g, ' ').normalize('NFC').toLowerCase();
      const candidates = await accessor.search(
        {
          ...parsed,
          query,
        },
        signal
      );
      return candidates.map((result) =>
        SearchResultSchema.parse({
          ...result,
          matchSnippet: matchedSnippet(result, query),
        })
      );
    },
  };
}

function matchedSnippet(
  result: { title: string; subtitle: string; snippetText: string },
  query: string
): string | null {
  const visible = `${result.title} ${result.subtitle}`.normalize('NFC').toLowerCase();
  const missing = query.split(' ').find((word) => word && !visible.includes(word));
  if (!missing) {
    return null;
  }
  const source = result.snippetText.normalize('NFC');
  const text = (
    source.split(/\r?\n/).find((line) => line.toLowerCase().includes(missing)) ?? source
  ).replace(/\s+/g, ' ');
  const index = text.toLowerCase().indexOf(missing);
  if (index < 0) {
    return null;
  }
  const start = Math.max(0, index - 40);
  const end = Math.min(text.length, index + 140);
  const snippet = text.slice(start, end).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '');
  return `${start ? '…' : ''}${snippet}${end < text.length ? '…' : ''}`;
}
