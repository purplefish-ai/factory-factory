import { z } from 'zod';
import {
  A2UI_TEST_RUN_CATALOG_ID,
  WidgetPublicationSchema,
} from '@/shared/acp-protocol/protocol/widget-surface';

const tool = {
  name: 'publish_widget',
  description:
    'Publish a compact inline card for this Factory Factory chat. Send an A2UI v1.0 createSurface and a plain-text fallback. ' +
    'Use Text, Column, Row and Card from the Basic catalog for read-only cards. ' +
    `Use ${A2UI_TEST_RUN_CATALOG_ID} for test results with one TestRunReview root component. ` +
    'Supply a title, the displayed test command, durationMs, and suites with distinct IDs, names, passed and failed counts, and durationMs. ' +
    'A suite may include failure details only when failed is greater than 0. Include both test and detail when supplying failure. ' +
    'Factory Factory provides filtering, selection, and follow-up drafts that the user can review before sending. ' +
    'Reuse the publicationId only when retrying the same card.',
  inputSchema: z.toJSONSchema(WidgetPublicationSchema, { io: 'input' }),
};

export function listWidgetTools(token: string | undefined) {
  return token ? [tool] : [];
}

function widgetError(message: string) {
  return { content: [{ type: 'text' as const, text: message }], isError: true };
}

const errorEnvelopeSchema = z.object({
  error: z.object({ json: z.object({ data: z.object({ code: z.string() }) }) }).optional(),
});

export async function callWidgetTool(
  name: string,
  args: unknown,
  apiBase: string,
  token: string | undefined,
  fetcher: typeof fetch = fetch
) {
  if (name !== tool.name) {
    return null;
  }
  if (!token) {
    return widgetError('Widget publication is unavailable for this runtime.');
  }
  const publication = WidgetPublicationSchema.safeParse(args);
  if (!publication.success) {
    const issue = publication.error.issues[0];
    const path = issue?.path.join('.') || 'publication';
    return widgetError(`Invalid widget at ${path}: ${issue?.message ?? 'Invalid surface'}`);
  }
  try {
    const response = await fetcher(new URL('/api/trpc/widget.publish', apiBase), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ json: publication.data }),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) {
      return { content: [{ type: 'text' as const, text: 'Widget published.' }] };
    }
    const result = errorEnvelopeSchema.safeParse(await response.json());
    switch (result.data?.error?.json.data.code) {
      case 'CONFLICT':
        return widgetError(
          'This publication id already has different content. Use a new id for a different card.'
        );
      case 'PRECONDITION_FAILED':
        return widgetError('This conversation has reached its widget limit.');
      case 'NOT_FOUND':
      case 'FORBIDDEN':
        return widgetError('Widget publication is unavailable for this runtime.');
      case 'INTERNAL_SERVER_ERROR':
        return widgetError(
          'The server could not publish this widget. Continue with a plain-text summary.'
        );
      default:
        return widgetError(
          'Widget publication status is unavailable. Retry with the same publication id and card.'
        );
    }
  } catch {
    return widgetError(
      'Widget publication status is unavailable. Retry with the same publication id and card.'
    );
  }
}
