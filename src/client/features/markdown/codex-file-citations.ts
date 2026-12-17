interface FileCitation {
  start: number;
  end: number;
  path: string;
  location?: string;
}

function positiveInteger(value?: string) {
  return value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))
    ? Number(value)
    : undefined;
}

function locationLabel(attributes: Map<string, string>) {
  const start = positiveInteger(attributes.get('line_range_start'));
  const end = positiveInteger(attributes.get('line_range_end'));
  if (start) {
    return end && end > start ? `L${start}–${end}` : `L${start}`;
  }
  const page = positiveInteger(attributes.get('page_number'));
  if (page) {
    return `p. ${page}`;
  }
  const sheet = attributes.get('sheet');
  const range = attributes.get('range');
  return sheet && range ? `${sheet}!${range}` : sheet;
}

function readAttributes(source: string, escapedQuotes: boolean) {
  const attributes = new Map<string, string>();
  const key = /([a-zA-Z0-9_-]+)[ \t]*=[ \t]*/y;
  const bare = /[^ \t\r\n{}'"]+/y;
  let i = 0;
  while (i < source.length) {
    while (source[i] === ' ' || source[i] === '\t') {
      i++;
    }
    if (source[i] === '}') {
      return { attributes, length: i + 1 };
    }
    key.lastIndex = i;
    const name = key.exec(source)?.[1];
    if (!name || attributes.has(name)) {
      return;
    }
    i = key.lastIndex;
    const quote = source[i];
    if (quote === '"' || quote === "'") {
      i++;
      let value = '';
      while (i < source.length && source[i] !== quote) {
        if (source[i] === '\n' || source[i] === '\r') {
          return;
        }
        if (escapedQuotes && source[i] === '\\' && source[i + 1] === quote) {
          i++;
        }
        value += source[i++];
      }
      if (source[i++] !== quote) {
        return;
      }
      attributes.set(name, value);
    } else {
      bare.lastIndex = i;
      const value = bare.exec(source)?.[0];
      if (!value) {
        return;
      }
      attributes.set(name, value);
      i = bare.lastIndex;
    }
    if (source[i] !== ' ' && source[i] !== '\t' && source[i] !== '}') {
      return;
    }
  }
  return undefined;
}

export function scanFileCitations(source: string): FileCitation[] {
  if (!source.includes(':codex-file-citation')) {
    return [];
  }
  const marker = /(?<![:\\]):{1,3}codex-file-citation(?:\[codex-file-citation\])?\{/g;
  const citations: FileCitation[] = [];
  for (let match = marker.exec(source); match; match = marker.exec(source)) {
    // Match codex-acp's scan limit and prefer literal Windows backslashes.
    const body = source.slice(marker.lastIndex, match.index + 4096);
    const parsed = readAttributes(body, false) ?? readAttributes(body, true);
    if (!parsed) {
      continue;
    }
    marker.lastIndex += parsed.length;
    const path = parsed.attributes.get('path');
    if (path?.trim()) {
      citations.push({
        start: match.index,
        end: marker.lastIndex,
        path,
        location: locationLabel(parsed.attributes),
      });
    }
  }
  return citations;
}
