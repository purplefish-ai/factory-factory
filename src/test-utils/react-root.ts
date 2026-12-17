import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';

export type TestRoot = ReturnType<typeof createTestRoot>;

/**
 * Mount a fresh root in beforeEach. The suite controls act around renders.
 * Cleanup also restores all globals stubbed by the suite.
 */
export function createTestRoot() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);

  function dispose(afterUnmount?: () => void) {
    try {
      afterUnmount?.();
    } finally {
      container.remove();
      vi.unstubAllGlobals();
    }
  }

  return {
    container,
    render: root.render.bind(root),
    async cleanup(afterUnmount?: () => void) {
      try {
        await act(() => root.unmount());
      } finally {
        dispose(afterUnmount);
      }
    },
    cleanupSync(afterUnmount?: () => void) {
      try {
        act(() => root.unmount());
      } finally {
        dispose(afterUnmount);
      }
    },
  };
}
