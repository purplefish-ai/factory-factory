// @vitest-environment jsdom
import { RobotIcon } from '@phosphor-icons/react/dist/csr/Robot';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { PanelHeader } from './panel-header';

function render(element: React.ReactElement) {
  return new DOMParser().parseFromString(renderToStaticMarkup(element), 'text/html').body;
}

function root(body: HTMLElement) {
  const element = body.querySelector<HTMLElement>('[data-slot="panel-header"]');
  if (!element) {
    throw new Error('PanelHeader did not render');
  }
  return element;
}

it('renders the title as a heading in a div, not a banner landmark', () => {
  const body = render(<PanelHeader title="Child workspaces" />);
  expect(root(body).tagName).toBe('DIV');
  expect(body.querySelector('h2')?.textContent).toBe('Child workspaces');
  expect(body.querySelector('header')).toBeNull();
});

it('uses the requested heading level', () => {
  const body = render(<PanelHeader title="Runs" headingLevel={3} />);
  expect(body.querySelector('h3')?.textContent).toBe('Runs');
  expect(body.querySelector('h2')).toBeNull();
});

it('renders no heading or title row without a title, icon, meta or actions', () => {
  const body = render(
    <PanelHeader>
      <p>Delivery could not be confirmed.</p>
    </PanelHeader>
  );
  expect(body.querySelector('h1, h2, h3, h4')).toBeNull();
  expect(root(body).children).toHaveLength(1);
  expect(root(body).textContent).toBe('Delivery could not be confirmed.');
});

it('treats empty and false slots as absent, so no nameless heading renders', () => {
  const body = render(<PanelHeader title="" meta={false} description="" actions={false} />);
  expect(body.querySelector('h1, h2, h3, h4')).toBeNull();
  expect(root(body).children).toHaveLength(0);
});

it('hides the leading icon from assistive technology and renders every slot', () => {
  const body = render(
    <PanelHeader
      icon={<RobotIcon />}
      title="Review changes"
      meta={<span>Active</span>}
      description="Daily at 09:00"
      actions={<button type="button">Manage</button>}
    >
      <p>Review carefully</p>
    </PanelHeader>
  );
  expect(body.querySelector('svg')?.parentElement?.getAttribute('aria-hidden')).toBe('true');
  expect(root(body).textContent).toBe('Review changesActiveManageDaily at 09:00Review carefully');
});

it('keeps one spacing rhythm per variant', () => {
  const toolbar = root(render(<PanelHeader variant="toolbar" description="Ready" />));
  const summary = root(render(<PanelHeader title="Agents" />));
  const file = root(render(<PanelHeader variant="file" title="src/index.ts" />));
  expect(toolbar.className).toContain('px-3 py-1');
  expect(toolbar.className).not.toContain('bg-muted/30');
  expect(summary.className).toContain('bg-muted/30 px-3 py-2');
  expect(file.className).toContain('bg-muted/30 px-4 py-2');
  expect(file.querySelector('h2')?.className).toContain('truncate');
  expect(file.querySelector('h2')?.className).toContain('font-mono');
});

it('lets a className extend the root', () => {
  const header = root(render(<PanelHeader className="text-xs" title="Inbox" />));
  expect(header.className).toContain('text-xs');
  expect(header.className).toContain('border-b');
});
