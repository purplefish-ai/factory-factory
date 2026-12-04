import {
  createContext,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

/** What the header shows: the page title and the portal targets routes render into. */
interface AppHeaderState {
  /** Plain text, so a route cannot hand the header a new element every render. */
  title: string;
  /** Portal target element for right-side header content */
  rightSlot: HTMLElement | null;
  /** Portal target element after search for the right sidebar toggle */
  rightEndSlot: HTMLElement | null;
  /** Portal target element for left-start header content (right of sidebar toggle) */
  leftStartSlot: HTMLElement | null;
  /** Portal target element for left-side extra content (e.g. info chips) */
  leftExtraSlot: HTMLElement | null;
}

/** The header's setters. They never change, so they never re-render a consumer. */
interface AppHeaderSetters {
  setTitle: Dispatch<SetStateAction<string>>;
  setRightSlot: (el: HTMLElement | null) => void;
  setRightEndSlot: (el: HTMLElement | null) => void;
  setLeftStartSlot: (el: HTMLElement | null) => void;
  setLeftExtraSlot: (el: HTMLElement | null) => void;
}

const AppHeaderStateContext = createContext<AppHeaderState | null>(null);
const AppHeaderSettersContext = createContext<AppHeaderSetters | null>(null);

export function AppHeaderProvider({ children }: { children: ReactNode }) {
  const [title, setTitle] = useState('');
  const [rightSlot, setRightSlot] = useState<HTMLElement | null>(null);
  const [rightEndSlot, setRightEndSlot] = useState<HTMLElement | null>(null);
  const [leftStartSlot, setLeftStartSlot] = useState<HTMLElement | null>(null);
  const [leftExtraSlot, setLeftExtraSlot] = useState<HTMLElement | null>(null);

  const state = useMemo(
    () => ({ title, rightSlot, rightEndSlot, leftStartSlot, leftExtraSlot }),
    [title, rightSlot, rightEndSlot, leftStartSlot, leftExtraSlot]
  );
  // State setters keep their identity, so this value never changes.
  const setters = useMemo(
    () => ({ setTitle, setRightSlot, setRightEndSlot, setLeftStartSlot, setLeftExtraSlot }),
    []
  );

  return (
    <AppHeaderSettersContext value={setters}>
      <AppHeaderStateContext value={state}>{children}</AppHeaderStateContext>
    </AppHeaderSettersContext>
  );
}

/** The title and slot elements; the consumer re-renders when either changes. */
export function useAppHeaderState(): AppHeaderState {
  const ctx = useContext(AppHeaderStateContext);
  if (!ctx) {
    throw new Error('useAppHeaderState must be used within an AppHeaderProvider');
  }
  return ctx;
}

export function useAppHeaderSetters(): AppHeaderSetters {
  const ctx = useContext(AppHeaderSettersContext);
  if (!ctx) {
    throw new Error('useAppHeaderSetters must be used within an AppHeaderProvider');
  }
  return ctx;
}

/**
 * Portal component that renders children into the header's right-side slot.
 * Must be rendered within a component tree that has AppHeaderProvider above it.
 * Because this uses createPortal, children maintain their original React context
 * (e.g. KanbanProvider), solving the context-outside-provider problem.
 */
export function HeaderRightSlot({ children }: { children: ReactNode }) {
  const { rightSlot } = useAppHeaderState();
  if (!rightSlot) {
    return null;
  }
  return createPortal(children, rightSlot);
}

/** Portal component for the right sidebar control, after search. */
export function HeaderRightEndSlot({ children }: { children: ReactNode }) {
  const { rightEndSlot } = useAppHeaderState();
  if (!rightEndSlot) {
    return null;
  }
  return createPortal(children, rightEndSlot);
}

/**
 * Portal component that renders children into the header's left-start slot.
 */
export function HeaderLeftStartSlot({ children }: { children: ReactNode }) {
  const { leftStartSlot } = useAppHeaderState();
  if (!leftStartSlot) {
    return null;
  }
  return createPortal(children, leftStartSlot);
}

/**
 * Portal component that renders children into the header's left-extra slot.
 */
export function HeaderLeftExtraSlot({ children }: { children: ReactNode }) {
  const { leftExtraSlot } = useAppHeaderState();
  if (!leftExtraSlot) {
    return null;
  }
  return createPortal(children, leftExtraSlot);
}

/**
 * Sets the header title while the calling route is mounted. It reads only the
 * setters, so header changes do not re-render the route. Use
 * HeaderRightSlot/HeaderLeftExtraSlot components for slot content.
 */
export function useAppHeader({ title }: { title: string }) {
  const { setTitle } = useAppHeaderSetters();
  // A layout effect, cleanup included: the outgoing route clears its title
  // before the incoming route sets its own in the same commit.
  useLayoutEffect(() => {
    setTitle(title);
    return () => setTitle('');
  }, [setTitle, title]);
}
