import type { Page } from '@playwright/test';

export async function recordFirstMessageFrame(page: Page, currentDocument = false) {
  const record = () => {
    const viewportSelector = '[data-testid="transcript-viewport"]';
    const messageSelector = '[data-transcript-key]:not([data-transcript-key^="transcript:"])';
    const mountObserver = new MutationObserver(() => {
      const viewport = document.querySelector<HTMLElement>(viewportSelector);
      const first = viewport?.querySelector<HTMLElement>(messageSelector);
      if (viewport && first) {
        viewport.dataset.firstMountedMessage = first.dataset.transcriptKey;
        mountObserver.disconnect();
      }
    });
    mountObserver.observe(document, { childList: true, subtree: true });
    const deadline = performance.now() + 30_000;
    const sample = () => {
      const viewport = document.querySelector<HTMLElement>(viewportSelector);
      if (viewport) {
        const bounds = viewport.getBoundingClientRect();
        const first = Array.from(viewport.querySelectorAll<HTMLElement>(messageSelector)).find(
          (row) => {
            const rect = row.getBoundingClientRect();
            return (
              getComputedStyle(row).visibility === 'visible' &&
              rect.height > 0 &&
              rect.bottom > bounds.top &&
              rect.top < bounds.bottom
            );
          }
        );
        if (first) {
          viewport.dataset.firstMessageFrame = first.dataset.transcriptKey;
          viewport.dataset.firstMessageGap = String(
            Math.round(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop)
          );
          return;
        }
      }
      if (performance.now() < deadline) {
        requestAnimationFrame(sample);
      }
    };
    requestAnimationFrame(sample);
  };
  if (currentDocument) {
    await page.evaluate(record);
  } else {
    await page.addInitScript(record);
  }
}
