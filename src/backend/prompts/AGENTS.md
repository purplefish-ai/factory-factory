# Backend prompts

This directory owns the wording of the texts the backend gives agents and the
bounds on their input. Prompts state the outcome wanted and the automation
contract; they may name a tool an action needs, and leave repository-specific
tools and verification commands to the repository's own guidance.

## Hazards

Sessions have no custom system prompt, so these texts reach the agent as
ordinary messages, and Claude sessions run the SDK's Claude Code preset
unchanged. Before adding a custom or appended system prompt, check how the SDK
snapshots each.
