# Client library

A module here takes its inputs as arguments. Only `background-task.ts` and
`chunk-load-recovery.ts` have a side effect beyond their return value, a
`sonner` toast. Both stay here because they need nothing from the app, and the
data layer reports its own background failures through `background-task.ts`.
