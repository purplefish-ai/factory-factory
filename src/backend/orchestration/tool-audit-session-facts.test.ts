import { describe, expect, it } from 'vitest';
import { createToolAuditSessionFacts } from './tool-audit-session-facts';

describe('createToolAuditSessionFacts', () => {
  it('reports the model and workflow of a known session', async () => {
    const facts = createToolAuditSessionFacts(() =>
      Promise.resolve({ model: 'sonnet', workflow: 'implement' })
    );
    expect(await facts('s1')).toEqual({ model: 'sonnet', origin: 'implement' });
  });

  it('reports nothing for an unknown session', async () => {
    const facts = createToolAuditSessionFacts(() => Promise.resolve(null));
    expect(await facts('missing')).toBeUndefined();
  });
});
