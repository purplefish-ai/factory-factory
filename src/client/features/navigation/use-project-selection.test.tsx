// @vitest-environment jsdom
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useProjectSelection } from './use-project-selection';

it('skips selection resets within one project and scopes a manual override to its path', () => {
  const root = createRoot(document.createElement('div'));
  const projects = [{ slug: 'alpha' }, { slug: 'beta' }];
  const render = vi.fn();
  let select: (slug: string) => void;
  function Probe({ path }: { path: string }) {
    const selection = useProjectSelection(path, projects);
    select = selection.selectProjectSlug;
    render(selection.selectedProjectSlug);
    return null;
  }
  const visit = (id: string) =>
    flushSync(() => root.render(<Probe path={`/projects/alpha/workspaces/${id}`} />));
  try {
    visit('one');
    visit('two');
    visit('three');
    expect(render.mock.calls).toEqual([['alpha'], ['alpha'], ['alpha']]);
    flushSync(() => select('alpha'));
    expect(render).toHaveBeenCalledTimes(3);
    flushSync(() => select('beta'));
    visit('three');
    expect(render).toHaveBeenLastCalledWith('beta');
    visit('two');
    expect(render).toHaveBeenLastCalledWith('alpha');
    visit('three');
    expect(render).toHaveBeenLastCalledWith('alpha');
  } finally {
    flushSync(() => root.unmount());
    localStorage.clear();
  }
});

it('falls back to the first code project, not the pinned Chief of Staff', () => {
  localStorage.clear();
  const root = createRoot(document.createElement('div'));
  const projects = [
    { slug: 'chief-of-staff', kind: 'CHIEF_OF_STAFF' },
    { slug: 'alpha', kind: 'CODE' },
  ];
  const render = vi.fn();
  function Probe() {
    render(useProjectSelection('/settings', projects).selectedProjectSlug);
    return null;
  }
  try {
    flushSync(() => root.render(<Probe />));
    expect(render).toHaveBeenLastCalledWith('alpha');
    expect(localStorage.getItem('factoryfactory_selected_project_slug')).toBe('alpha');
  } finally {
    flushSync(() => root.unmount());
    localStorage.clear();
  }
});
