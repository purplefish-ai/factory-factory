// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { PageSectionTitle, PageShell } from './page-shell';

function render(element: React.ReactElement) {
  return new DOMParser().parseFromString(renderToStaticMarkup(element), 'text/html').body;
}

function heading(body: HTMLElement) {
  const headings = body.querySelectorAll('h1');
  expect(headings).toHaveLength(1);
  return headings[0] as HTMLHeadingElement;
}

it('renders the title as the one h1, with the description, actions and content', () => {
  const body = render(
    <PageShell title="Add project" description="Add a repository" actions={<button>Save</button>}>
      <p>Form</p>
    </PageShell>
  );
  expect(heading(body).textContent).toBe('Add project');
  expect(heading(body).className).not.toContain('sr-only');
  expect(body.textContent).toBe('Add projectAdd a repositorySaveForm');
});

it('keeps a hidden title for assistive technology and the description and actions visible', () => {
  const body = render(
    <PageShell title="Projects" hideTitle description="Manage" actions={<button>New</button>} />
  );
  expect(heading(body).className).toBe('sr-only');
  expect(body.querySelector('p')?.className).not.toContain('sr-only');
  expect(body.querySelector('button')?.textContent).toBe('New');
});

it.each([
  ['content', 'NAV'],
  ['tool', 'DIV'],
] as const)(
  'renders no title row in a %s page when a hidden title is all it has',
  (variant, nextTag) => {
    // A conditional slot that renders nothing (`false`, `''`) counts as absent.
    const body = render(
      <PageShell variant={variant} title="Settings" hideTitle description="" actions={false}>
        <nav>Tabs</nav>
      </PageShell>
    );
    // The h1 sits directly before the content, with no bar or row around it.
    expect(heading(body).nextElementSibling?.tagName).toBe(nextTag);
    expect(body.querySelector('.border-b')).toBeNull();
    expect(body.querySelector('p')).toBeNull();
  }
);

it('puts a tool page title in a bar above content that fills the height', () => {
  const body = render(
    <PageShell
      variant="tool"
      title="Automations"
      description="Run agents"
      className="@container/agents"
    >
      <div>Rail</div>
    </PageShell>
  );
  const root = body.querySelector<HTMLElement>('[data-slot="page-shell"]');
  expect(root?.className).toContain('h-full');
  expect(root?.className).toContain('@container/agents');
  expect(heading(body).closest('.border-b')).not.toBeNull();
  expect(root?.lastElementChild?.className).toContain('flex-1');
  expect(root?.lastElementChild?.textContent).toBe('Rail');
});

it('pads a content page and lets it scroll', () => {
  const body = render(
    <PageShell title="Projects" className="max-w-2xl">
      <p>Table</p>
    </PageShell>
  );
  const root = body.querySelector<HTMLElement>('[data-slot="page-shell"]');
  expect(root?.className).toContain('overflow-y-auto');
  expect(root?.firstElementChild?.className).toContain('p-3 md:p-6');
  expect(root?.firstElementChild?.className).toContain('max-w-2xl');
});

it('renders a section title as an h2 that keeps its id and extra classes', () => {
  const body = render(
    <PageSectionTitle id="create" className="break-words">
      Create automation
    </PageSectionTitle>
  );
  const h2 = body.querySelector('h2');
  expect(h2?.id).toBe('create');
  expect(h2?.className).toContain('text-xl');
  expect(h2?.className).toContain('break-words');
});
