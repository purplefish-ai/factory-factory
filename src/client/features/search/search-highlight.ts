const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Map canonical matches back to the original graphemes for display/copy. */
export function highlightSearchText(
  text: string,
  query: string
): { start: number; text: string; matched: boolean }[] {
  const words = query
    .normalize('NFC')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (!words.length) {
    return [{ start: 0, text, matched: false }];
  }
  // Printable ASCII has one code unit per grapheme and is already NFC.
  const { normalized, rangeAt } = /^[ -~]*$/.test(text)
    ? { normalized: text, rangeAt: null }
    : indexGraphemes(text);
  const expression = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const parts: { start: number; text: string; matched: boolean }[] = [];
  let cursor = 0;
  for (const match of normalized.matchAll(new RegExp(expression, 'giu'))) {
    const last = match.index + match[0].length - 1;
    const start = rangeAt ? rangeAt(match.index)?.rawStart : match.index;
    const end = rangeAt ? rangeAt(last)?.rawEnd : last + 1;
    if (start === undefined || end === undefined || start < cursor) {
      continue;
    }
    if (start > cursor) {
      parts.push({ start: cursor, text: text.slice(cursor, start), matched: false });
    }
    parts.push({ start, text: text.slice(start, end), matched: true });
    cursor = end;
  }
  if (cursor < text.length) {
    parts.push({ start: cursor, text: text.slice(cursor), matched: false });
  }
  return parts;
}

function indexGraphemes(text: string) {
  let normalized = '';
  const ranges = Array.from(segmenter.segment(text), ({ index, segment }) => {
    normalized += segment.normalize('NFC');
    return { end: normalized.length, rawStart: index, rawEnd: index + segment.length };
  });
  // matchAll visits offsets in order. Keep the current grapheme for a
  // second hit inside the same emoji or combining sequence.
  let index = 0;
  function rangeAt(offset: number) {
    let range = ranges[index];
    while (range && range.end <= offset) {
      index += 1;
      range = ranges[index];
    }
    return range;
  }
  return { normalized, rangeAt };
}
