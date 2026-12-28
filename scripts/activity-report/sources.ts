/** Read-only access to the Factory Factory database and provider history files. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { getBaseDir } from '../../src/cli/database-path';

export interface SessionRow {
  sessionId: string;
  workspaceId: string;
  workspaceName: string;
  workspaceStatus: string;
  worktreePath: string | null;
  projectId: string;
  projectName: string;
  provider: 'CLAUDE' | 'CODEX';
  providerSessionId: string | null;
  providerProjectPath: string | null;
  claudeConfigDir: string | null;
  codexAccountId: string | null;
  createdAt: number | null;
}

export interface PrRow {
  workspaceId: string;
  number: number | null;
  state: string;
  detached: boolean;
}

/** Prisma stores DateTime as epoch ms or ISO text depending on the driver. */
export function toMs(value: unknown): number | null {
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'string') {
    const numeric = Number(value);
    const ms = Number.isFinite(numeric) ? numeric : Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

/** Opens SQLite with SQLITE_OPEN_READONLY and `query_only`, so nothing can be written. */
export function openReadOnly(databasePath: string): Database.Database {
  const db = new Database(databasePath, { readonly: true, fileMustExist: true });
  db.pragma('query_only = ON');
  return db;
}

export function loadSessions(db: Database.Database): SessionRow[] {
  const rows = db
    .prepare(
      `SELECT s.id AS sessionId, s.workspaceId, w.name AS workspaceName, w.status AS workspaceStatus,
              w.worktreePath, w.projectId, p.name AS projectName, s.provider, s.providerSessionId,
              s.providerProjectPath, a.configDir AS claudeConfigDir, s.codexAccountId, s.createdAt
         FROM AgentSession s
         JOIN Workspace w ON w.id = s.workspaceId
         JOIN Project p ON p.id = w.projectId
         LEFT JOIN ClaudeAccount a ON a.id = s.claudeAccountId`
    )
    .all() as (Omit<SessionRow, 'createdAt'> & { createdAt: unknown })[];
  return rows.map((row) => ({ ...row, createdAt: toMs(row.createdAt) }));
}

export function loadPullRequests(db: Database.Database): PrRow[] {
  const rows = db
    .prepare('SELECT workspaceId, number, state, detachedAt FROM WorkspacePR')
    .all() as { workspaceId: string; number: number | null; state: string; detachedAt: unknown }[];
  return rows.map((row) => ({
    workspaceId: row.workspaceId,
    number: row.number,
    state: row.state,
    detached: row.detachedAt !== null,
  }));
}

function encodeProjectPath(cwd: string): string {
  const windows = /^([A-Za-z]):[\\/]/u.exec(cwd);
  if (windows) {
    return `${windows[1]}${cwd.slice(2).replace(/[\\/]/gu, '-')}`;
  }
  return cwd.replace(/\//gu, '-');
}

const SAFE_SESSION_ID = /^[A-Za-z0-9_-]+$/u;

export function claudeConfigDir(row: Pick<SessionRow, 'claudeConfigDir'>): string {
  // Mirrors the app: a managed account's directory, else CLAUDE_CONFIG_DIR, else ~/.claude.
  return row.claudeConfigDir ?? process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
}

/** Same lookup as session-history-loader: the encoded cwd first, then every project directory. */
export function findClaudeHistory(row: SessionRow): string | null {
  const id = row.providerSessionId;
  if (!(id && SAFE_SESSION_ID.test(id))) {
    return null;
  }
  const projectsDir = join(claudeConfigDir(row), 'projects');
  const cwd = row.providerProjectPath ?? row.worktreePath;
  if (cwd) {
    const expected = join(projectsDir, encodeProjectPath(cwd), `${id}.jsonl`);
    if (existsSync(expected)) {
      return expected;
    }
  }
  try {
    for (const dir of readdirSync(projectsDir)) {
      const candidate = join(projectsDir, dir, `${id}.jsonl`);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  } catch {
    return null;
  }
  return null;
}

const codexIndexes = new Map<string, string[]>();

/** Managed accounts keep history in `<base dir>/codex-accounts/<id>/sessions`, as the app's profile does. */
function codexSessionsDir(row: Pick<SessionRow, 'codexAccountId'>): string {
  if (row.codexAccountId) {
    return join(getBaseDir(), 'codex-accounts', row.codexAccountId, 'sessions');
  }
  return (
    process.env.CODEX_SESSIONS_DIR ??
    join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'sessions')
  );
}

function listRollouts(dir: string, depth = 0): string[] {
  if (depth > 4) {
    return [];
  }
  try {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        return listRollouts(path, depth + 1);
      }
      return entry.name.endsWith('.jsonl') ? [path] : [];
    });
  } catch {
    return [];
  }
}

function rolloutCwd(path: string): string | null {
  try {
    const first = readFileSync(path, 'utf8').split('\n', 1)[0] ?? '';
    const meta: unknown = JSON.parse(first);
    const payload =
      typeof meta === 'object' && meta !== null ? (meta as Record<string, unknown>).payload : null;
    const cwd =
      typeof payload === 'object' && payload !== null
        ? (payload as Record<string, unknown>).cwd
        : null;
    return typeof cwd === 'string' ? cwd : null;
  } catch {
    return null;
  }
}

/** Codex rollouts live under `sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`. */
export function findCodexHistory(row: SessionRow): string | null {
  const id = row.providerSessionId?.replace(/^sess_/u, '');
  if (!(id && SAFE_SESSION_ID.test(id))) {
    return null;
  }
  const dir = codexSessionsDir(row);
  let index = codexIndexes.get(dir);
  if (!index) {
    index = listRollouts(dir);
    codexIndexes.set(dir, index);
  }
  const matches = index.filter((path) => path.endsWith(`${id}.jsonl`));
  if (matches.length <= 1) {
    return matches[0] ?? null;
  }
  // The same id in several files: prefer the rollout recorded for this workspace's cwd.
  const cwd = row.providerProjectPath ?? row.worktreePath;
  return matches.find((path) => rolloutCwd(path) === cwd) ?? matches[0] ?? null;
}

export function readLines(path: string): string[] {
  return readFileSync(path, 'utf8').split('\n');
}
