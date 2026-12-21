/**
 * `pnpm activity:report -- --since 2026-12-10 --until 2026-12-17 [--tz America/Los_Angeles] [--json]`
 *
 * A read-only developer command. It opens the Factory Factory database with
 * SQLITE_OPEN_READONLY (path resolved like the app: `--db`, `DATABASE_PATH`,
 * `BASE_DIR/data.db`, then `~/factory-factory/data.db`), reads Claude and Codex provider
 * history from disk, and prints a report to stdout. It writes nothing and sends nothing
 * anywhere. The output contains your prompts: do not commit or paste it.
 *
 * Window: `--since` is inclusive and `--until` exclusive, both local `YYYY-MM-DD` dates in
 * `--tz` (default: the system time zone). Human activity comes from prompt timestamps in
 * provider history, never from `updatedAt` or `syncedAt`.
 *
 * Options:
 *   --gap-minutes N      Gap that ends an active block (default 30)
 *   --tail-minutes N     Minutes credited after the last prompt of a block (default 5)
 *   --prompt-chars N     Truncate prompts to N characters; 0 hides prompt text (default 160)
 *   --top N              Rows per list (default 8)
 *   --threshold X        Jaccard threshold for clustering prompts (default 0.5)
 *   --min-repeat N       Minimum occurrences for a pattern (default 3)
 *   --db PATH            Database file
 *   --json               Machine-readable output
 */
import { statSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { loadEnvFile } from '../src/backend/lib/env';
import { resolveDatabasePath } from '../src/cli/database-path';
import { formatReport } from './activity-report/format';
import { parseClaudeHistory, parseCodexHistory, type TimeWindow } from './activity-report/history';
import {
  buildReport,
  type LoadedSession,
  type PrOutcome,
  type ReportOptions,
  type SkippedSession,
} from './activity-report/report';
import {
  findClaudeHistory,
  findCodexHistory,
  loadPullRequests,
  loadSessions,
  openReadOnly,
  readLines,
} from './activity-report/sources';
import { assertValidTimeZone, startOfLocalDay } from './activity-report/time';

function numberOption(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`--${name} must be a non-negative number`);
  }
  return parsed;
}

function main() {
  loadEnvFile();
  const argv = process.argv.slice(2).filter((arg, index) => !(index === 0 && arg === '--'));
  const { values } = parseArgs({
    args: argv,
    options: {
      since: { type: 'string' },
      until: { type: 'string' },
      tz: { type: 'string' },
      json: { type: 'boolean', default: false },
      db: { type: 'string' },
      'gap-minutes': { type: 'string' },
      'tail-minutes': { type: 'string' },
      'prompt-chars': { type: 'string' },
      top: { type: 'string' },
      threshold: { type: 'string' },
      'min-repeat': { type: 'string' },
    },
  });
  if (!(values.since && values.until)) {
    throw new Error(
      'Usage: pnpm activity:report -- --since YYYY-MM-DD --until YYYY-MM-DD [--tz ZONE] [--json]'
    );
  }
  const timeZone = values.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  assertValidTimeZone(timeZone);
  const window: TimeWindow = {
    start: startOfLocalDay(values.since, timeZone),
    end: startOfLocalDay(values.until, timeZone),
  };
  if (window.end <= window.start) {
    throw new Error('--until must be after --since');
  }
  const clusterThreshold = numberOption(values.threshold, 0.5, 'threshold');
  if (clusterThreshold > 1) {
    throw new Error('--threshold must be between 0 and 1');
  }
  const options: ReportOptions = {
    window,
    timeZone,
    gapMinutes: numberOption(values['gap-minutes'], 30, 'gap-minutes'),
    tailMinutes: numberOption(values['tail-minutes'], 5, 'tail-minutes'),
    promptChars: numberOption(values['prompt-chars'], 160, 'prompt-chars'),
    top: numberOption(values.top, 8, 'top'),
    clusterThreshold,
    minRepeat: numberOption(values['min-repeat'], 3, 'min-repeat'),
  };

  const db = openReadOnly(resolveDatabasePath({ databasePath: values.db }));
  const sessions = loadSessions(db);
  const prs = loadPullRequests(db);
  db.close();

  const loaded: LoadedSession[] = [];
  const skipped: SkippedSession[] = [];
  for (const row of sessions) {
    if (row.createdAt !== null && row.createdAt >= window.end) {
      continue;
    }
    const skip = (reason: SkippedSession['reason']) =>
      skipped.push({ workspaceName: row.workspaceName, provider: row.provider, reason });
    if (!row.providerSessionId) {
      skip('NO_PROVIDER_SESSION_ID');
      continue;
    }
    const path = row.provider === 'CLAUDE' ? findClaudeHistory(row) : findCodexHistory(row);
    if (!path) {
      skip('HISTORY_NOT_FOUND');
      continue;
    }
    try {
      // A file last written before the window cannot hold activity inside it.
      if (statSync(path).mtimeMs < window.start) {
        continue;
      }
      const parse = row.provider === 'CLAUDE' ? parseClaudeHistory : parseCodexHistory;
      loaded.push({ ...row, provider: row.provider, activity: parse(readLines(path), window) });
    } catch {
      skip('READ_ERROR');
    }
  }

  const prsByWorkspace = new Map<string, PrOutcome[]>();
  for (const pr of prs) {
    const list = prsByWorkspace.get(pr.workspaceId) ?? [];
    list.push({ number: pr.number, state: pr.state, detached: pr.detached });
    prsByWorkspace.set(pr.workspaceId, list);
  }

  const report = buildReport(loaded, skipped, prsByWorkspace, options);
  process.stdout.write(
    `${values.json ? JSON.stringify(report, null, 2) : formatReport(report, options.promptChars)}\n`
  );
}

try {
  main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
