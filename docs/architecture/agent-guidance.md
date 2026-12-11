# Maintaining agent guidance

Reviewed 2026-09-08; recheck guidance when models change. A change to guidance
or structure states which metric from `pnpm metrics:agents` it expects to move,
and is checked against the next weekly report, which
`.github/workflows/agent-metrics.yml` publishes as a job summary.

This note covers the instruction files. The
[agent-friendly codebase principles](agent-friendly-codebase.md) cover the
repository structure around them.

## Sources

- [GPT-6 Astra](https://developers.openai.com/api/docs/guides/latest-model#prompting-best-practices):
  audit conflicting skills and approval gates; encourage completion of
  authorized work; avoid unnecessary repeated testing.
- Claude
  [Fable 5](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5)
  and
  [Fable 5.1](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-1):
  state purpose, scope and acceptance criteria rather than prescriptive steps;
  preserve constraints across compaction; limit changes and tests to the
  request; report evidence, not internal reasoning.
- [Claude Code](https://code.claude.com/docs/en/best-practices#write-an-effective-claudemd):
  keep always-loaded instructions short; load task detail on demand.
- [Codex instruction discovery](https://learn.chatgpt.com/docs/agent-configuration/agents-md):
  instructions layer by directory, so tell agents to read the applicable area
  guides rather than assume every tool loads them.

## Skills

OpenAI's [skills guide](https://learn.chatgpt.com/docs/build-skills) says Codex
scans `.agents/skills/` in every directory from the working directory up to the
repository root, and does not mention `.claude/skills/`. So each skill only
points at a [recipe](../recipes/README.md), which every tool can read. Keep
exact sequences for fragile operations; remove redundant rules and obsolete
workarounds. Skills do not authorize unrelated actions.

## Reviewing a change

Review guidance edits for conflicting approvals, scope expansion, lost handoff
context and weakened repository checks, and verify documented commands. For
substantial skill or model changes, compare representative tasks before and
after under the same harness, including unrelated requests that should not
trigger the skill. Preserve measured gains rather than accumulating
instructions.
