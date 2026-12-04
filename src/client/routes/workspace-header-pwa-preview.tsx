import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import overlayCss from '@/client/components/pwa-overlays.css?raw';
import headerCss from '@/client/layouts/app-shell/app-header.css?raw';

// Storybook has no native window. Substitute only browser-owned geometry and
// the media query, so the preview exercises the production CSS and controls.
const overlayMediaQuery = /\(\s*display-mode\s*:\s*window-controls-overlay\s*\)/;
if (!overlayMediaQuery.test(headerCss)) {
  throw new Error('PWA header preview could not find the Window Controls Overlay media query.');
}
const previewCss = `${headerCss}\n${overlayCss}`
  .replace(new RegExp(overlayMediaQuery.source, 'g'), 'all')
  .replace(/env\((titlebar-area-[\w-]+)(?:,[^)]*)?\)/g, (_match, name: string) => {
    const values: Record<string, string> = {
      'titlebar-area-x': 'var(--preview-titlebar-left)',
      'titlebar-area-y': '0px',
      'titlebar-area-width': 'var(--preview-titlebar-width)',
      'titlebar-area-height': '32px',
    };
    return values[name] ?? _match;
  });

export function WorkspaceHeaderPwaPreview({
  side,
  fontScale = 100,
  children,
}: {
  side: 'left' | 'right';
  fontScale?: number;
  children: ReactNode;
}) {
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const previous = Object.getOwnPropertyDescriptor(navigator, 'windowControlsOverlay');
    const overlay = Object.assign(new EventTarget(), {
      visible: true,
      getTitlebarAreaRect: () => new DOMRect(0, 0, window.innerWidth, 32),
    });
    Object.defineProperty(navigator, 'windowControlsOverlay', {
      configurable: true,
      value: overlay,
    });
    setReady(true);
    return () => {
      if (previous) {
        Object.defineProperty(navigator, 'windowControlsOverlay', previous);
      } else {
        Reflect.deleteProperty(navigator, 'windowControlsOverlay');
      }
    };
  }, []);

  useEffect(() => {
    const previous = document.documentElement.style.fontSize;
    document.documentElement.style.fontSize = `${fontScale}%`;
    return () => {
      document.documentElement.style.fontSize = previous;
    };
  }, [fontScale]);

  const left = side === 'left' ? 86 : 0;
  const right = side === 'left' ? 40 : 140;
  return (
    <div
      className="relative"
      style={
        {
          '--preview-titlebar-left': `${left}px`,
          '--preview-titlebar-width': `calc(100% - ${left + right}px)`,
        } as CSSProperties
      }
    >
      <style>{previewCss}</style>
      {ready && children}
      {/* Operating system controls ignore the root font scale, so they are sized in px. */}
      <div
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute top-0 flex h-[32px] items-center gap-[8px] px-[12px] text-muted-foreground',
          side === 'left' ? 'left-0' : 'right-0'
        )}
      >
        {side === 'left' ? (
          <>
            <span className="size-[12px] rounded-full bg-red-400" />
            <span className="size-[12px] rounded-full bg-yellow-400" />
            <span className="size-[12px] rounded-full bg-green-500" />
          </>
        ) : (
          <svg width="112" height="16" viewBox="0 0 112 16" fill="none" stroke="currentColor">
            <path d="M8 11h12 M46 3h10v10H46z M86 3l10 10m0-10L86 13" />
          </svg>
        )}
      </div>
    </div>
  );
}
