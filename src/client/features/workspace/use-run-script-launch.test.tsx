import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRunScriptLaunch } from './use-run-script-launch';

const statusQuery = vi.hoisted(() => vi.fn());
vi.mock('@/client/data/trpc', () => ({
  trpc: {
    portShare: { getStatus: { useQuery: statusQuery } },
    workspace: {
      getRunScriptStatus: {
        useQuery: () => ({ data: { status: 'RUNNING', port: 3000, proxyUrl: null } }),
      },
    },
  },
}));

function RunLinkContent() {
  const launch = useRunScriptLaunch('workspace-1');
  return launch ? <a href={launch.href}>Run</a> : null;
}

/** The launch hook reads the snapshot stream through the QueryClient. */
function RunLink() {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <RunLinkContent />
    </QueryClientProvider>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Run links on a remote page', () => {
  it.each([
    { data: undefined, isError: false },
    { data: undefined, isError: true },
    { data: { available: false }, isError: true },
    { data: { available: true }, isError: true },
  ])('are withheld while port sharing is unknown: %j', (query) => {
    vi.stubGlobal('window', { location: { hostname: 'factory.example' } });
    statusQuery.mockReturnValue(query);

    expect(renderToStaticMarkup(<RunLink />)).toBe('');
  });

  it.each([
    { available: true, href: '/proxy/3000/' },
    { available: false, href: 'http://localhost:3000' },
  ])('use confirmed availability: $available', ({ available, href }) => {
    vi.stubGlobal('window', { location: { hostname: 'factory.example' } });
    statusQuery.mockReturnValue({ data: { available }, isError: false });

    expect(renderToStaticMarkup(<RunLink />)).toBe(`<a href="${href}">Run</a>`);
  });
});

it.each(['localhost', '127.0.0.1', '[::1]'])(
  'keeps local Run links on %s after a port sharing query error',
  (hostname) => {
    vi.stubGlobal('window', { location: { hostname } });
    statusQuery.mockReturnValue({ data: undefined, isError: true });

    expect(renderToStaticMarkup(<RunLink />)).toBe('<a href="http://localhost:3000">Run</a>');
  }
);
