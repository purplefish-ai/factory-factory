export function formatPortLabel(
  port: number | null | undefined,
  missingLabel = '(restart to detect)'
): string {
  return port != null ? String(port) : missingLabel;
}

/** The port the page was served from, or the protocol's default port. */
export function getFrontendPortLabel(location: Pick<Location, 'port' | 'protocol'>): string {
  if (location.port) {
    const parsedPort = Number.parseInt(location.port, 10);
    if (!Number.isNaN(parsedPort)) {
      return String(parsedPort);
    }
  }

  if (location.protocol === 'http:') {
    return '80';
  }

  if (location.protocol === 'https:') {
    return '443';
  }

  return '(not available)';
}
