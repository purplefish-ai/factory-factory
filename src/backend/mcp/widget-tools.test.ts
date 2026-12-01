import { describe, expect, it, vi } from 'vitest';
import { callWidgetTool, listWidgetTools } from './widget-tools';

const toolName = 'publish_widget';
const authorization = 'test-widget-grant';
const api = 'http://localhost:3001';
const publication = {
  publicationId: 'report',
  fallback: '12 tests passed',
  surface: {
    version: '1.0',
    createSurface: {
      surfaceId: 'test-report',
      catalogId: 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json',
      components: [{ id: 'root', component: 'Text', text: '12 tests passed' }],
    },
  },
};

const retryMessage =
  'Widget publication status is unavailable. Retry with the same publication id and card.';

describe('workspace widget MCP tool', () => {
  it('advertises publication with a grant and rejects invalid payloads before transport', async () => {
    const transport = vi.fn<typeof fetch>();
    expect(listWidgetTools(undefined)).toEqual([]);
    expect(listWidgetTools(authorization).map(({ name }) => name)).toEqual([toolName]);
    await expect(
      callWidgetTool(toolName, {}, api, authorization, transport)
    ).resolves.toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining('Invalid widget at') }],
    });
    await expect(
      callWidgetTool(toolName, publication, api, undefined, transport)
    ).resolves.toMatchObject({ isError: true });
    expect(transport).not.toHaveBeenCalled();
  });

  it('limits the request to ten seconds and keeps its bearer out of the body', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response());
    try {
      await expect(
        callWidgetTool(toolName, publication, api, authorization, transport)
      ).resolves.toEqual({
        content: [{ type: 'text', text: 'Widget published.' }],
      });
      expect(timeout).toHaveBeenCalledExactlyOnceWith(10_000);
      expect(transport).toHaveBeenCalledExactlyOnceWith(new URL('/api/trpc/widget.publish', api), {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authorization}` },
        body: JSON.stringify({ json: publication }),
        signal: timeout.mock.results[0]?.value,
      });
    } finally {
      timeout.mockRestore();
    }
  });

  it.each([
    [
      'CONFLICT',
      'This publication id already has different content. Use a new id for a different card.',
    ],
    ['PRECONDITION_FAILED', 'This conversation has reached its widget limit.'],
    ['NOT_FOUND', 'Widget publication is unavailable for this runtime.'],
    ['FORBIDDEN', 'Widget publication is unavailable for this runtime.'],
    [
      'INTERNAL_SERVER_ERROR',
      'The server could not publish this widget. Continue with a plain-text summary.',
    ],
  ])('returns actionable text for %s', async (code, message) => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ error: { json: { data: { code } } } }, { status: 400 }));
    await expect(
      callWidgetTool(toolName, publication, api, authorization, transport)
    ).resolves.toEqual({
      content: [{ type: 'text', text: message }],
      isError: true,
    });
  });

  it('returns a retry message for non-JSON bodies and omits transport details', async () => {
    const transport = vi.fn<typeof fetch>();
    transport.mockResolvedValueOnce(new Response(authorization, { status: 502 }));
    transport.mockRejectedValueOnce(new Error(authorization));
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(
        callWidgetTool(toolName, publication, api, authorization, transport)
      ).resolves.toEqual({
        content: [{ type: 'text', text: retryMessage }],
        isError: true,
      });
    }
  });
});
