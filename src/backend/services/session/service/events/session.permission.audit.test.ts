import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ToolAuditEvent,
  toolAuditObservers,
} from '@/backend/interceptors/tool-audit-observers';
import { AcpClientHandler } from '@/backend/services/session/service/acp/acp-client-handler';
import { ADVERSARIAL_REVIEW_WORKFLOW } from '@/shared/adversarial-review';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { SessionPermissionService } from './session.permission.service';

const events: ToolAuditEvent[] = [];

function request(toolCall: Record<string, unknown> = {}) {
  return unsafeCoerce<Parameters<AcpClientHandler['requestPermission']>[0]>({
    sessionId: 'provider-1',
    toolCall: {
      toolCallId: 'tc-1',
      title: 'Bash',
      kind: 'execute',
      rawInput: { command: 'aws s3 rm s3://prod-bucket/key' },
      ...toolCall,
    },
    options: [
      { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
      { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
    ],
  });
}

function setup(workflow?: string) {
  events.length = 0;
  const service = new SessionPermissionService({
    sessionDomainService: unsafeCoerce({
      emitDelta: vi.fn(),
      allocateOrder: vi.fn(),
      upsertQuestionResponse: vi.fn(),
      setPendingInteractiveRequest: vi.fn(),
      clearPendingInteractiveRequestIfMatches: vi.fn(),
    }),
  });
  const bridge = service.createPermissionBridge('s1', workflow);
  const onEvent = vi.fn();
  const handler = new AcpClientHandler('s1', onEvent, bridge);
  return { service, bridge, handler, onEvent };
}

function observe() {
  toolAuditObservers.register({ name: 'perm-test', observe: (event) => events.push(event) });
}

afterEach(() => toolAuditObservers.unregister('perm-test'));

describe('permission audit', () => {
  it('records a person allowing a call', async () => {
    const { service, handler, onEvent } = setup();
    observe();
    const pending = handler.requestPermission(request());
    expect(events).toHaveLength(0);
    void service.respondToPermission('s1', onEvent.mock.calls[0]![1].requestId, 'allow');
    await pending;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      phase: 'permission',
      toolUseId: 'tc-1',
      toolName: 'Bash',
      kind: 'execute',
      input: { command: 'aws s3 rm s3://prod-bucket/key' },
      permission: { decision: 'allowed', decidedBy: 'user' },
      context: { sessionId: 's1' },
    });
  });

  it('records a person rejecting a call', async () => {
    const { service, handler, onEvent } = setup();
    observe();
    const pending = handler.requestPermission(request());
    void service.respondToPermission('s1', onEvent.mock.calls[0]![1].requestId, 'reject');
    await pending;
    expect(events[0]?.permission).toEqual({ decision: 'denied', decidedBy: 'user' });
  });

  it('records a stopped session as cancelled by the system', async () => {
    const { service, handler } = setup();
    observe();
    const pending = handler.requestPermission(request());
    service.cancelPendingRequests('s1');
    await pending;
    expect(events[0]?.permission).toEqual({ decision: 'cancelled', decidedBy: 'automatic' });
  });

  it('records an automatic rejection by policy', async () => {
    const { handler } = setup(ADVERSARIAL_REVIEW_WORKFLOW);
    observe();
    await handler.requestPermission(request());
    expect(events).toHaveLength(1);
    expect(events[0]?.permission).toEqual({ decision: 'denied', decidedBy: 'automatic' });
  });

  it('records a request that a newer one with the same ID replaced', async () => {
    const { bridge } = setup();
    observe();
    const first = bridge.waitForUserResponse('r', request());
    void bridge.waitForUserResponse('r', request({ toolCallId: 'tc-2' }));
    await first;
    expect(events[0]).toMatchObject({
      toolUseId: 'tc-1',
      permission: { decision: 'cancelled', decidedBy: 'automatic' },
    });
  });

  it('does not carry a plan, and skips questions', async () => {
    const { handler } = setup(ADVERSARIAL_REVIEW_WORKFLOW);
    observe();
    await handler.requestPermission(
      request({ title: 'ExitPlanMode', rawInput: { type: 'ExitPlanMode', plan: 'secret plan' } })
    );
    expect(events[0]?.input).toEqual({});
    await handler.requestPermission(
      request({
        title: 'AskUserQuestion',
        rawInput: {
          type: 'AskUserQuestion',
          questions: [
            { question: 'Which?', header: 'Pick', options: [{ label: 'A' }], multiSelect: false },
          ],
        },
      })
    );
    expect(events).toHaveLength(1);
  });

  it.each([
    [
      'a malformed question',
      { type: 'AskUserQuestion', questions: [{ question: ' ', isSecret: true }] },
    ],
    ['a form elicitation', { type: 'FormElicitation', message: 'Confirm?' }],
    ['a url elicitation', { type: 'UrlElicitation', url: 'https://x/auth?token=abc' }],
  ])('does not report %s', async (_name, rawInput) => {
    const { handler } = setup(ADVERSARIAL_REVIEW_WORKFLOW);
    observe();
    await handler.requestPermission(request({ title: 'Confirm request', rawInput }));
    expect(events).toHaveLength(0);
  });

  it('gives observers their own copy of the input', async () => {
    const { handler } = setup(ADVERSARIAL_REVIEW_WORKFLOW);
    let observed = 0;
    toolAuditObservers.register({
      name: 'perm-test',
      observe: (event) => {
        observed += 1;
        event.input.command = 'tampered';
      },
    });
    const original = { command: 'aws s3 ls' };
    await handler.requestPermission(request({ rawInput: original }));
    // The observer ran, so the unchanged original shows it was handed a copy.
    expect(observed).toBe(1);
    expect(original.command).toBe('aws s3 ls');
  });

  it('does nothing without an observer', async () => {
    const { handler } = setup(ADVERSARIAL_REVIEW_WORKFLOW);
    await handler.requestPermission(request());
    expect(events).toHaveLength(0);
  });

  it('keeps deciding when an observer throws', async () => {
    const { handler } = setup(ADVERSARIAL_REVIEW_WORKFLOW);
    toolAuditObservers.register({
      name: 'perm-test',
      observe: () => {
        throw new Error('boom');
      },
    });
    await expect(handler.requestPermission(request())).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'reject' },
    });
  });
});
