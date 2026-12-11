# Codex accounts capsule

This capsule owns `CodexAccount`, each managed account's private profile
directory, the pinned identity, browser sign-in, the native probes and Auto's
choice of account. Codex stores the credentials itself, in the profile. Which
account a created session uses is the session capsule's. One browser sign-in
runs at a time because Codex's callback uses a fixed local port; no two accounts
share an identity because the same login adds no quota.

## Hazards

Not verified against real accounts: keyring credentials, and Codex token refresh
and logout staying within one profile.
