// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { toDateInputValue } from './server-log-filters';
import { ServerLogsPage } from './server-logs-page';

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@/client/data/trpc', () => ({
  trpc: { admin: { getLogs: { useQuery: (input: unknown) => mocks.query(input) } } },
}));
vi.mock('@/client/components/app-header-context', () => ({
  useAppHeader: vi.fn(),
  HeaderLeftStartSlot: () => null,
}));
vi.mock('@/client/features/navigation/use-project-header-navigation', () => ({
  useProjectHeaderNavigation: () => ({
    selectedProjectSlug: '',
    projects: [],
    handleProjectChange: vi.fn(),
    handleCurrentProjectSelect: vi.fn(),
  }),
}));
vi.mock('@/client/features/settings/use-download-server-log', () => ({
  useDownloadServerLog: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('@/components/ui/select', () => ({
  Select: ({
    children,
    value,
    onValueChange,
  }: {
    children: ReactNode;
    value: string;
    onValueChange: (value: string) => void;
  }) => (
    <select value={value} onChange={(event) => onValueChange(event.target.value)}>
      {children}
    </select>
  ),
  SelectContent: ({ children }: { children: ReactNode }) => children,
  SelectItem: ({ children, value }: { children: ReactNode; value: string }) => (
    <option value={value}>{children}</option>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
}));
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-27T12:34:15.001Z'));
  mocks.query.mockReturnValue({
    data: { entries: [], total: 0, totalIsExact: true, hasMore: false },
    isLoading: false,
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  void act(() => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.clearAllMocks();
});
it.each(['5', '15', '60', '360', '1440'])(
  'keeps relative %s-minute query keys stable between renders within a minute',
  (range) => {
    void act(() =>
      root.render(
        <MemoryRouter initialEntries={['/admin/logs']}>
          <ServerLogsPage />
        </MemoryRouter>
      )
    );
    const select = container.querySelectorAll('select')[1];
    void act(() => {
      if (select) {
        select.value = range;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    const initial = mocks.query.mock.lastCall?.[0];
    expect(initial.since).toBeDefined();
    vi.setSystemTime(new Date('2026-10-27T12:34:16.123Z'));
    void act(() =>
      root.render(
        <MemoryRouter initialEntries={['/admin/logs']}>
          <ServerLogsPage />
        </MemoryRouter>
      )
    );
    expect(mocks.query.mock.lastCall?.[0]).toEqual(initial);

    vi.setSystemTime(new Date('2026-10-27T12:35:00.001Z'));
    void act(() => vi.advanceTimersByTime(10_000));
    expect(mocks.query.mock.lastCall?.[0].since).not.toBe(initial.since);
  }
);

it.each(['all', 'custom'])('stops the relative clock when switching to %s', (range) => {
  void act(() =>
    root.render(
      <MemoryRouter initialEntries={['/admin/logs']}>
        <ServerLogsPage />
      </MemoryRouter>
    )
  );
  const select = container.querySelectorAll('select')[1];
  void act(() => {
    if (select) {
      select.value = '5';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  expect(vi.getTimerCount()).toBe(2);
  void act(() => {
    if (select) {
      select.value = range;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  expect(vi.getTimerCount()).toBe(1);
});
it('clears the relative clock on unmount', () => {
  void act(() =>
    root.render(
      <MemoryRouter initialEntries={['/admin/logs']}>
        <ServerLogsPage />
      </MemoryRouter>
    )
  );
  const select = container.querySelectorAll('select')[1];
  void act(() => {
    if (select) {
      select.value = '5';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  expect(vi.getTimerCount()).toBe(2);
  void act(() => root.unmount());
  expect(vi.getTimerCount()).toBe(0);
});

it.each([false, true])('keeps settings navigation available while loading=%s', (isLoading) => {
  if (isLoading) {
    mocks.query.mockReturnValue({ data: undefined, isLoading: true });
  }
  void act(() =>
    root.render(
      <MemoryRouter initialEntries={['/admin/logs']}>
        <ServerLogsPage />
      </MemoryRouter>
    )
  );
  const navigation = container.querySelector('nav[aria-label="Settings sections"]');
  expect(navigation).not.toBeNull();
  expect(navigation?.querySelector('a[aria-current="page"]')?.textContent).toBe('Server logs');
  expect(navigation?.querySelector('a[href="/admin/appearance"]')).not.toBeNull();
});

it.each([false, true])('shows loading for unresolved logs when isLoading=%s', (isLoading) => {
  mocks.query.mockReturnValue({ data: undefined, isLoading, error: null });
  void act(() =>
    root.render(
      <MemoryRouter initialEntries={['/admin/logs']}>
        <ServerLogsPage />
      </MemoryRouter>
    )
  );
  expect(container.textContent).toContain('Loading logs…');
  expect(container.textContent).not.toContain('0 entries');
  expect(container.querySelector('table')).toBeNull();
});

it('starts every settled search from the first page, including a return to an earlier one', () => {
  mocks.query.mockReturnValue({
    data: { entries: [], total: 1000, totalIsExact: true, hasMore: true },
    isLoading: false,
  });
  void act(() =>
    root.render(
      <MemoryRouter initialEntries={['/admin/logs']}>
        <ServerLogsPage />
      </MemoryRouter>
    )
  );
  const search = (value: string) => {
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Search logs"]');
    void act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    void act(() => {
      vi.advanceTimersByTime(300);
    });
  };
  const next = () => {
    const button = [...container.querySelectorAll('button')].find(
      (candidate) => candidate.textContent === 'Next'
    );
    void act(() => button?.click());
  };
  const lastQuery = () => mocks.query.mock.lastCall?.[0];

  search('foo');
  next();
  expect(lastQuery()).toMatchObject({ search: 'foo', offset: 200 });
  search('bar');
  expect(lastQuery()).toMatchObject({ search: 'bar', offset: 0 });
  search('foo');
  expect(lastQuery()).toMatchObject({ search: 'foo', offset: 0 });
});

it('expands an entry from a button that reports its state', () => {
  mocks.query.mockReturnValue({
    data: {
      entries: [
        {
          timestamp: '2026-10-27T12:34:00.000Z',
          level: 'info',
          component: 'server',
          message: 'Started',
          context: { port: 3001 },
        },
      ],
      total: 1,
      totalIsExact: true,
      hasMore: false,
    },
    isLoading: false,
  });
  void act(() =>
    root.render(
      <MemoryRouter initialEntries={['/admin/logs']}>
        <ServerLogsPage />
      </MemoryRouter>
    )
  );
  const toggle = container.querySelector<HTMLButtonElement>('tbody button[aria-expanded]');
  expect(toggle?.getAttribute('aria-expanded')).toBe('false');
  void act(() => toggle?.click());
  expect(toggle?.getAttribute('aria-expanded')).toBe('true');
  expect(container.querySelector('pre')?.textContent).toContain('"port": 3001');
});

it('ignores a level or time range the selects do not offer', () => {
  void act(() =>
    root.render(
      <MemoryRouter initialEntries={['/admin/logs']}>
        <ServerLogsPage />
      </MemoryRouter>
    )
  );
  const [level, range] = container.querySelectorAll('select');
  const choose = (select: HTMLSelectElement | undefined, value: string) =>
    void act(() => {
      if (select) {
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
  choose(level, 'warn');
  choose(range, '60');
  const chosen = mocks.query.mock.lastCall?.[0];
  expect(chosen).toMatchObject({ level: 'warn', since: expect.any(String) });

  // No option has these values, so each select reports an empty one.
  choose(level, 'fatal');
  choose(range, '7');
  expect(mocks.query.mock.lastCall?.[0]).toEqual(chosen);
});

it('filters a custom range by whole local days from the date inputs, up to today', () => {
  void act(() =>
    root.render(
      <MemoryRouter initialEntries={['/admin/logs']}>
        <ServerLogsPage />
      </MemoryRouter>
    )
  );
  const range = container.querySelectorAll('select')[1];
  void act(() => {
    if (range) {
      range.value = 'custom';
      range.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  const field = (name: string) => {
    const label = [...container.querySelectorAll('label')].find((l) => l.textContent === name);
    const input = label?.htmlFor ? document.getElementById(label.htmlFor) : null;
    if (!(input instanceof HTMLInputElement)) {
      throw new Error(`No date input is labelled ${name}`);
    }
    return input;
  };
  const from = field('From');
  const to = field('To');
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  expect(from.type).toBe('date');
  expect(to.type).toBe('date');
  expect(from.max).toBe(toDateInputValue(today));
  expect(to.max).toBe(toDateInputValue(today));
  expect(from.min).toBe('1970-01-01');
  expect(from.value).toBe('');

  const type = (input: HTMLInputElement, value: string) =>
    void act(() => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setValue?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  type(from, '2026-10-01');
  type(to, toDateInputValue(today));
  const applied = mocks.query.mock.lastCall?.[0];
  expect(applied).toMatchObject({
    since: new Date(2026, 9, 1).toISOString(),
    until: new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate(),
      23,
      59,
      59,
      999
    ).toISOString(),
  });
  expect(from.value).toBe('2026-10-01');

  // A day after today, or a year still being typed, stays in the input marked
  // invalid and is not applied.
  for (const outside of [toDateInputValue(tomorrow), '0202-10-01', '1969-12-31']) {
    type(to, outside);
    expect(mocks.query.mock.lastCall?.[0]).toEqual(applied);
    expect(to.value).toBe(outside);
    expect(to.getAttribute('aria-invalid')).toBe('true');
  }
  type(to, toDateInputValue(today));
  expect(to.getAttribute('aria-invalid')).toBe('false');
  expect(mocks.query.mock.lastCall?.[0]).toEqual(applied);

  // An unfinished entry (a segment blanked while editing) reports an empty
  // value with badInput, and keeps the applied day without marking it invalid.
  Object.defineProperty(from, 'validity', { configurable: true, value: { badInput: true } });
  type(from, '');
  expect(mocks.query.mock.lastCall?.[0]).toEqual(applied);
  expect(from.getAttribute('aria-invalid')).toBe('false');
  // Leaving it unfinished shows the applied day again.
  void act(() => from.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
  expect(from.value).toBe('2026-10-01');
  Reflect.deleteProperty(from, 'validity');

  // Blanking the last segments fires no input event; leaving the empty input
  // clears its bound.
  from.value = '';
  void act(() => from.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
  expect(mocks.query.mock.lastCall?.[0]).toMatchObject({ since: undefined, until: applied.until });
  type(from, '2026-10-01');
  expect(mocks.query.mock.lastCall?.[0]).toEqual(applied);

  // Clearing an input removes that bound alone.
  type(from, '');
  expect(mocks.query.mock.lastCall?.[0]).toMatchObject({ since: undefined, until: applied.until });
  expect(from.value).toBe('');
});
