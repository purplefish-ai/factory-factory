// Project rules use Oxlint's ESLint-compatible API, one rule per file in
// rules/. Keep both lists alphabetical; see README.md for adding a rule.
import buttonIconSize from './rules/button-icon-size.mjs';
import buttonSizeVariant from './rules/button-size-variant.mjs';
import clientCopy from './rules/client-copy.mjs';
import focusRing from './rules/focus-ring.mjs';
import iconButtonName from './rules/icon-button-name.mjs';
import iconButtonTooltip from './rules/icon-button-tooltip.mjs';
import namedQueryOptions from './rules/named-query-options.mjs';
import noArbitraryFontSize from './rules/no-arbitrary-font-size.mjs';
import noAwaitImport from './rules/no-await-import.mjs';
import noBarrelExportStar from './rules/no-barrel-export-star.mjs';
import noDirectWebStorage from './rules/no-direct-web-storage.mjs';
import noForwardRef from './rules/no-forward-ref.mjs';
import noGhOutsideGithubCapsule from './rules/no-gh-outside-github-capsule.mjs';
import noGitWorktreePrune from './rules/no-git-worktree-prune.mjs';
import noInternalModuleMock from './rules/no-internal-module-mock.mjs';
import noMockTestSubject from './rules/no-mock-test-subject.mjs';
import noNativeDialogs from './rules/no-native-dialogs.mjs';
import noNextDirectives from './rules/no-next-directives.mjs';
import noNodeSqlite from './rules/no-node-sqlite.mjs';
import noProviderLiteralBranch from './rules/no-provider-literal-branch.mjs';
import noRawAlertRole from './rules/no-raw-alert-role.mjs';
import noRawDateFormat from './rules/no-raw-date-format.mjs';
import noRawDetails from './rules/no-raw-details.mjs';
import noRawH1 from './rules/no-raw-h1.mjs';
import noRawPaletteClasses from './rules/no-raw-palette-classes.mjs';
import noRawPre from './rules/no-raw-pre.mjs';
import noRawProse from './rules/no-raw-prose.mjs';
import noRawSpinner from './rules/no-raw-spinner.mjs';
import noRawTabRole from './rules/no-raw-tab-role.mjs';
import noRenderRefWrite from './rules/no-render-ref-write.mjs';
import noServiceSingleton from './rules/no-service-singleton.mjs';
import noSetInterval from './rules/no-set-interval.mjs';
import noStateSyncEffect from './rules/no-state-sync-effect.mjs';
import noToolInputCast from './rules/no-tool-input-cast.mjs';
import noUnresolvedMockTarget from './rules/no-unresolved-mock-target.mjs';
import noUnsafeJsonParseCast from './rules/no-unsafe-json-parse-cast.mjs';
import noUnsafeResolverCast from './rules/no-unsafe-resolver-cast.mjs';
import noZodAny from './rules/no-zod-any.mjs';
import queryErrorHandled from './rules/query-error-handled.mjs';
import queryOwner from './rules/query-owner.mjs';
import radiusScale from './rules/radius-scale.mjs';
import singleErrorBoundary from './rules/single-error-boundary.mjs';
import sizeUtility from './rules/size-utility.mjs';
import stableContextValue from './rules/stable-context-value.mjs';
import tooltipProviderRoot from './rules/tooltip-provider-root.mjs';
import typedBrowserEvents from './rules/typed-browser-events.mjs';
import usePendingProp from './rules/use-pending-prop.mjs';
import useStatusCallout from './rules/use-status-callout.mjs';

export default {
  meta: { name: 'factory' },
  rules: {
    'button-icon-size': buttonIconSize,
    'button-size-variant': buttonSizeVariant,
    'client-copy': clientCopy,
    'focus-ring': focusRing,
    'icon-button-name': iconButtonName,
    'icon-button-tooltip': iconButtonTooltip,
    'named-query-options': namedQueryOptions,
    'no-arbitrary-font-size': noArbitraryFontSize,
    'no-await-import': noAwaitImport,
    'no-barrel-export-star': noBarrelExportStar,
    'no-direct-web-storage': noDirectWebStorage,
    'no-forward-ref': noForwardRef,
    'no-gh-outside-github-capsule': noGhOutsideGithubCapsule,
    'no-git-worktree-prune': noGitWorktreePrune,
    'no-internal-module-mock': noInternalModuleMock,
    'no-mock-test-subject': noMockTestSubject,
    'no-native-dialogs': noNativeDialogs,
    'no-next-directives': noNextDirectives,
    'no-node-sqlite': noNodeSqlite,
    'no-provider-literal-branch': noProviderLiteralBranch,
    'no-raw-alert-role': noRawAlertRole,
    'no-raw-date-format': noRawDateFormat,
    'no-raw-details': noRawDetails,
    'no-raw-h1': noRawH1,
    'no-raw-palette-classes': noRawPaletteClasses,
    'no-raw-pre': noRawPre,
    'no-raw-prose': noRawProse,
    'no-raw-spinner': noRawSpinner,
    'no-raw-tab-role': noRawTabRole,
    'no-render-ref-write': noRenderRefWrite,
    'no-service-singleton': noServiceSingleton,
    'no-set-interval': noSetInterval,
    'no-state-sync-effect': noStateSyncEffect,
    'no-tool-input-cast': noToolInputCast,
    'no-unresolved-mock-target': noUnresolvedMockTarget,
    'no-unsafe-json-parse-cast': noUnsafeJsonParseCast,
    'no-unsafe-resolver-cast': noUnsafeResolverCast,
    'no-zod-any': noZodAny,
    'query-error-handled': queryErrorHandled,
    'query-owner': queryOwner,
    'radius-scale': radiusScale,
    'single-error-boundary': singleErrorBoundary,
    'size-utility': sizeUtility,
    'stable-context-value': stableContextValue,
    'tooltip-provider-root': tooltipProviderRoot,
    'typed-browser-events': typedBrowserEvents,
    'use-pending-prop': usePendingProp,
    'use-status-callout': useStatusCallout,
  },
};
