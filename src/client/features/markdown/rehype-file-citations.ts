import type { Element, ElementContent, Root } from 'hast';
import { decodeString } from 'micromark-util-decode-string';
import { scanFileCitations } from './codex-file-citations';

function fileHref(path: string) {
  const uri = /^file:\/\/\//i.test(path);
  if (/^[a-z][\w+.-]*:/i.test(path) && !uri && !/^[a-z]:[\\/]/i.test(path)) {
    return;
  }
  let local = path;
  if (uri) {
    try {
      local = decodeURIComponent(path.slice(7));
    } catch {
      return;
    }
  }
  if (
    local.trim() !== local ||
    /^[\\/]{2}/.test(local) ||
    local.split(/[\\/]/).includes('..') ||
    /\p{Cc}/u.test(local)
  ) {
    return;
  }
  return uri ? path : path.replaceAll('%', '%25').replaceAll('#', '%23').replaceAll('?', '%3F');
}

// GFM can turn a URL inside a quoted path into an autolink. Only consume it
// when its visible text is the exact source, never an explicit Markdown link.
function literalText(node: ElementContent, source: string) {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) {
    return false;
  }
  const text =
    node.type === 'element' && node.tagName === 'a' && node.children.length === 1
      ? node.children[0]
      : node;
  if (text?.type !== 'text') {
    return false;
  }
  const raw = source.slice(start, end);
  return raw === text.value || (node.type === 'text' && decodeString(raw) === text.value);
}

function citationSpan(
  children: ElementContent[],
  last: number,
  limit: number,
  target: number,
  source: string
) {
  while (limit < target) {
    const sibling = children[last + 1];
    if (
      sibling?.position?.end.offset === undefined ||
      sibling.position.start.offset !== limit ||
      !literalText(sibling, source)
    ) {
      return;
    }
    limit = sibling.position.end.offset;
    last++;
  }
  return { last, limit };
}

export function rehypeFileCitations(resolve?: (href: string) => string | null) {
  return () => (root: Root, file: { toString(): string }) => {
    const source = file.toString();
    const citations = scanFileCitations(source);
    if (!citations.length) {
      return;
    }
    let next = 0;
    let linkIndex = 0;
    // A citation split by emphasis or other formatting stays literal. Even
    // then an automatic URL inside it must not become a navigation target.
    function insideCitation(start: number) {
      while ((citations[linkIndex]?.end ?? Infinity) <= start) {
        linkIndex++;
      }
      return (citations[linkIndex]?.start ?? Infinity) <= start;
    }
    function visit(parent: Element) {
      if (['a', 'pre', 'code'].includes(parent.tagName)) {
        return;
      }
      const children = parent.children;
      const result: ElementContent[] = [];
      for (let i = 0; i < children.length; i++) {
        const node = children[i];
        if (!node) {
          continue;
        }
        const start = node.position?.start.offset;
        if (node.type === 'element') {
          if (
            node.tagName === 'a' &&
            start !== undefined &&
            insideCitation(start) &&
            literalText(node, source)
          ) {
            result.push(...node.children);
            continue;
          }
          visit(node);
        }
        const initialEnd = node.position?.end.offset;
        if (
          node.type !== 'text' ||
          start === undefined ||
          initialEnd === undefined ||
          !literalText(node, source)
        ) {
          result.push(node);
          continue;
        }
        let end = initialEnd;
        while ((citations[next]?.start ?? Infinity) < start) {
          next++;
        }
        let offset = start;
        for (
          let citation = citations[next];
          citation && citation.start < end;
          citation = citations[++next]
        ) {
          const span = citationSpan(children, i, end, citation.end, source);
          if (!span) {
            continue;
          }
          i = span.last;
          end = span.limit;
          if (offset < citation.start) {
            result.push({
              type: 'text',
              value: decodeString(source.slice(offset, citation.start)),
            });
          }
          const { path, location } = citation;
          const href = fileHref(path);
          const name = path.split(/[\\/]/).pop();
          if (href && name && resolve?.(href)) {
            result.push({
              type: 'element',
              tagName: 'a',
              properties: { href, title: path },
              children: [{ type: 'text', value: name }],
            });
          } else {
            result.push({ type: 'text', value: path });
          }
          if (location) {
            result.push({ type: 'text', value: ` (${location})` });
          }
          offset = citation.end;
        }
        if (offset === start) {
          result.push(node);
        } else if (offset < end) {
          result.push({ type: 'text', value: decodeString(source.slice(offset, end)) });
        }
      }
      parent.children = result;
    }
    for (const child of root.children) {
      if (child.type === 'element') {
        visit(child);
      }
    }
  };
}
