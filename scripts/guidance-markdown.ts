/** Markdown parsing and the types the guidance checks share. */

export type GuidanceRule =
  | 'size'
  | 'pairing'
  | 'references'
  | 'anchors'
  | 'commands'
  | 'indexes'
  | 'records'
  | 'recipes';

export type GuidanceViolation = {
  file: string;
  rule: GuidanceRule;
  problem: string;
  fix: string;
};

/** Files that exist in the working tree and Git does not ignore. */
export type GuidanceRepository = {
  files: readonly string[];
  isFile(path: string): boolean;
  exists(path: string): boolean;
  read(path: string): string;
};

/** The first path segments of the repository's files, split by what they name. */
export type TopLevelNames = { directories: ReadonlySet<string>; files: ReadonlySet<string> };

/** Every Markdown file but the changelog, whose entries record what was true then. */
export function isReferenceScope(path: string): boolean {
  return path.endsWith('.md') && path !== 'CHANGELOG.md';
}

export type ReferenceProblem = { problem: string; fix: string };

/** `reference`, as written, names an anchor that `file` lacks. */
export function missingAnchor(reference: string, file: string): ReferenceProblem {
  return {
    problem: `\`${reference}\` names a heading that does not exist in ${file}.`,
    fix: `point it at a heading ${file} has (GitHub's slug: lower case, spaces to hyphens, punctuation dropped), or drop the anchor.`,
  };
}

/**
 * Content with `\n` line endings and fenced code blocks blanked, keeping line
 * numbers. A fence may be indented any amount, as it is inside a nested list.
 */
export function withoutFencedCode(content: string): string {
  let fence: { marker: string; length: number } | undefined;
  return content
    .split(/\r\n|\r|\n/)
    .map((line) => {
      const match = /^[ \t]*(`{3,}|~{3,})/.exec(line);
      if (fence === undefined) {
        if (match?.[1] !== undefined) {
          fence = { marker: match[1][0] ?? '`', length: match[1].length };
          return '';
        }
        return line;
      }
      if (
        match?.[1] !== undefined &&
        match[1][0] === fence.marker &&
        match[1].length >= fence.length &&
        line.trim() === match[1]
      ) {
        fence = undefined;
      }
      return '';
    })
    .join('\n');
}

// A code span may wrap onto the next line but never crosses a blank line.
export const codeSpanPattern = /`([^`\n]+(?:\n(?![ \t]*\n)[^`\n]*)*)`/g;

const linkPatterns = [
  /!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g,
  /^ {0,3}\[[^\]]+\]:[ \t]*<?([^\s>]+)>?/gm,
];

/** The targets of inline links and link definitions in prose whose fences are blanked. */
export function markdownLinkTargets(prose: string): { index: number; target: string }[] {
  // Blank code spans so link syntax inside them is not read as a link.
  const masked = prose.replace(codeSpanPattern, (span) => span.replace(/[^\n]/g, ' '));
  return linkPatterns.flatMap((pattern) =>
    [...masked.matchAll(pattern)].map((match) => ({ index: match.index, target: match[1] ?? '' }))
  );
}

export function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let position = text.indexOf('\n'); position !== -1 && position < index;) {
    line += 1;
    position = text.indexOf('\n', position + 1);
  }
  return line;
}

/** Heading text without inline HTML tags, which GitHub renders, not slugs. */
function withoutHtmlTags(text: string): string {
  let result = '';
  let inTag = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index] ?? '';
    if (inTag) {
      inTag = character !== '>';
    } else if (character === '<' && /[a-z/!]/i.test(text[index + 1] ?? '')) {
      inTag = true;
    } else {
      result += character;
    }
  }
  return result;
}

export function githubHeadingSlug(heading: string): string {
  return withoutHtmlTags(heading)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replaceAll(' ', '-');
}

export function markdownAnchors(content: string): Set<string> {
  const anchors = new Set<string>();
  const occurrences = new Map<string, number>();
  const addHeading = (heading: string) => {
    const slug = githubHeadingSlug(heading);
    const seen = occurrences.get(slug);
    anchors.add(seen === undefined ? slug : `${slug}-${seen}`);
    occurrences.set(slug, (seen ?? 0) + 1);
  };
  // Lines of the current paragraph, which a setext underline turns into a heading.
  let paragraph: string[] = [];
  for (const line of withoutFencedCode(content).split('\n')) {
    const atxHeading = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line)?.[1];
    if (atxHeading !== undefined) {
      addHeading(atxHeading);
      paragraph = [];
    } else if (paragraph.length > 0 && /^ {0,3}(?:=+|-+)[ \t]*$/.test(line)) {
      addHeading(paragraph.join(' '));
      paragraph = [];
    } else if (/^ {0,3}[^\s#>|<*+\-=]/.test(line) && !/^ {0,3}\d+[.)]\s/.test(line)) {
      paragraph.push(line.trim());
    } else {
      paragraph = [];
    }
    for (const match of line.matchAll(/<a\s[^>]*(?:id|name)="([^"]+)"/g)) {
      if (match[1] !== undefined) {
        anchors.add(match[1]);
      }
    }
  }
  return anchors;
}

export function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Whether a Markdown file has the anchor; other targets are not checked. */
export function hasAnchor(repository: GuidanceRepository, file: string, anchor: string): boolean {
  if (anchor === '' || !file.endsWith('.md') || !repository.isFile(file)) {
    return true;
  }
  // Heading slugs are lowercase; explicit `<a id>` anchors keep their case.
  const anchors = markdownAnchors(repository.read(file));
  return anchors.has(anchor) || anchors.has(anchor.toLowerCase());
}
