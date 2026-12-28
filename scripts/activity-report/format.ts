import type { PromptCluster } from './patterns';
import type { Report } from './report';
import { localDateTime } from './time';

function hours(minutes: number): string {
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
}

/** Plain-text rendering of a report. */
export function formatReport(report: Report, promptChars: number): string {
  const tz = report.window.timeZone;
  const out: string[] = [];
  out.push(
    `Activity report ${localDateTime(Date.parse(report.window.since), tz)} to ${localDateTime(Date.parse(report.window.until), tz)} (${tz}, end exclusive)`
  );
  out.push(report.estimate);
  out.push('');
  out.push(
    `Estimated active time: ${hours(report.totals.estimatedActiveMinutes)} across workspaces; ${report.totals.humanPrompts} human prompts; sessions read ${report.totals.sessionsRead}, skipped ${report.totals.sessionsSkipped}`
  );
  out.push(`Prompt origins: ${JSON.stringify(report.totals.originCounts)}`);
  for (const [day, minutes] of Object.entries(report.totals.activeMinutesByDay).sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    out.push(`  ${day}  ~${hours(minutes)}`);
  }
  for (const project of report.projects) {
    out.push(
      '',
      `## ${project.name}  (~${hours(project.estimatedActiveMinutes)}, ${project.humanPrompts} human prompts)`
    );
    for (const workspace of project.workspaces) {
      out.push(
        `### ${workspace.name}  ~${hours(workspace.estimatedActiveMinutes)} est., ${workspace.turns} turns, ${workspace.assistantMessages} assistant messages`
      );
      const prs = workspace.pullRequests.map(
        (pr) => `#${pr.number ?? '?'} ${pr.state}${pr.detached ? ' (detached)' : ''}`
      );
      if (prs.length > 0) {
        out.push(`  PRs: ${prs.join(', ')}`);
      }
      if (Object.keys(workspace.otherPromptCounts).length > 0) {
        out.push(`  non-human prompts: ${JSON.stringify(workspace.otherPromptCounts)}`);
      }
      const tools = Object.entries(workspace.toolCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8);
      out.push(`  tools: ${tools.map(([name, count]) => `${name}=${count}`).join(' ')}`);
      if (workspace.topCommands.length > 0) {
        out.push(
          `  commands: ${workspace.topCommands.map((c) => `${c.signature}=${c.count}`).join('; ')}`
        );
      }
      for (const sequence of workspace.topSequences) {
        out.push(`  sequence x${sequence.count}: ${sequence.sequence.join(' > ')}`);
      }
      for (const prompt of workspace.humanPrompts) {
        out.push(
          `  > ${localDateTime(Date.parse(prompt.at), tz)} ${promptChars > 0 ? prompt.text : '(hidden)'}`
        );
      }
    }
  }
  out.push('', '## Patterns');
  const { used, total } = report.patterns.promptSample;
  out.push(
    `Similar human prompts (normalized 3-token shingles, Jaccard; ${used} of ${total} prompts${used < total ? ', evenly sampled' : ''}):`
  );
  const clusterLine = (cluster: PromptCluster) =>
    `  x${cluster.count} in ${cluster.workspaces} workspaces: ${promptChars > 0 ? cluster.example : '(hidden)'}`;
  out.push(
    ...(report.patterns.promptClusters.length
      ? report.patterns.promptClusters.map(clusterLine)
      : ['  none'])
  );
  out.push('Recurring command sequences:');
  out.push(
    ...(report.patterns.commandSequences.length
      ? report.patterns.commandSequences.map(
          (s) => `  x${s.count} in ${s.workspaces} workspaces: ${s.sequence.join(' > ')}`
        )
      : ['  none'])
  );
  if (report.skipped.length > 0) {
    out.push('', '## Skipped sessions');
    const counts = new Map<string, number>();
    for (const skipped of report.skipped) {
      const key = `${skipped.provider} ${skipped.reason}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const [key, count] of counts) {
      out.push(`  ${key}: ${count}`);
    }
  }
  return out.join('\n');
}
