# Session providers module

The plan usage cache here covers only Claude reads without an account ID. Codex
reads, Claude reads with an account ID and the plan quota used for account
selection go to the account capsules, which keep their own cache.

## Hazards

Not verified against real providers: the SDK marks Claude's usage control
experimental, so an SDK release may change its response.
