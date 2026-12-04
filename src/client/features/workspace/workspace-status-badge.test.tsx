import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WorkspaceStatusBadge } from './workspace-status-badge';

describe('WorkspaceStatusBadge', () => {
  it.each([
    ['NEW', 'neutral', 'Pending'],
    ['PROVISIONING', 'working', 'Setting up'],
    ['FAILED', 'danger', 'Setup failed'],
    ['ARCHIVING', 'neutral', 'Archiving'],
  ] as const)('renders %s as a %s status chip', (status, tone, label) => {
    const markup = renderToStaticMarkup(<WorkspaceStatusBadge status={status} />);
    expect(markup).toContain(`data-status-tone="${tone}"`);
    expect(markup).toContain(label);
  });

  it('stops the spinner when reduced motion is requested', () => {
    const markup = renderToStaticMarkup(<WorkspaceStatusBadge status="ARCHIVING" />);
    expect(markup).toContain('animate-spin motion-reduce:animate-none');
  });

  it.each(['READY', 'ARCHIVED'] as const)('renders nothing for %s', (status) => {
    expect(renderToStaticMarkup(<WorkspaceStatusBadge status={status} />)).toBe('');
  });
});
