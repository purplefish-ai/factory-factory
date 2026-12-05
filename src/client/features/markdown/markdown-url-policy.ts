// Streamdown's exported `defaultUrlTransform` returns every URL unchanged: its
// default rehype plugins (raw HTML, sanitize, harden) do the filtering, and
// the renderer replaces those plugins with its own HTML policy. This keeps the
// safe-protocol policy react-markdown applied (micromark's `sanitizeUri`
// without the encoding), so `javascript:` and other script-capable URLs are
// blanked in links and images on every Markdown surface.
const SAFE_PROTOCOL = /^(https?|ircs?|mailto|xmpp)$/i;

/** Returns the URL when it is relative or uses a safe protocol, otherwise `''`. */
export function safeMarkdownUrl(url: string): string {
  const colon = url.indexOf(':');
  const questionMark = url.indexOf('?');
  const numberSign = url.indexOf('#');
  const slash = url.indexOf('/');
  if (
    // No protocol: relative.
    colon === -1 ||
    // A first colon after `/`, `?` or `#` is not a protocol separator.
    (slash !== -1 && colon > slash) ||
    (questionMark !== -1 && colon > questionMark) ||
    (numberSign !== -1 && colon > numberSign) ||
    SAFE_PROTOCOL.test(url.slice(0, colon))
  ) {
    return url;
  }
  return '';
}
