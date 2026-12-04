// @vitest-environment jsdom

import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FieldError } from './field-error';

function render(element: ReactElement): HTMLElement {
  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(element);
  return container;
}

describe('FieldError', () => {
  it('announces the message in the destructive color at the regular or dense size', () => {
    const error = render(<FieldError id="name-error">Name is required.</FieldError>).querySelector(
      'p'
    );
    expect(error?.getAttribute('role')).toBe('alert');
    expect(error?.id).toBe('name-error');
    expect(error?.textContent).toBe('Name is required.');
    expect(error?.classList).toContain('text-destructive');
    expect(error?.classList).toContain('text-sm');
    const dense = render(<FieldError size="sm">Too long.</FieldError>).querySelector('p');
    expect(dense?.classList).toContain('text-xs');
    expect(dense?.classList).not.toContain('text-sm');
  });

  it.each([null, undefined, false, true, ''])(
    'renders nothing for an empty message: %j',
    (message) => {
      expect(render(<FieldError>{message}</FieldError>).innerHTML).toBe('');
    }
  );
});
