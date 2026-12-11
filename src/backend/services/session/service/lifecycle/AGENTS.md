# Session lifecycle module

A failed resume's rollover spans modules: `../acp/acp-client-factory.ts` decides
whether a new conversation may replace the stored one,
`../acp/acp-runtime-supervisor.ts` buffers startup events and keeps the
candidate hidden, and `session-provider-identity.service.ts` reconciles the
identity.

## Hazards

Two backends that share `BASE_DIR` or `DATABASE_PATH` share session ownership,
so a development backend run beside the main one needs its own.
