import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';

it('gives only stored actions missing an identity a stable turn ID for dismissal', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE AgentSession(id TEXT, actionTurnId TEXT, inferredAction JSONB);
      INSERT INTO AgentSession VALUES
        ('array', NULL, '[]'),
        ('blank', '', '{"kind":"recovery"}'),
        ('legacy', NULL, '{"kind":"decision"}'),
        ('existing', 'original', '{"kind":"recovery"}'),
        ('idle', NULL, NULL);`);
    db.exec(
      readFileSync('prisma/migrations/20261215130000_attention_dismissal/migration.sql', 'utf8')
    );
    expect(
      db.prepare('SELECT id, actionTurnId, attentionDismissal FROM AgentSession ORDER BY id').all()
    ).toEqual([
      { id: 'array', actionTurnId: null, attentionDismissal: null },
      {
        id: 'blank',
        actionTurnId: expect.stringMatching(/^[a-f0-9]{32}$/),
        attentionDismissal: null,
      },
      { id: 'existing', actionTurnId: 'original', attentionDismissal: null },
      { id: 'idle', actionTurnId: null, attentionDismissal: null },
      {
        id: 'legacy',
        actionTurnId: expect.stringMatching(/^[a-f0-9]{32}$/),
        attentionDismissal: null,
      },
    ]);
  } finally {
    db.close();
  }
});
