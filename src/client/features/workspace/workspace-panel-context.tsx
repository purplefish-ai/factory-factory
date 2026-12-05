import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { z } from 'zod';
import type { SubagentSelection } from '@/client/features/subagents';
import { usePersistedState } from '@/client/hooks/use-persisted-state';
import { useStableCallback } from '@/client/hooks/use-stable-callback';
import { useWorkspaceDrawer } from '@/client/hooks/use-workspace-drawer';
import { localStore, readStorageItem } from '@/client/lib/browser-storage';
import { subagentSummarySchema } from '@/shared/acp-protocol';
import { createLiveSubagentTabStore, LiveSubagentTabsContext } from './live-subagent-tabs';
import {
  activeTabAfterClose,
  CHAT_TAB,
  createTab,
  findOpenTab,
  getSubagentTabId,
  type MainViewTab,
  normalizeStoredTabs,
  type OpenableTabType,
  refreshSubagentTabs,
  removeTab,
  upsertSubagentTab,
} from './panel-tabs';
import {
  STORAGE_KEY_TOP_TAB_PREFIX,
  StoredTopTabSchema,
  type TopPanelTab,
} from './right-panel-state';
import {
  getScrollStateFromRecord,
  loadScrollStateRecord,
  removeScrollStatesForTab,
  type ScrollMode,
  type ScrollState,
  saveScrollStateRecord,
  upsertScrollState,
} from './scroll-state';

// =============================================================================
// Types
// =============================================================================

export type BottomPanelTab = 'terminal' | 'dev-logs' | 'post-run-logs' | 'setup-logs';

export type { MainViewTab } from './panel-tabs';

export interface WorkspacePanelState {
  tabs: MainViewTab[]; // Always has at least 'chat' tab
  activeTabId: string;
  rightPanelVisible: boolean;
  activeBottomTab: BottomPanelTab;
  /**
   * The top tab the user chose, or null before they choose one. The right
   * panel resolves the tab it shows (resolveTopTab), which depends on the
   * workspace's periodic task.
   */
  storedTopTab: TopPanelTab | null;
  mobilePanel: 'top' | 'bottom';
}

/** Commands that keep their identity for the provider's lifetime. */
export interface WorkspacePanelActions {
  openTab: (type: OpenableTabType, path?: string, label?: string) => void;
  openSubagentTab: (selection: SubagentSelection) => void;
  closeTab: (id: string) => void;
  selectTab: (id: string) => void;
  toggleRightPanel: () => void;
  setRightPanelVisible: (visible: boolean) => void;
  setActiveBottomTab: (tab: BottomPanelTab) => void;
  setActiveTopTab: (tab: TopPanelTab) => void;
}

/** Saved viewer scroll positions, read and written outside React state. */
export interface WorkspacePanelScroll {
  createScrollStateWriter: (tabId: string, mode: ScrollMode) => (state: ScrollState) => void;
  getScrollState: (tabId: string, mode: ScrollMode) => ScrollState | null;
  setScrollState: (tabId: string, mode: ScrollMode, state: ScrollState) => void;
  clearScrollState: (tabId: string) => void;
}

type WorkspacePanelContextValue = WorkspacePanelState &
  WorkspacePanelActions &
  WorkspacePanelScroll;

// =============================================================================
// Constants
// =============================================================================

const STORAGE_KEY_RIGHT_PANEL_PREFIX = 'workspace-panel-right-visible-';
const STORAGE_KEY_TABS_PREFIX = 'workspace-panel-tabs-';
const STORAGE_KEY_ACTIVE_TAB_PREFIX = 'workspace-panel-active-tab-';
const STORAGE_KEY_BOTTOM_TAB_PREFIX = 'workspace-panel-bottom-tab-';
const STORAGE_KEY_BOTTOM_TAB_OLD_PREFIX = 'workspace-right-panel-bottom-tab-'; // Old key for migration

const SubagentSelectionSchema = z.object({
  parentSessionId: z.string().min(1),
  parentSessionName: z.string(),
  subagent: subagentSummarySchema
    .omit({ stopControl: true })
    .transform(({ stopControl: _discardedControl, ...snapshot }) => snapshot),
});

const MainViewTabSchema = z
  .object({
    id: z.string(),
    type: z.enum(['chat', 'file', 'diff', 'screenshot', 'closed-session', 'subagent']),
    path: z.string().optional(),
    closedSessionId: z.string().optional(),
    subagentSelection: SubagentSelectionSchema.optional(),
    label: z.string(),
  })
  .superRefine((tab, context) => {
    if ((tab.type === 'file' || tab.type === 'diff') && (!tab.path || tab.path.length === 0)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'File and diff tabs require a path',
        path: ['path'],
      });
    }
    if (tab.type === 'subagent' && !tab.subagentSelection) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Subagent tabs require a selection snapshot',
        path: ['subagentSelection'],
      });
    }
  });

const MainViewTabsSchema = z.array(MainViewTabSchema);
// The subagents feature reaches the chat transcript; keep it out of the startup bundle.
const LiveSubagentTrackers = lazy(() =>
  import('./live-subagent-trackers').then((module) => ({ default: module.LiveSubagentTrackers }))
);
const SCROLL_STATE_PERSIST_DEBOUNCE_MS = 120;

// =============================================================================
// Helper Functions
// =============================================================================

const StoredTabsSchema = MainViewTabsSchema.transform(normalizeStoredTabs);
const DEFAULT_TABS = [CHAT_TAB];

/** Stores tabs without live fields such as sub-agent stop controls. */
function encodeTabs(tabs: MainViewTab[]): string {
  return JSON.stringify(MainViewTabsSchema.parse(tabs));
}

const BottomPanelTabSchema = z.enum(['terminal', 'dev-logs', 'post-run-logs', 'setup-logs']);

/** The bottom tab saved under the key used before post-run and setup logs existed. */
function readLegacyBottomTab(workspaceId: string): BottomPanelTab {
  const legacy = z
    .enum(['terminal', 'dev-logs'])
    .safeParse(readStorageItem(`${STORAGE_KEY_BOTTOM_TAB_OLD_PREFIX}${workspaceId}`));
  return legacy.success ? legacy.data : 'terminal';
}

// =============================================================================
// Context
// =============================================================================

// Three contexts so a consumer that only opens tabs or saves scroll positions
// does not re-render on every tab or panel change.
const WorkspacePanelStateContext = createContext<WorkspacePanelState | null>(null);
const WorkspacePanelActionsContext = createContext<WorkspacePanelActions | null>(null);
const WorkspacePanelScrollContext = createContext<WorkspacePanelScroll | null>(null);

// =============================================================================
// Provider
// =============================================================================

interface WorkspacePanelProviderProps {
  workspaceId: string;
  children: React.ReactNode;
  initialActiveTabId?: string;
}

/** Panel state belongs to one workspace; a different workspace remounts it. */
export function WorkspacePanelProvider(props: WorkspacePanelProviderProps) {
  return <WorkspacePanelState key={props.workspaceId} {...props} />;
}

function WorkspacePanelState({
  workspaceId,
  children,
  initialActiveTabId,
}: WorkspacePanelProviderProps) {
  const isMobile = useWorkspaceDrawer();
  const [storedTopTab, selectTopTab] = usePersistedState<TopPanelTab | null>(
    `${STORAGE_KEY_TOP_TAB_PREFIX}${workspaceId}`,
    StoredTopTabSchema,
    null,
    { format: 'text' }
  );
  const [mobilePanel, setMobilePanel] = useState<'top' | 'bottom'>('top');
  const setActiveTopTab = useCallback(
    (tab: TopPanelTab) => {
      setMobilePanel('top');
      selectTopTab(tab);
    },
    [selectTopTab]
  );
  const [initialScrollStates] = useState(() => loadScrollStateRecord(localStore, workspaceId));
  const scrollStatesRef = useRef<Record<string, ScrollState>>(initialScrollStates);
  const scrollPersistTimeoutRef = useRef<number | null>(null);
  const pendingScrollPersistRef = useRef<Record<string, ScrollState> | null>(null);
  const [scrollRevisions] = useState(() => new Map<string, number>());
  // Viewer callbacks outlive an unmount; revoke them so they cannot write.
  const revokedRef = useRef(false);
  useLayoutEffect(() => {
    revokedRef.current = false;
    return () => {
      revokedRef.current = true;
    };
  }, []);

  const [tabs, setTabs] = usePersistedState<MainViewTab[]>(
    `${STORAGE_KEY_TABS_PREFIX}${workspaceId}`,
    StoredTabsSchema,
    DEFAULT_TABS,
    { encode: encodeTabs }
  );
  const [storedActiveTabId, setStoredActiveTabId] = usePersistedState(
    `${STORAGE_KEY_ACTIVE_TAB_PREFIX}${workspaceId}`,
    z.string(),
    'chat',
    { format: 'text' }
  );
  // A link to a session opens chat for this visit; the next selection is stored.
  const [linkedTabId, setLinkedTabId] = useState(initialActiveTabId);
  const requestedTabId = linkedTabId ?? storedActiveTabId;
  const activeTabId = tabs.some((tab) => tab.id === requestedTabId) ? requestedTabId : 'chat';
  const setActiveTabId = useCallback(
    (id: string) => {
      setLinkedTabId(undefined);
      setStoredActiveTabId(id);
    },
    [setStoredActiveTabId]
  );
  const legacyBottomTab = useMemo(() => readLegacyBottomTab(workspaceId), [workspaceId]);
  const [activeBottomTab, setActiveBottomTabState] = usePersistedState(
    `${STORAGE_KEY_BOTTOM_TAB_PREFIX}${workspaceId}`,
    BottomPanelTabSchema,
    legacyBottomTab,
    { format: 'text' }
  );
  // The desktop preference is stored; the mobile drawer always starts closed.
  const [storedRightPanelVisible, setStoredRightPanelVisible] = usePersistedState(
    `${STORAGE_KEY_RIGHT_PANEL_PREFIX}${workspaceId}`,
    z.boolean(),
    true
  );
  const [mobileRightPanelVisible, setMobileRightPanelVisible] = useState(false);
  const rightPanelVisible = isMobile ? mobileRightPanelVisible : storedRightPanelVisible;

  const flushPendingScrollPersist = useCallback(() => {
    const pending = pendingScrollPersistRef.current;
    if (pending) {
      saveScrollStateRecord(localStore, workspaceId, pending);
      pendingScrollPersistRef.current = null;
    }
  }, [workspaceId]);

  // Actions read this render's values through useStableCallback, so they keep
  // one identity while tabs and panels change.
  const setRightPanelVisible = useStableCallback((visible: boolean) => {
    if (isMobile) {
      setMobileRightPanelVisible(visible);
    } else {
      setStoredRightPanelVisible(visible);
    }
  });

  const toggleRightPanel = useStableCallback(() => {
    setRightPanelVisible(!rightPanelVisible);
  });

  // Entering the mobile layout starts with its right panel closed.
  const [panelLayoutIsMobile, setPanelLayoutIsMobile] = useState(isMobile);
  if (panelLayoutIsMobile !== isMobile) {
    setPanelLayoutIsMobile(isMobile);
    if (isMobile) {
      setMobileRightPanelVisible(false);
    }
  }

  const scheduleScrollPersist = useCallback(
    (record: Record<string, ScrollState>) => {
      pendingScrollPersistRef.current = record;
      if (scrollPersistTimeoutRef.current !== null) {
        clearTimeout(scrollPersistTimeoutRef.current);
      }
      scrollPersistTimeoutRef.current = window.setTimeout(() => {
        scrollPersistTimeoutRef.current = null;
        flushPendingScrollPersist();
      }, SCROLL_STATE_PERSIST_DEBOUNCE_MS);
    },
    [flushPendingScrollPersist]
  );

  useEffect(
    () => () => {
      if (scrollPersistTimeoutRef.current !== null) {
        clearTimeout(scrollPersistTimeoutRef.current);
        scrollPersistTimeoutRef.current = null;
      }
      flushPendingScrollPersist();
    },
    [flushPendingScrollPersist]
  );

  const getScrollState = useCallback(
    (tabId: string, mode: ScrollMode) =>
      revokedRef.current ? null : getScrollStateFromRecord(scrollStatesRef.current, tabId, mode),
    []
  );

  const setScrollState = useCallback(
    (tabId: string, mode: ScrollMode, state: ScrollState) => {
      if (revokedRef.current) {
        return;
      }
      scrollStatesRef.current = upsertScrollState(scrollStatesRef.current, tabId, mode, state);
      scheduleScrollPersist(scrollStatesRef.current);
    },
    [scheduleScrollPersist]
  );

  const createScrollStateWriter = useCallback(
    (tabId: string, mode: ScrollMode) => {
      const revision = scrollRevisions.get(tabId) ?? 0;
      return (state: ScrollState) => {
        if (revision !== (scrollRevisions.get(tabId) ?? 0)) {
          return;
        }
        setScrollState(tabId, mode, state);
      };
    },
    [scrollRevisions, setScrollState]
  );

  const clearScrollState = useCallback(
    (tabId: string) => {
      if (revokedRef.current) {
        return;
      }
      scrollRevisions.set(tabId, (scrollRevisions.get(tabId) ?? 0) + 1);
      scrollStatesRef.current = removeScrollStatesForTab(scrollStatesRef.current, tabId);
      scheduleScrollPersist(scrollStatesRef.current);
    },
    [scheduleScrollPersist, scrollRevisions]
  );

  const openTab = useStableCallback((type: OpenableTabType, path?: string, label?: string) => {
    if (isMobile) {
      setMobileRightPanelVisible(false);
    }
    const existing = findOpenTab(tabs, type, path);
    if (existing) {
      setActiveTabId(existing.id);
      return;
    }
    const tab = createTab(type, path, label, Date.now());
    setTabs((prev) => [...prev, tab]);
    setActiveTabId(tab.id);
  });

  const openSubagentTab = useCallback(
    (selection: SubagentSelection) => {
      setTabs((current) => upsertSubagentTab(current, selection));
      setActiveTabId(getSubagentTabId(selection));
    },
    [setTabs, setActiveTabId]
  );

  // Sub-agent tabs read their live summary from this store. The stored
  // selection is the freshness baseline after a reload, so it follows the store.
  const [liveSubagents] = useState(createLiveSubagentTabStore);
  const subagentSelections = useMemo(
    () =>
      tabs.flatMap((tab) =>
        tab.type === 'subagent' && tab.subagentSelection ? [tab.subagentSelection] : []
      ),
    [tabs]
  );
  useEffect(() => {
    const persistLiveSubagents = () =>
      setTabs((current) =>
        refreshSubagentTabs(current, (selection) => liveSubagents.get(selection)?.selection)
      );
    // Trackers publish in layout effects, before this subscription exists.
    persistLiveSubagents();
    return liveSubagents.subscribe(persistLiveSubagents);
  }, [liveSubagents, setTabs]);

  const closeTab = useStableCallback((id: string) => {
    if (id === CHAT_TAB.id) {
      return;
    }
    clearScrollState(id);
    const nextActiveTabId = activeTabAfterClose(tabs, activeTabId, id);
    if (nextActiveTabId !== activeTabId) {
      setActiveTabId(nextActiveTabId);
    }
    setTabs((prev) => removeTab(prev, id));
  });

  const setActiveBottomTab = useCallback(
    (tab: BottomPanelTab) => {
      setActiveBottomTabState(tab);
      setMobilePanel('bottom');
    },
    [setActiveBottomTabState]
  );

  const state = useMemo<WorkspacePanelState>(
    () => ({ tabs, activeTabId, rightPanelVisible, activeBottomTab, storedTopTab, mobilePanel }),
    [tabs, activeTabId, rightPanelVisible, activeBottomTab, storedTopTab, mobilePanel]
  );
  const actions = useMemo<WorkspacePanelActions>(
    () => ({
      openTab,
      openSubagentTab,
      closeTab,
      selectTab: setActiveTabId,
      toggleRightPanel,
      setRightPanelVisible,
      setActiveBottomTab,
      setActiveTopTab,
    }),
    [
      openSubagentTab,
      setActiveTabId,
      setActiveBottomTab,
      setActiveTopTab,
      closeTab,
      openTab,
      setRightPanelVisible,
      toggleRightPanel,
    ]
  );
  const scroll = useMemo<WorkspacePanelScroll>(
    () => ({ createScrollStateWriter, getScrollState, setScrollState, clearScrollState }),
    [createScrollStateWriter, getScrollState, setScrollState, clearScrollState]
  );

  return (
    <WorkspacePanelActionsContext value={actions}>
      <WorkspacePanelScrollContext value={scroll}>
        <WorkspacePanelStateContext value={state}>
          <LiveSubagentTabsContext value={liveSubagents}>
            {children}
            {subagentSelections.length > 0 && (
              <Suspense fallback={null}>
                <LiveSubagentTrackers store={liveSubagents} selections={subagentSelections} />
              </Suspense>
            )}
          </LiveSubagentTabsContext>
        </WorkspacePanelStateContext>
      </WorkspacePanelScrollContext>
    </WorkspacePanelActionsContext>
  );
}

// =============================================================================
// Hooks
// =============================================================================

function useRequiredContext<T>(context: React.Context<T | null>, hook: string): T {
  const value = useContext(context);
  if (!value) {
    throw new Error(`${hook} must be used within a WorkspacePanelProvider`);
  }
  return value;
}

/** Tabs and panel visibility; the consumer re-renders when any of it changes. */
export function useWorkspacePanelState(): WorkspacePanelState {
  return useRequiredContext(WorkspacePanelStateContext, 'useWorkspacePanelState');
}

/** Tab and panel commands. They never change, so they never re-render a consumer. */
export function useWorkspacePanelActions(): WorkspacePanelActions {
  return useRequiredContext(WorkspacePanelActionsContext, 'useWorkspacePanelActions');
}

/** Saved viewer scroll positions. They never change, so they never re-render a consumer. */
export function useWorkspacePanelScroll(): WorkspacePanelScroll {
  return useRequiredContext(WorkspacePanelScrollContext, 'useWorkspacePanelScroll');
}

/** Panel state, commands and scroll positions together. */
export function useWorkspacePanel(): WorkspacePanelContextValue {
  return {
    ...useWorkspacePanelState(),
    ...useWorkspacePanelActions(),
    ...useWorkspacePanelScroll(),
  };
}
