// Self-contained entry point for source (Node TypeScript) and compiled CLI workers.
import { parentPort } from 'node:worker_threads';
import Database from 'better-sqlite3';
import type { z } from 'zod';
import type { SearchInputSchema } from '@/shared/search';

const fold = (value: string) => value.normalize('NFC').toLowerCase();

function epoch(value: unknown): number {
  if (typeof value === 'number' || typeof value === 'bigint') {
    return Number(value);
  }
  if (typeof value !== 'string') {
    throw new Error('Invalid search timestamp');
  }
  const text = value;
  if (text.endsWith('Z') && text[10] === 'T') {
    const ms = Date.parse(text);
    if (Number.isFinite(ms)) {
      return ms;
    }
  }
  if (/^\d+$/.test(text)) {
    return Number(text);
  }
  const iso = text.replace(' ', 'T');
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`;
  const ms = Date.parse(zoned);
  if (!Number.isFinite(ms)) {
    throw new Error('Invalid search timestamp');
  }
  return ms;
}

const workspaceSubtitle = `w.projectName || CASE WHEN w.branchName IS NULL THEN '' ELSE ' · ' || w.branchName END ||
          CASE WHEN w.linearIssueIdentifier IS NULL THEN '' ELSE ' · ' || w.linearIssueIdentifier END ||
          CASE WHEN w.githubIssueNumber IS NULL THEN '' ELSE ' · Issue #' || w.githubIssueNumber END ||
          CASE WHEN pr.refs IS NULL THEN '' ELSE ' · ' || pr.refs END`;

// Rank narrow rows first. Only winning workspaces need PR references.
// Convert before sorting because older databases contain mixed timestamp formats.
const recentSql = `
  WITH recent AS MATERIALIZED (
    SELECT kind, id, search_epoch(stamp) AS updatedAt FROM (
      SELECT 'project' AS kind, id, updatedAt AS stamp
        FROM Project WHERE @includeArchived OR NOT isArchived
      UNION ALL
      SELECT 'workspace', w.id, w.updatedAt
        FROM Workspace w JOIN Project p ON p.id = w.projectId
        WHERE @includeArchived OR (NOT p.isArchived AND w.status <> 'ARCHIVED')
      UNION ALL
      SELECT 'session', s.id, s.updatedAt
        FROM AgentSession s JOIN Workspace w ON w.id = s.workspaceId
        JOIN Project p ON p.id = w.projectId
        WHERE s.name IS NOT NULL AND trim(s.name) <> ''
          AND (@includeArchived OR (NOT p.isArchived AND w.status <> 'ARCHIVED'))
    ) ORDER BY updatedAt DESC, kind, id LIMIT @limit
  ), winners AS (
    SELECT r.*, p.name AS title, p.repoPath AS subtitle, p.slug AS projectSlug,
      NULL AS workspaceId, NULL AS sessionId, p.isArchived AS archived
    FROM recent r JOIN Project p ON p.id = r.id WHERE r.kind = 'project'
    UNION ALL
    SELECT r.*, w.name, ${workspaceSubtitle}, w.slug, w.id, NULL, w.archived
    FROM recent r JOIN (
      SELECT w.*, p.name AS projectName, p.slug, (p.isArchived OR w.status = 'ARCHIVED') AS archived
      FROM Workspace w JOIN Project p ON p.id = w.projectId
    ) w ON w.id = r.id
    LEFT JOIN (
      SELECT workspaceId, group_concat('PR #' || coalesce(number, ''), ' · ') AS refs
      FROM WorkspacePR WHERE detachedAt IS NULL
        AND workspaceId IN (SELECT id FROM recent WHERE kind = 'workspace') GROUP BY workspaceId
    ) pr ON pr.workspaceId = w.id
    WHERE r.kind = 'workspace'
    UNION ALL
    SELECT r.*, s.name, p.name || ' · ' || w.name, p.slug, w.id, s.id,
      (p.isArchived OR w.status = 'ARCHIVED')
    FROM recent r JOIN AgentSession s ON s.id = r.id JOIN Workspace w ON w.id = s.workspaceId
      JOIN Project p ON p.id = w.projectId WHERE r.kind = 'session'
  )
  SELECT *, '' AS snippetText FROM winners ORDER BY updatedAt DESC, kind, id
`;

// A short-lived read-only connection registers Unicode-aware SQL functions.
// Matching and ranking happen before LIMIT; only bounded results enter JS.
function search(
  path: string,
  { query, includeArchived, limit }: z.output<typeof SearchInputSchema>
) {
  const words = query.split(' ').filter(Boolean);
  const db = new Database(path, {
    readonly: true,
    fileMustExist: true,
  });
  try {
    db.function('search_matches', { deterministic: true }, (value: string) => {
      const text = fold(value);
      return Number(words.every((word) => text.includes(word)));
    });
    db.function('search_rank', { deterministic: true }, (value: string) => {
      if (!query) {
        return 0;
      }
      const text = fold(value);
      if (text === query) {
        return 100;
      }
      if (text.startsWith(query)) {
        return 80;
      }
      return text.includes(query) ? 60 : 20;
    });
    db.function('search_epoch', { deterministic: true }, epoch);
    return db
      .prepare(
        !query
          ? recentSql
          : `
      WITH pr_metadata AS (
        SELECT workspaceId,
          group_concat(coalesce(title, '') || ' PR #' || coalesce(number, ''), ' ') AS text,
          group_concat('PR #' || coalesce(number, ''), ' · ') AS refs,
          group_concat(url, ' ') AS urls
        FROM WorkspacePR WHERE detachedAt IS NULL GROUP BY workspaceId
      ), workspace_metadata AS (
        SELECT w.*, p.name AS projectName, p.slug AS projectSlug, cm.summary AS conversationSummary,
          (p.isArchived OR w.status = 'ARCHIVED') AS archived,
          coalesce(w.branchName, '') || ' ' || coalesce(w.description, '') || ' ' || coalesce(cm.summary, '') || ' ' ||
          CASE WHEN w.githubIssueNumber IS NULL THEN '' ELSE 'Issue #' || w.githubIssueNumber END || ' ' ||
          coalesce(w.linearIssueIdentifier, '') || ' ' || coalesce(pr.text, '') ||
          CASE WHEN @includeUrls THEN ' ' || coalesce(w.githubIssueUrl, '') || ' ' ||
          coalesce(w.linearIssueUrl, '') || ' ' || coalesce(pr.urls, '') ELSE '' END AS metadata
        FROM Workspace w JOIN Project p ON p.id = w.projectId
        LEFT JOIN pr_metadata pr ON pr.workspaceId = w.id
        LEFT JOIN WorkspaceMetadata cm ON cm.workspaceId = w.id
      ), candidates AS (
        SELECT 'project' AS kind, p.id, p.name AS title, p.repoPath AS subtitle,
          p.slug AS projectSlug, NULL AS workspaceId, NULL AS sessionId,
          p.isArchived AS archived, p.updatedAt, p.slug AS snippetText,
          p.name || ' ' || p.slug || ' ' || p.repoPath AS searchText
        FROM Project p
        UNION ALL
        SELECT 'workspace', w.id, w.name,
          ${workspaceSubtitle},
          w.projectSlug, w.id, NULL, w.archived, w.updatedAt,
          coalesce(w.conversationSummary, '') || char(10) || coalesce(w.description, '') || char(10) || coalesce(pr.text, '') ||
          CASE WHEN @includeUrls THEN char(10) || coalesce(w.githubIssueUrl, '') || ' ' ||
          coalesce(w.linearIssueUrl, '') || ' ' || coalesce(pr.urls, '') ELSE '' END,
          w.name || ' ' || w.projectName || ' ' || w.metadata
        FROM workspace_metadata w LEFT JOIN pr_metadata pr ON pr.workspaceId = w.id
        UNION ALL
        SELECT 'session', s.id, s.name, w.projectName || ' · ' || w.name,
          w.projectSlug, w.id, s.id, w.archived, s.updatedAt, '',
          s.name || ' ' || w.name || ' ' || w.projectName
        FROM AgentSession s JOIN workspace_metadata w ON w.id = s.workspaceId
        WHERE s.name IS NOT NULL AND trim(s.name) <> ''
      )
      SELECT kind, id, title, subtitle, projectSlug, workspaceId, sessionId, archived,
        snippetText, search_epoch(updatedAt) AS updatedAt, search_rank(title) AS relevance
      FROM candidates
      WHERE (@includeArchived OR NOT archived) AND search_matches(searchText)
      ORDER BY relevance DESC, updatedAt DESC, kind, id LIMIT @limit
      `
      )
      .all({
        includeArchived: Number(includeArchived),
        includeUrls: Number(/^https?:\/\//.test(query)),
        limit,
      });
  } finally {
    db.close();
  }
}

parentPort?.on(
  'message',
  ({ path, input }: { path: string; input: z.output<typeof SearchInputSchema> }) => {
    try {
      parentPort?.postMessage(search(path, input));
    } catch (error) {
      parentPort?.postMessage(error instanceof Error ? error : new Error('Search failed'));
    }
  }
);
