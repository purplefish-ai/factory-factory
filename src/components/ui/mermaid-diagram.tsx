import { useEffect, useRef, useState } from 'react';
import { renderThemedMermaid } from '@/client/lib/mermaid-renderer';
import { getStatusToneStyle } from '@/client/lib/status-tones';
import { cn } from '@/lib/utils';

// Component to render Mermaid diagrams
export default function MermaidDiagram({ chart }: { chart: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const element = ref.current;
    if (!(element && chart)) {
      return;
    }
    let cancelled = false;
    let revision = 0;
    const renderDiagram = async () => {
      const current = ++revision;
      const isStale = () => cancelled || current !== revision;
      try {
        const svg = await renderThemedMermaid(chart, element, isStale);
        if (!isStale() && ref.current && svg) {
          ref.current.innerHTML = svg;
          setError(null);
        }
      } catch (err) {
        if (isStale()) {
          return;
        }
        // Capture the actual error message for debugging
        const errorMessage = err instanceof Error ? err.message : String(err);
        setError(errorMessage);
      }
    };
    const observer = new MutationObserver(() => {
      void renderDiagram();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-color-scheme'],
    });
    void renderDiagram();
    return () => {
      observer.disconnect();
      cancelled = true;
    };
  }, [chart]);

  return (
    <>
      <div ref={ref} className="my-4" hidden={Boolean(error)} />
      {error && <DiagramError message={error} />}
    </>
  );
}

const danger = getStatusToneStyle('danger');

// The danger StatusCallout's surface, drawn from the tone map because the design
// system cannot import app components (.dependency-cruiser.cjs).
function DiagramError({ message }: { message: string }) {
  const Icon = danger.icon;
  return (
    <div
      data-status-tone="danger"
      className={cn(
        'my-4 flex items-start gap-2 rounded-md border px-3 py-2 text-sm',
        danger.surface
      )}
    >
      <Icon aria-hidden="true" className={cn('mt-0.5 size-4 shrink-0', danger.text)} />
      <div className="min-w-0 flex-1 break-words">
        <div className="font-medium">Error rendering diagram</div>
        <pre className="mt-1 overflow-x-auto whitespace-pre-wrap text-xs">{message}</pre>
      </div>
    </div>
  );
}
