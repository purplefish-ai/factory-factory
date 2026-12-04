// The app shell around the features: shared components, hooks, layouts and the
// root-level modules beside router.tsx. Routes are composition code and are not
// part of it. Tests and stories compose fixtures and are exempt.
const CLIENT_SHELL = '^src/client/((components|hooks|layouts|foundations)/|[^/]+\\.tsx?$)';
const TEST_OR_STORY = '\\.(test|stories)\\.tsx?$';
const FEATURE_INTERNAL = '^src/client/features/[^/]+/.+';
const FEATURE_BARREL = '^src/client/features/[^/]+/index\\.(ts|tsx)$';

// Shell files that may reach named feature internals, each limited to its own
// targets. Delete an entry once its file imports through the barrel.
const clientShellDeepImports = [
  {
    // Lazy split points documented in src/client/features/kanban/AGENTS.md.
    from: 'src/client/layouts/app-shell/app-sidebar.tsx',
    to: [
      'src/client/features/kanban/inline-workspace-form.tsx',
      'src/client/features/kanban/issue-launch-sheet.tsx',
      'src/client/features/kanban/workspace-creation-image-drop-zone.tsx',
    ],
  },
  {
    // Lazy split point: the banner loads the project barrel only when its
    // setup terminal opens, so the refresh hook it renders with is imported by
    // path.
    from: 'src/client/layouts/app-shell/cli-health-banner.tsx',
    to: ['src/client/features/project/use-cli-health-refresh.ts'],
  },
];

const exactPath = (file) => `^${file.replaceAll('.', '\\.')}$`;

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'pr-observation-producer-has-no-runtime-backend-dependencies',
      severity: 'error',
      comment:
        'Observation receives capabilities from composition and must not load application services or delivery.',
      from: {
        path: '^src/backend/orchestration/pull-requests/pr-observation\\.orchestrator\\.ts$',
      },
      to: { path: '^src/backend/', dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'pr-observation-ports-are-application-independent',
      severity: 'error',
      comment:
        'Observation ports describe narrow contracts without importing application service types.',
      from: { path: '^src/backend/orchestration/pull-requests/pr-observation-ports\\.ts$' },
      to: { path: '^src/backend/' },
    },
    {
      name: 'pr-trigger-policy-imports-only-contracts',
      severity: 'error',
      comment:
        'Trigger decisions depend only on their types and shared schemas, never delivery or app code.',
      from: { path: '^src/shared/pr-trigger-policy\\.ts$' },
      to: { pathNot: '^src/shared/(pr-trigger-policy\\.types\\.ts$|schemas/)' },
    },
    {
      name: 'pr-trigger-policy-types-import-only-schemas',
      severity: 'error',
      comment:
        'Trigger drafts and ledger summaries must not depend back on the monitoring facade or policy.',
      from: { path: '^src/shared/pr-trigger-policy\\.types\\.ts$' },
      to: { pathNot: '^src/shared/schemas/' },
    },
    {
      name: 'pr-trigger-policy-has-no-runtime-dependencies',
      severity: 'error',
      comment: 'Trigger policy and its types consume contracts through type-only imports.',
      from: { path: '^src/shared/pr-trigger-policy(\\.types)?\\.ts$' },
      to: { dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'no-circular',
      severity: 'error',
      comment:
        'Circular dependencies cause subtle runtime issues and make the codebase harder to reason about',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-frontend-importing-backend',
      severity: 'error',
      comment:
        'Frontend UI layers should not import backend directly - use API contracts/shared schemas instead',
      from: {
        path: '^src/(client|components|frontend)',
        pathNot: '^src/client/data/trpc\\.ts$',
      },
      to: { path: '^src/backend' },
    },
    {
      name: 'frontend-trpc-only-imports-backend-trpc',
      severity: 'error',
      comment:
        'src/client/data/trpc.ts may only import backend tRPC types, not other backend modules',
      from: { path: '^src/client/data/trpc\\.ts$' },
      to: {
        path: '^src/backend/',
        pathNot: '^src/backend/trpc/',
      },
    },
    {
      name: 'no-importing-legacy-shared-claude-protocol',
      severity: 'error',
      comment:
        'Import shared protocol contracts from src/shared/acp-protocol, not src/shared/claude.',
      from: { path: '^src/' },
      to: { path: '^src/shared/claude/' },
    },
    {
      name: 'no-importing-legacy-claude-types-facade',
      severity: 'error',
      comment:
        'Import chat protocol helpers from src/lib/chat-protocol; the Claude-named facade was removed.',
      from: { path: '^src/' },
      to: { path: '^src/lib/claude-types\\.ts$' },
    },
    {
      name: 'no-importing-backend-constants-barrel',
      severity: 'error',
      comment:
        'Import from concrete constants modules (e.g. constants/http, constants/websocket), not constants/index.',
      from: { path: '^src/' },
      to: { path: '^src/backend/constants/index\\.ts$' },
    },
    {
      name: 'no-importing-backend-services-barrel',
      severity: 'error',
      comment: 'Import from concrete service modules, not services/index.',
      from: { path: '^src/' },
      to: { path: '^src/backend/services/index\\.ts$' },
    },
    {
      name: 'no-importing-backend-orchestration-barrel',
      severity: 'error',
      comment:
        'Import concrete orchestration modules directly, not orchestration/index or a subsystem index.',
      from: { path: '^src/' },
      to: {
        path: [
          '^src/backend/orchestration/index\\.ts$',
          '^src/backend/orchestration/[^/]+/index\\.ts$',
        ],
      },
    },
    {
      name: 'no-lib-importing-app-layers',
      severity: 'error',
      comment:
        'Backend lib helpers should remain low-level and must not depend on orchestration, routers, agents, or service internals',
      from: { path: '^src/backend/lib' },
      to: {
        path: '^src/backend/(orchestration|routers|trpc|agents|services/[^/]+/(service|resources))/',
      },
    },
    {
      name: 'no-lib-importing-services-without-allowlist',
      severity: 'error',
      comment:
        'Backend lib helpers should avoid service coupling. If a lib helper needs a service dependency, add an explicit allowlist entry.',
      from: {
        path: '^src/backend/lib',
        pathNot:
          '^src/backend/lib/(file-lock-mutex|node-runtime|session-summaries)\\.ts$|^src/backend/.*\\.test\\.ts$',
      },
      to: { path: '^src/backend/services/' },
    },
    {
      name: 'only-service-resources-import-db',
      severity: 'error',
      comment: 'Database client should be imported only by service resources',
      from: {
        path: '^src/backend',
        pathNot:
          '^src/backend/(app-context\\.ts|db\\.ts|services/[^/]+/resources/)|^src/backend/.*\\.test\\.ts$',
      },
      to: { path: '^src/backend/db\\.ts$' },
    },
    {
      name: 'no-trpc-importing-service-internals',
      severity: 'error',
      comment: 'tRPC routers must import service barrels, not service internals.',
      from: { path: '^src/backend/trpc/' },
      to: { path: '^src/backend/services/[^/]+/(?!index\\.ts$).+' },
    },
    {
      name: 'no-orchestration-importing-service-internals',
      severity: 'error',
      comment: 'Orchestration must import service barrels only.',
      from: {
        path: '^src/backend/orchestration/',
        pathNot: '^src/backend/orchestration/data-backup/data-backup\\.service\\.ts$',
      },
      to: { path: '^src/backend/services/[^/]+/(?!index\\.ts$).+' },
    },
    {
      name: 'data-backup-orchestration-imports-only-data-backup-accessor',
      severity: 'error',
      comment: 'The backup orchestrator has one exact persistence exception.',
      from: { path: '^src/backend/orchestration/data-backup/data-backup\\.service\\.ts$' },
      to: {
        path: '^src/backend/services/[^/]+/(?!index\\.ts$).+',
        pathNot: '^src/backend/services/settings/resources/data-backup\\.accessor\\.ts$',
      },
    },
    {
      name: 'only-service-layers-import-service-resources',
      severity: 'error',
      comment: 'Service resources are data-layer internals.',
      from: {
        path: '^src/backend',
        pathNot:
          '^src/backend/services/[^/]+/(index\\.ts|service/|resources/)|^src/backend/.*\\.test\\.ts$|^src/backend/orchestration/data-backup/data-backup\\.service\\.ts$',
      },
      to: { path: '^src/backend/services/[^/]+/resources/' },
    },
    {
      name: 'no-cross-service-resource-imports',
      severity: 'error',
      comment: "Service business logic must not import another service's resources.",
      from: { path: '^src/backend/services/([^/]+)/service/' },
      to: {
        path: '^src/backend/services/([^/]+)/resources/',
        pathNot: '^src/backend/services/$1/resources/',
      },
    },
    {
      name: 'no-service-resources-importing-app-layers',
      severity: 'error',
      comment:
        'Resources must remain pure data access and not depend on service/trpc/router/orchestration layers.',
      from: { path: '^src/backend/services/[^/]+/resources/' },
      to: { path: '^src/backend/(services/[^/]+/service|orchestration|routers|trpc|agents)/' },
    },
    {
      name: 'no-cross-service-internal-imports',
      severity: 'error',
      comment: 'Cross-service imports must go through service barrels only.',
      from: { path: '^src/backend/services/([^/]+)/' },
      to: {
        path: '^src/backend/services/([^/]+)/(?!index\\.ts$).+',
        pathNot: '^src/backend/services/$1/',
      },
    },
    {
      name: 'no-deep-service-imports',
      severity: 'error',
      comment: 'External consumers must import from service barrels only.',
      from: {
        path: '^src/backend',
        pathNot:
          '^src/backend/services/([^/]+)/|^src/backend/.*\\.test\\.ts$|^src/backend/orchestration/data-backup/data-backup\\.service\\.ts$',
      },
      to: { path: '^src/backend/services/[^/]+/(?!index\\.ts$).+' },
    },
    {
      name: 'no-services-importing-transport-layers',
      severity: 'error',
      comment: 'Services should not depend on routers or tRPC transport layers.',
      from: { path: '^src/backend/services/' },
      to: { path: '^src/backend/(routers|trpc)/' },
    },
    {
      name: 'no-trpc-server-in-services-or-orchestration',
      severity: 'error',
      comment: 'Services and orchestration must use transport-neutral application errors.',
      from: { path: '^src/backend/(services|orchestration)/' },
      to: {
        path: '^node_modules/(?:\\.pnpm/[^/]+/node_modules/@trpc/server|@trpc/server)(?:/|$)',
      },
    },
    {
      name: 'no-services-importing-agents',
      severity: 'error',
      comment: 'Services should not depend on agent orchestration internals.',
      from: { path: '^src/backend/services/' },
      to: { path: '^src/backend/agents/' },
    },
    {
      name: 'no-services-importing-orchestration',
      severity: 'error',
      comment: 'Services should not depend on orchestration coordinators.',
      from: {
        path: '^src/backend/services/',
        pathNot: '^src/backend/.*\\.test\\.ts$',
      },
      to: { path: '^src/backend/orchestration/' },
    },
    {
      name: 'components-dir-is-design-system-only',
      severity: 'error',
      comment:
        'src/components/ holds the shadcn design system and nothing else. Feature UI lives in src/client/features/{feature}/, app-level shared components in src/client/components/. The path is pinned by components.json, which is why the design system stays put while everything else moved.',
      from: {},
      to: { path: '^src/components/', pathNot: '^src/components/ui/' },
    },
    {
      name: 'cross-feature-imports-go-through-the-barrel',
      severity: 'error',
      comment:
        "A client feature may consume another feature only through its index.ts, the same rule the backend service capsules follow. Reaching past the barrel makes every internal file another feature's public API. If the thing you need is genuinely shared, the fix is usually to move it rather than to widen a barrel: pure utilities go to src/client/lib/, and a group of modules with two feature consumers and no knowledge of either is its own feature (see src/client/features/composer/).",
      from: { path: '^src/client/features/([^/]+)/' },
      to: {
        path: '^src/client/features/[^/]+/.+',
        pathNot: [
          // Your own feature's internals are yours.
          '^src/client/features/$1/',
          // The barrel itself. Anchored one level below features/, so a nested
          // sub-barrel such as chat/agent-activity/index.ts stays private.
          '^src/client/features/[^/]+/index\\.(ts|tsx)$',
        ],
      },
    },
    {
      name: 'client-shell-imports-features-through-the-barrel',
      severity: 'error',
      comment:
        'Shared client components, hooks, layouts and root modules consume a feature only through its index.ts, as other features do. Routes may import feature internals. A deep import that keeps a lazy split point, or awaits a later move, is listed in clientShellDeepImports at the top of this file.',
      from: {
        path: CLIENT_SHELL,
        pathNot: [TEST_OR_STORY, ...clientShellDeepImports.map(({ from }) => exactPath(from))],
      },
      to: { path: FEATURE_INTERNAL, pathNot: FEATURE_BARREL },
    },
    ...clientShellDeepImports.map(({ from, to }) => ({
      name: 'client-shell-imports-features-through-the-barrel',
      severity: 'error',
      comment: `${from} may import only its listed feature internals (clientShellDeepImports).`,
      from: { path: exactPath(from) },
      to: { path: FEATURE_INTERNAL, pathNot: [FEATURE_BARREL, ...to.map(exactPath)] },
    })),
    {
      name: 'client-layouts-are-composition-only',
      severity: 'error',
      comment:
        'src/client/layouts/ (the app shell and project layout) composes features and shared components; only routes, root modules and other layouts may import it. A feature, shared component or hook that needs something from it means that thing is shared and belongs in src/client/components/ or src/client/hooks/. Tests, stories and story fixtures may compose it.',
      from: {
        path: '^src/client/(features|components|hooks)/',
        pathNot: [TEST_OR_STORY, '\\.story-fixtures\\.tsx?$'],
      },
      to: { path: '^src/client/layouts/' },
    },
    {
      name: 'client-lib-imports-no-app-layers',
      severity: 'error',
      comment:
        'src/client/lib/ holds pure utilities and presentation helpers that every other client layer builds on; it must not depend on the data layer, test helpers, the design system, or any app layer. Code that needs the tRPC client or the query cache belongs in src/client/data/.',
      from: { path: '^src/client/lib/' },
      to: {
        path: ['^src/client/(features|components|hooks|layouts|data|testing)/', '^src/components/'],
      },
    },
    {
      name: 'client-data-imports-no-app-layers',
      severity: 'error',
      comment:
        'src/client/data/ holds the tRPC client, the query client and the per-resource cache owners that features, components, hooks and layouts build on; it must not depend back on any of them. It may use src/client/lib/ and the design system (the query error toast).',
      from: { path: '^src/client/data/' },
      to: { path: '^src/client/(features|components|hooks|layouts)/' },
    },
    {
      name: 'client-testing-only-from-tests-and-stories',
      severity: 'error',
      comment:
        'src/client/testing/ holds test and Storybook helpers (the Storybook tRPC provider, shared harnesses); only tests, stories, story fixtures, dev-only fixture routes, other test support and .storybook/ may import it, so none of it reaches the production bundle.',
      from: {
        pathNot: [
          TEST_OR_STORY,
          '(\\.story-fixtures|[.-]fixture)\\.tsx?$',
          '\\.test-(helpers|harness|support)\\.tsx?$',
          '^src/client/testing/',
        ],
      },
      to: { path: '^src/client/testing/' },
    },
    {
      name: 'design-system-imports-no-app-ui',
      severity: 'error',
      comment:
        'src/components/ui/ is the shadcn design system. It may use src/client/lib/ utilities but not the data layer, app components, hooks or features; pass app-specific UI in through props. Stories may compose app components.',
      from: { path: '^src/components/ui/', pathNot: '\\.stories\\.tsx?$' },
      to: { path: '^src/client/(features|components|hooks|layouts|data|testing)/' },
    },
    {
      name: 'session-model-import-boundary',
      severity: 'error',
      comment:
        'Session-model normalization is provider/session-specific and is limited to session internals, settings persistence, and agent configuration validation.',
      from: {
        path: '^src/',
        pathNot:
          '^src/backend/services/session/(service/|resources/)|^src/backend/services/settings/resources/user-settings\\.accessor\\.ts$|^src/backend/lib/session-model\\.ts$|^src/shared/schemas/agent-definition\\.schema\\.ts$|^src/.*\\.test\\.(ts|tsx)$',
      },
      to: { path: '^src/(backend/lib|shared)/session-model\\.ts$' },
    },
    {
      name: 'acp-no-external-imports',
      severity: 'error',
      comment:
        'ACP internals must stay isolated from app code; only ACP internals, the logger service, question/sub-agent wire contracts, the shared model-selection and runtime-observation contracts, the pure Codex usage normalizer, owned native Codex launch/cleanup and process-group helpers, the configured Node exec path, the shared session-update translator, and the SDK types module are allowed.',
      from: {
        path: '^src/backend/services/session/service/acp/',
        pathNot: '^src/backend/services/session/service/acp/.*\\.test\\.ts$',
      },
      to: {
        path: '^src/',
        pathNot:
          '^src/backend/services/session/service/acp/|^src/backend/services/session/service/acp$|^src/backend/services/logger.service.ts$|^src/backend/lib/codex-usage-normalizer\\.ts$|^src/backend/lib/owned-codex-command\\.ts$|^src/backend/lib/node-runtime\\.ts$|^src/backend/lib/owned-process-cleanup\\.ts$|^src/backend/lib/owned-process-group\\.ts$|^src/shared/acp-protocol/subagents.ts$|^src/shared/acp-protocol/question-input\\.ts$|^src/shared/acp-protocol/runtime-observation\\.ts$|^src/shared/acp-protocol/model-selection\\.ts$|^src/shared/acp-protocol/session-update-translator\\.ts$|^src/shared/acp-protocol/sdk-types\\.ts$',
      },
    },
    {
      name: 'sdk-entrypoints-have-two-import-sites',
      severity: 'error',
      comment:
        'Every entrypoint of @agentclientprotocol/sdk is imported by two modules only: src/shared/acp-protocol/sdk-types.ts (types, no runtime) and src/backend/services/session/service/acp/acp-sdk-values.ts (runtime values). Re-export what other code needs there, by name.',
      from: {
        pathNot:
          '^src/shared/acp-protocol/sdk-types\\.ts$|^src/backend/services/session/service/acp/acp-sdk-values\\.ts$',
      },
      to: { path: '(^|/)node_modules/@agentclientprotocol/sdk(/|$)' },
    },
    {
      name: 'sdk-types-module-has-no-runtime-import',
      severity: 'error',
      comment:
        'src/shared/acp-protocol/sdk-types.ts reaches the browser; it may only re-export SDK types, never load the SDK.',
      from: { path: '^src/shared/acp-protocol/sdk-types\\.ts$' },
      to: { dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'no-shared-importing-app-layers',
      severity: 'error',
      comment:
        'Shared contracts must stay framework/domain neutral and not depend on backend or UI layers',
      from: { path: '^src/shared' },
      to: { path: '^src/(backend|client|frontend|components)' },
    },
    {
      name: 'no-backend-importing-ui-layers',
      severity: 'error',
      comment: 'Backend layers should not depend on UI modules',
      from: { path: '^src/backend' },
      to: { path: '^src/(client|frontend|components)' },
    },
  ],
  options: {
    doNotFollow: {
      path: ['node_modules'],
    },
    exclude: {
      path: ['prisma/generated'],
    },
    tsPreCompilationDeps: true,
    tsConfig: {
      fileName: 'tsconfig.json',
    },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
    },
    reporterOptions: {
      dot: {
        collapsePattern: 'node_modules/[^/]+',
      },
      text: {
        highlightFocused: true,
      },
    },
  },
};
