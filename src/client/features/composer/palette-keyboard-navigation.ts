import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';

/**
 * Result of handling a keyboard event in an autocomplete palette.
 * - 'handled': Event was fully handled, caller should preventDefault
 * - 'passthrough': Event should be handled by normal input logic
 * - 'close-and-passthrough': Menu should close but event should still be processed
 */
export type PaletteKeyResult = 'handled' | 'passthrough' | 'close-and-passthrough';

/**
 * Imperative keyboard handle for palettes.
 */
export interface PaletteKeyboardHandle {
  handleKeyDown: (key: string) => PaletteKeyResult;
}

interface UsePaletteKeyboardNavigationOptions {
  open: boolean;
  itemCount: number;
  resetKey: string;
  onOpenChange: (open: boolean) => void;
  onSelectByIndex: (index: number) => boolean;
  anchorRef: React.RefObject<HTMLElement | null>;
  paletteRef?: React.RefObject<PaletteKeyboardHandle | null>;
}

interface UsePaletteKeyboardNavigationReturn {
  containerRef: React.RefObject<HTMLDivElement | null>;
  itemRefs: React.RefObject<Array<HTMLDivElement | null>>;
  selectedIndex: number;
  setSelectedIndex: React.Dispatch<React.SetStateAction<number>>;
}

export function usePaletteKeyboardNavigation({
  open,
  itemCount,
  resetKey,
  onOpenChange,
  onSelectByIndex,
  anchorRef,
  paletteRef,
}: UsePaletteKeyboardNavigationOptions): UsePaletteKeyboardNavigationReturn {
  const containerRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLDivElement | null>>([]);
  // The first item is the default for every filter. Only remember a filter
  // when the user moves away from it, so typing needn't reset state per key.
  const [selection, setSelection] = useState<{ resetKey: string; index: number } | null>(null);
  if (selection && (!open || selection.resetKey !== resetKey)) {
    setSelection(null);
  }
  const selectedIndex = selection?.index ?? 0;
  const setSelectedIndex = useCallback(
    (next: React.SetStateAction<number>) => {
      setSelection((current) => {
        const index = typeof next === 'function' ? next(current?.index ?? 0) : next;
        if (index === 0) {
          return null;
        }
        return current?.index === index && current.resetKey === resetKey
          ? current
          : { resetKey, index };
      });
    },
    [resetKey]
  );

  // Keep refs array in sync with current item count.
  useEffect(() => {
    itemRefs.current = itemRefs.current.slice(0, itemCount);
  }, [itemCount]);

  // Ensure the selected item stays visible when navigating with the keyboard.
  useEffect(() => {
    if (!open) {
      return;
    }
    const selectedItem = itemRefs.current[selectedIndex];
    if (selectedItem) {
      selectedItem.scrollIntoView({ block: 'nearest' });
    }
  }, [open, selectedIndex]);

  // Click outside to close.
  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (containerRef.current?.contains(target) || anchorRef.current?.contains(target)) {
        return;
      }
      onOpenChange(false);
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open, onOpenChange, anchorRef]);

  const handleArrowDown = useCallback(() => {
    if (itemCount > 0) {
      setSelectedIndex((prev) => Math.min(prev + 1, itemCount - 1));
    }
    return 'handled' as const;
  }, [itemCount, setSelectedIndex]);

  const handleArrowUp = useCallback(() => {
    if (itemCount > 0) {
      setSelectedIndex((prev) => Math.max(prev - 1, 0));
    }
    return 'handled' as const;
  }, [itemCount, setSelectedIndex]);

  const selectCurrentItem = useCallback(() => {
    if (itemCount <= 0) {
      return false;
    }
    if (selectedIndex < 0 || selectedIndex >= itemCount) {
      return false;
    }
    return onSelectByIndex(selectedIndex);
  }, [itemCount, onSelectByIndex, selectedIndex]);

  const handleEnter = useCallback((): PaletteKeyResult => {
    if (selectCurrentItem()) {
      return 'handled';
    }
    return 'close-and-passthrough';
  }, [selectCurrentItem]);

  const handleTab = useCallback((): PaletteKeyResult => {
    if (selectCurrentItem()) {
      return 'handled';
    }
    return 'passthrough';
  }, [selectCurrentItem]);

  const handleEscape = useCallback(() => {
    onOpenChange(false);
    return 'handled' as const;
  }, [onOpenChange]);

  const keyHandlers = useMemo(
    () => ({
      ArrowDown: handleArrowDown,
      ArrowUp: handleArrowUp,
      Enter: handleEnter,
      Tab: handleTab,
      Escape: handleEscape,
    }),
    [handleArrowDown, handleArrowUp, handleEnter, handleTab, handleEscape]
  );

  const handleKeyDown = useCallback(
    (key: string): PaletteKeyResult => {
      const handler = keyHandlers[key as keyof typeof keyHandlers];
      return handler ? handler() : 'passthrough';
    },
    [keyHandlers]
  );

  useImperativeHandle(
    paletteRef,
    () => ({
      handleKeyDown,
    }),
    [handleKeyDown]
  );

  return {
    containerRef,
    itemRefs,
    selectedIndex,
    setSelectedIndex,
  };
}
