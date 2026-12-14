function stripLineSuffix(pathname: string): string {
  return pathname.replace(/(?::\d+){1,2}$/, '');
}

function appendNormalizedSegment(
  segments: string[],
  segment: string,
  hasLeadingSlash: boolean
): void {
  if (!segment || segment === '.') {
    return;
  }

  if (segment === '..') {
    const previousSegment = segments[segments.length - 1];
    if (segments.length > 0 && previousSegment !== '..') {
      segments.pop();
    } else if (!hasLeadingSlash) {
      segments.push(segment);
    }
    return;
  }

  segments.push(segment);
}

function normalizePathForComparison(pathname: string, usesWindowsPathSemantics: boolean): string {
  const normalizedInput = usesWindowsPathSemantics ? pathname.replace(/\\/g, '/') : pathname;
  const hasLeadingSlash =
    normalizedInput.startsWith('/') ||
    (usesWindowsPathSemantics && /^[A-Za-z]:\//.test(normalizedInput));
  const segments: string[] = [];

  for (const segment of normalizedInput.split('/')) {
    appendNormalizedSegment(segments, segment, hasLeadingSlash);
  }

  const normalized = `${hasLeadingSlash ? '/' : ''}${segments.join('/')}`.replace(/\/+$/, '');
  if (normalized) {
    return normalized;
  }

  return hasLeadingSlash ? '/' : '.';
}

function decodeRawPath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function resolveTempFileLink(href: string): string | null {
  const rawPath = href.trim().replace(/^file:\/\/(?=\/)/i, '');
  if (!rawPath.startsWith('/')) {
    return null;
  }
  const path = stripLineSuffix(decodeRawPath(rawPath.split(/[?#]/, 1)[0] ?? ''));
  if (
    !/^\/(?:private\/)?tmp\/.+/.test(path) ||
    path.endsWith('/') ||
    path.includes('\0') ||
    path.split('/').includes('..')
  ) {
    return null;
  }
  return path;
}

// Recognize file-shaped links before URL parsing anchors them at the app origin.
// Leave extensionless navigation links, schemes and absolute paths to the URL handler.
function resolveRelativeFileLink(href: string, windowsHost: boolean): string | null {
  const decoded = stripLineSuffix(decodeRawPath(href.trim().split(/[?#]/, 1)[0] ?? ''));
  const path = windowsHost ? decoded.replace(/\\/g, '/') : decoded;
  if (
    path.startsWith('/') ||
    (windowsHost ? path.includes(':') : /^[a-z][a-z0-9+.-]*:/i.test(path)) ||
    path.includes('\\') ||
    path.includes('\0') ||
    path.split('/').includes('..') ||
    !/[^/.]\.[^/.]+$/.test(path)
  ) {
    return null;
  }
  return normalizePathForComparison(path, windowsHost);
}

function getPathnameFromHref(href: string, origin?: string): string | null {
  const trimmed = href.trim();
  if (!trimmed) {
    return null;
  }

  // `new URL` would parse a bare Windows path such as `C:/repo` as a URL with
  // protocol `c:`, so treat drive-letter paths as raw paths. Markdown renderers
  // percent-encode backslashes, so also accept `C:%5Crepo`. Drop any query or
  // fragment, as the URL branch does via `url.pathname`.
  if (/^[A-Za-z]:(?:[\\/]|%5C)/i.test(trimmed)) {
    return decodeRawPath(trimmed.split(/[?#]/, 1)[0] ?? trimmed);
  }

  try {
    const base = origin ?? 'http://localhost';
    const url = new URL(trimmed, base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'file:') {
      return null;
    }
    if (origin && url.origin !== origin && url.protocol !== 'file:') {
      return null;
    }
    return decodeURIComponent(url.pathname);
  } catch {
    return decodeRawPath(trimmed);
  }
}

export function resolveWorkspaceFileLink(
  href: string | undefined,
  worktreePath: string | null | undefined,
  origin = typeof window !== 'undefined' ? window.location.origin : undefined
): string | null {
  if (!href) {
    return null;
  }
  const usesWindowsPathSemantics = /^[A-Za-z]:[\\/]/.test(worktreePath ?? '');
  const windowsHost = usesWindowsPathSemantics || worktreePath?.startsWith('\\\\');
  // The path belongs to the host, which can differ from the browser's platform.
  const temporaryPath = windowsHost ? null : resolveTempFileLink(href);
  if (!worktreePath) {
    return temporaryPath;
  }

  const relativeFile = resolveRelativeFileLink(href, Boolean(windowsHost));
  if (relativeFile) {
    return relativeFile;
  }

  const pathname = getPathnameFromHref(href, origin);
  if (!pathname) {
    return temporaryPath;
  }

  const filePath = normalizePathForComparison(stripLineSuffix(pathname), usesWindowsPathSemantics);
  const workspaceRoot = normalizePathForComparison(worktreePath, usesWindowsPathSemantics);
  const comparableFilePath = usesWindowsPathSemantics ? filePath.toLowerCase() : filePath;
  const comparableWorkspaceRoot = usesWindowsPathSemantics
    ? workspaceRoot.toLowerCase()
    : workspaceRoot;
  if (!(
    comparableFilePath === comparableWorkspaceRoot ||
    comparableFilePath.startsWith(`${comparableWorkspaceRoot}/`)
  )) {
    return temporaryPath;
  }

  const relativePath = filePath.slice(workspaceRoot.length).replace(/^\/+/, '');
  return relativePath.length > 0 ? relativePath : null;
}
