# Backend prompts

This directory owns the wording of the texts the backend gives agents and the
bounds on their input. Prompts state the outcome wanted and the automation
contract; they may name a tool an action needs, and leave repository-specific
tools and verification commands to the repository's own guidance. The issue
start prompt (`src/shared/issue-start-prompt.ts`) and the child workspace
context (the session capsule's prompt builder) live elsewhere.

## Hazards

Sessions have no custom system prompt, so these texts reach the agent as
ordinary messages, and Claude sessions run the SDK's Claude Code preset
unchanged. Before adding a custom or appended system prompt, check how the SDK
snapshots each.

Review sessions cannot gain permissions: a denied request can end the turn with
no findings, so the review dispatch tells the reviewer never to ask and to
report what it couldn't check.
