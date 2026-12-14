import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { getPendingRequestPresentation } from '@/client/lib/pending-request-presentation';
import { TooltipProvider } from '@/components/ui/tooltip';
import { PendingRequestIcon, PendingRequestIndicator } from './pending-request-icon';

function iconMarkup(type: string): string {
  const { icon: Icon } = getPendingRequestPresentation(type);
  return renderToStaticMarkup(<Icon />);
}

describe('PendingRequestIcon', () => {
  it.each(['permission_request', 'plan_approval', 'user_question'])(
    'draws the %s glyph in the attention tone',
    (type) => {
      const markup = renderToStaticMarkup(<PendingRequestIcon type={type} className="size-5" />);
      expect(markup).toContain('data-status-tone="attention"');
      expect(markup).toContain('text-attention');
      expect(markup).toContain('size-5');
      expect(markup).not.toContain('size-3.5');
      // Same path data as the presentation's icon, so every surface matches.
      const path = /<path d="([^"]+)"/.exec(iconMarkup(type))?.[1];
      expect(path).toBeDefined();
      expect(markup).toContain(path);
    }
  );
});

describe('PendingRequestIndicator', () => {
  it('renders nothing when no workspace is pending', () => {
    expect(
      renderToStaticMarkup(
        <TooltipProvider>
          <PendingRequestIndicator pending={null} />
        </TooltipProvider>
      )
    ).toBe('');
  });

  it('names what the group is waiting on', () => {
    const markup = renderToStaticMarkup(
      <TooltipProvider>
        <PendingRequestIndicator pending="user_question" />
      </TooltipProvider>
    );
    expect(markup).toContain('role="img"');
    expect(markup).toContain('aria-label="Waiting for your answer to a question"');
    expect(markup).toContain('data-status-tone="attention"');
  });
});
