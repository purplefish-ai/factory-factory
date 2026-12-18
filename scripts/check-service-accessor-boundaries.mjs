import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import ts from 'typescript';

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts']);
const SOURCE_ROOT = 'src/backend';

const ACCESSOR_POLICIES = {
  agentSourceCheckpointAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-source-checkpoint.accessor',
  },
  workspaceRetryAuthorityAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/workspace-retry-authority.accessor',
  },
  agentManagementAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-management.accessor',
  },
  agentManagementHistoryAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-management-history.accessor',
  },
  automationEventHistoryAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/automation-event-history.accessor',
  },
  agentRunContextRetentionAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-run-context-retention.accessor',
  },
  agentLedgerRetentionAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-ledger-retention.accessor',
  },
  agentRunResultsAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-run-results.accessor',
  },
  deleteWorkspace: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace-delete.accessor',
  },
  workspaceChildOriginAccessor: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace-child-origin.accessor',
  },
  agentRunSettlementAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-run-settlement.accessor',
  },
  agentRunRecoveryAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-run-recovery.accessor',
  },
  agentLaunchAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-launch.accessor',
  },
  agentLaunchRecoveryAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-launch-recovery.accessor',
  },
  agentPromptAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-prompt.accessor',
  },
  agentExecutionBindingAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-execution-binding.accessor',
  },
  agentSessionLaunchOriginAccessor: {
    owner: 'session',
    module: 'src/backend/services/session/resources/agent-session-launch-origin.accessor',
  },
  workspaceLaunchOriginAccessor: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace-launch-origin.accessor',
  },
  workspaceEventInitAccessor: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace-event-init.accessor',
  },
  agentSourceAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-source.accessor',
  },
  agentEventAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-event.accessor',
  },
  agentBatchClaimAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-batch-claim.accessor',
  },
  agentBatchAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-batch.accessor',
  },
  agentEvaluationCandidatesAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-evaluation-candidates.accessor',
  },
  agentEvaluationAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-evaluation.accessor',
  },
  agentRunAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-run.accessor',
  },
  agentRunClaimAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-run-claim.accessor',
  },
  agentRevisionAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-revision.accessor',
  },
  agentActivationAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-activation.accessor',
  },
  slackActivationAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/slack/slack-activation.accessor',
  },
  agentProposalAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/agent-proposal.accessor',
  },
  slackConnectionAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/slack/slack-connection.accessor',
  },
  slackThreadBindingAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/slack/slack-thread-binding.accessor',
  },
  slackFollowupAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/slack/slack-followup.accessor',
  },
  slackThreadDeliveryAccessor: {
    owner: 'agent-definition',
    module: 'src/backend/services/agent-definition/resources/slack/slack-thread-delivery.accessor',
  },
  prepareSlackReactionReservation: {
    owner: 'agent-definition',
    module:
      'src/backend/services/agent-definition/resources/slack/slack-reaction-reservation.accessor',
  },
  isRecordedSlackVerificationTarget: {
    owner: 'agent-definition',
    module:
      'src/backend/services/agent-definition/resources/slack/slack-verification-target.accessor',
  },
  claudeAccountBackupAccessor: {
    owner: 'claude-accounts',
    module: 'src/backend/services/claude-accounts/resources/claude-account-backup.accessor',
  },
  claudeAccountAccessor: {
    owner: 'claude-accounts',
    module: 'src/backend/services/claude-accounts/resources/claude-account.accessor',
  },
  codexAccountBackupAccessor: {
    owner: 'codex-accounts',
    module: 'src/backend/services/codex-accounts/resources/codex-account-backup.accessor',
  },
  codexAccountAccessor: {
    owner: 'codex-accounts',
    module: 'src/backend/services/codex-accounts/resources/codex-account.accessor',
  },
  metadataSearchAccessor: {
    owner: 'search',
    module: 'src/backend/services/search/resources/metadata-search.accessor',
  },
  backupCollisionsAccessor: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/backup-collisions.accessor',
  },
  projectAccessor: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/project.accessor',
  },
  workspaceAccessor: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace.accessor',
  },
  workspaceDetailReadAccessor: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace-detail-read.accessor',
  },
  workspaceMetadataAccessor: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace-metadata.accessor',
  },
  workspaceArchivedBlobsAccessor: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace-archived-blobs.accessor',
  },
  workspaceBranchCleanupAccessor: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace-branch-cleanup.accessor',
  },
  workspaceArchiveRecoveryAccessor: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace-archive-recovery.accessor',
  },
  workspaceRatchetAccessor: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace-ratchet.accessor',
  },
  workspacePrDiscoveryAccessor: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace-pr-discovery.accessor',
  },
  workspacePrMonitoringAccessor: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace-pr-monitoring.accessor',
  },
  mixedReceipt: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace-mixed-receipt.accessor',
  },
  readDeliveryEvents: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace-pr-ledger-reads.accessor',
  },
  workspacePrDeliveryAccessor: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace-pr-delivery.accessor',
  },
  workspacePrEventAccessor: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace-pr-event.accessor',
  },
  workspacePrAccessor: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace-pr.accessor',
  },
  workspaceRunScriptAccessor: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace-run-script.accessor',
  },
  workspaceNotificationAccessor: {
    owner: 'workspace',
    module: 'src/backend/services/workspace/resources/workspace-notification.accessor',
  },
  prDedicatedSessionAccessor: {
    owner: 'session',
    module: 'src/backend/services/session/resources/pr-dedicated-session.accessor',
  },
  agentSessionAccessor: {
    owner: 'session',
    module: 'src/backend/services/session/resources/agent-session.accessor',
  },
  closedSessionAccessor: {
    owner: 'session',
    module: 'src/backend/services/session/resources/closed-session.accessor',
  },
  sessionLifecycleEventAccessor: {
    owner: 'session',
    module: 'src/backend/services/session/resources/session-lifecycle-event.accessor',
  },
  runtimeOwnerAccessor: {
    owner: 'session',
    module: 'src/backend/services/session/resources/runtime-owner.accessor',
  },
  humanPromptAccessor: {
    owner: 'session',
    module: 'src/backend/services/session/resources/human-prompt.accessor',
  },
  sessionQuestionResponseAccessor: {
    owner: 'session',
    module: 'src/backend/services/session/resources/session-question-response.accessor',
  },
  userSettingsAccessor: {
    owner: 'settings',
    module: 'src/backend/services/settings/resources/user-settings.accessor',
  },
  healthAccessor: {
    owner: 'settings',
    module: 'src/backend/services/settings/resources/health.accessor',
  },
  dataBackupAccessor: {
    owner: 'settings',
    module: 'src/backend/services/settings/resources/data-backup.accessor',
  },
  terminalSessionAccessor: {
    owner: 'terminal',
    module: 'src/backend/services/terminal/resources/terminal-session.accessor',
  },
  decisionLogAccessor: {
    owner: 'decision-log',
    module: 'src/backend/services/decision-log/resources/decision-log.accessor',
  },
  activityLedgerAccessor: {
    owner: 'activity',
    module: 'src/backend/services/activity/resources/activity-ledger.accessor',
  },
  periodicTaskAccessor: {
    owner: 'periodic-task',
    module: 'src/backend/services/periodic-task/resources/periodic-task.accessor',
  },
};

const POLICY_BY_MODULE = new Map(
  Object.entries(ACCESSOR_POLICIES).map(([binding, policy]) => [
    policy.module,
    { binding, ...policy },
  ])
);

const CROSS_OWNER_EXCEPTIONS = new Set([
  [
    'src/backend/orchestration/data-backup/data-backup.service.ts',
    'src/backend/services/settings/resources/data-backup.accessor',
  ].join('::'),
]);

function toPosix(filePath) {
  return filePath.split(path.sep).join('/');
}

function withoutSourceExtension(filePath) {
  return filePath.replace(/\.(?:[cm]?[jt]sx?)$/, '');
}

function collectSourceFiles(directory) {
  const files = [];

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(fullPath));
    } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      files.push(fullPath);
    }
  }

  return files;
}

function canonicalModule(importerPath, moduleSpecifier) {
  if (moduleSpecifier.startsWith('@/backend/')) {
    return withoutSourceExtension(`src/backend/${moduleSpecifier.slice('@/backend/'.length)}`);
  }

  if (moduleSpecifier.startsWith('.')) {
    return withoutSourceExtension(
      toPosix(path.normalize(path.join(path.dirname(importerPath), moduleSpecifier)))
    );
  }

  return null;
}

function capsuleOwner(filePath) {
  const match = /^src\/backend\/services\/([^/]+)\//.exec(filePath);
  return match?.[1] ?? null;
}

function barrelOwner(modulePath) {
  const match = /^src\/backend\/services\/([^/]+)(?:\/index)?$/.exec(modulePath);
  return match?.[1] ?? null;
}

function isCapsuleBarrel(filePath) {
  return /^src\/backend\/services\/[^/]+\/index\.(?:tsx?|mts|cts)$/.test(filePath);
}

function isAccessorModule(modulePath) {
  return /\/resources\/(?:[^/]+\/)*[^/]+\.accessor$/.test(modulePath);
}

function importedNames(importDeclaration) {
  const clause = importDeclaration.importClause;
  if (!clause?.namedBindings || !ts.isNamedImports(clause.namedBindings)) {
    return [];
  }

  return clause.namedBindings.elements.map(
    (element) => (element.propertyName ?? element.name).text
  );
}

function exportedNames(exportDeclaration) {
  if (!exportDeclaration.exportClause || !ts.isNamedExports(exportDeclaration.exportClause)) {
    return [];
  }

  return exportDeclaration.exportClause.elements.map(
    (element) => (element.propertyName ?? element.name).text
  );
}

function unwrapTransparentExpression(expression) {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function aliasTarget(expression) {
  const target = unwrapTransparentExpression(expression);
  if (ts.isIdentifier(target)) {
    return target.text;
  }
  if (ts.isPropertyAccessExpression(target) && ts.isIdentifier(target.expression)) {
    return target.expression.text;
  }
  return null;
}

function parseModuleRecords(sourceFiles, rootDir) {
  const records = new Map();

  for (const absolutePath of sourceFiles) {
    const filePath = toPosix(path.relative(rootDir, absolutePath));
    const modulePath = withoutSourceExtension(filePath);
    const sourceFile = ts.createSourceFile(
      filePath,
      readFileSync(absolutePath, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );
    const record = {
      filePath,
      modulePath,
      imports: [],
      namespaceImports: [],
      localAliases: [],
      localExports: [],
      namedReExports: [],
      namespaceReExports: [],
      starReExports: [],
    };

    for (const statement of sourceFile.statements) {
      if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
        const importedModule = canonicalModule(filePath, statement.moduleSpecifier.text);
        const namedBindings = statement.importClause?.namedBindings;
        if (importedModule && namedBindings && ts.isNamedImports(namedBindings)) {
          for (const element of namedBindings.elements) {
            record.imports.push({
              imported: (element.propertyName ?? element.name).text,
              local: element.name.text,
              modulePath: importedModule,
            });
          }
        } else if (importedModule && namedBindings && ts.isNamespaceImport(namedBindings)) {
          record.namespaceImports.push({
            local: namedBindings.name.text,
            modulePath: importedModule,
          });
        }
        continue;
      }

      if (!ts.isExportDeclaration(statement)) {
        if (ts.isVariableStatement(statement)) {
          const isExported = statement.modifiers?.some(
            (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword
          );
          for (const declaration of statement.declarationList.declarations) {
            const initializer = declaration.initializer
              ? unwrapTransparentExpression(declaration.initializer)
              : null;
            const target = initializer ? aliasTarget(initializer) : null;
            if (ts.isIdentifier(declaration.name) && target) {
              record.localAliases.push({
                local: declaration.name.text,
                target,
              });
              if (isExported) {
                record.localExports.push({
                  local: declaration.name.text,
                  exported: declaration.name.text,
                });
              }
            }
          }
        }

        if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
          const expression = unwrapTransparentExpression(statement.expression);
          if (ts.isIdentifier(expression)) {
            record.localExports.push({ local: expression.text, exported: 'default' });
          }
        }

        if (
          ts.isExpressionStatement(statement) &&
          ts.isBinaryExpression(statement.expression) &&
          statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isIdentifier(statement.expression.left)
        ) {
          const target = aliasTarget(statement.expression.right);
          if (target) {
            record.localAliases.push({
              local: statement.expression.left.text,
              target,
            });
          }
        }
        continue;
      }

      const exportedModule =
        statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
          ? canonicalModule(filePath, statement.moduleSpecifier.text)
          : null;

      if (!statement.exportClause) {
        if (exportedModule) {
          record.starReExports.push(exportedModule);
        }
        continue;
      }

      if (ts.isNamespaceExport(statement.exportClause)) {
        if (exportedModule) {
          record.namespaceReExports.push({
            exported: statement.exportClause.name.text,
            modulePath: exportedModule,
          });
        }
        continue;
      }

      if (!ts.isNamedExports(statement.exportClause)) {
        continue;
      }

      for (const element of statement.exportClause.elements) {
        const importedOrLocal = (element.propertyName ?? element.name).text;
        const exported = element.name.text;
        if (exportedModule) {
          record.namedReExports.push({
            imported: importedOrLocal,
            exported,
            modulePath: exportedModule,
          });
        } else {
          record.localExports.push({ local: importedOrLocal, exported });
        }
      }
    }

    records.set(modulePath, record);
  }

  return records;
}

function resolveSourceModule(modulePath, records) {
  if (records.has(modulePath)) {
    return modulePath;
  }

  const indexModule = `${modulePath}/index`;
  return records.has(indexModule) ? indexModule : modulePath;
}

function mergeAccessorBindings(bindingsByName, name, accessorBindings) {
  if (!accessorBindings || accessorBindings.size === 0) {
    return false;
  }

  const existing = bindingsByName.get(name) ?? new Set();
  const previousSize = existing.size;
  for (const accessorBinding of accessorBindings) {
    existing.add(accessorBinding);
  }
  bindingsByName.set(name, existing);
  return existing.size !== previousSize;
}

function allAccessorBindings(moduleExports) {
  const bindings = new Set();
  for (const accessorBindings of moduleExports?.values() ?? []) {
    for (const accessorBinding of accessorBindings) {
      bindings.add(accessorBinding);
    }
  }
  return bindings;
}

function checkCapsuleBarrelExportChains(sourceFiles, rootDir, violations) {
  const records = parseModuleRecords(sourceFiles, rootDir);
  const exportsByModule = new Map([...records.keys()].map((modulePath) => [modulePath, new Map()]));

  for (const [binding, policy] of Object.entries(ACCESSOR_POLICIES)) {
    const modulePath = resolveSourceModule(policy.module, records);
    const moduleExports = exportsByModule.get(modulePath) ?? new Map();
    moduleExports.set(binding, new Set([binding]));
    exportsByModule.set(modulePath, moduleExports);
  }

  let changed = true;
  while (changed) {
    changed = false;

    for (const record of records.values()) {
      const moduleExports = exportsByModule.get(record.modulePath);
      const localBindings = new Map();
      const ownAccessorPolicy = POLICY_BY_MODULE.get(record.modulePath);
      if (ownAccessorPolicy) {
        localBindings.set(ownAccessorPolicy.binding, new Set([ownAccessorPolicy.binding]));
      }

      for (const importedBinding of record.imports) {
        const importedModule = resolveSourceModule(importedBinding.modulePath, records);
        const accessorBindings = exportsByModule.get(importedModule)?.get(importedBinding.imported);
        mergeAccessorBindings(localBindings, importedBinding.local, accessorBindings);
      }

      for (const namespaceImport of record.namespaceImports) {
        const importedModule = resolveSourceModule(namespaceImport.modulePath, records);
        mergeAccessorBindings(
          localBindings,
          namespaceImport.local,
          allAccessorBindings(exportsByModule.get(importedModule))
        );
      }

      let aliasesChanged = true;
      while (aliasesChanged) {
        aliasesChanged = false;
        for (const alias of record.localAliases) {
          const accessorBindings = localBindings.get(alias.target);
          if (mergeAccessorBindings(localBindings, alias.local, accessorBindings)) {
            aliasesChanged = true;
          }
        }
      }

      for (const localExport of record.localExports) {
        const accessorBindings = localBindings.get(localExport.local);
        if (mergeAccessorBindings(moduleExports, localExport.exported, accessorBindings)) {
          changed = true;
        }
      }

      for (const reExport of record.namedReExports) {
        const reExportedModule = resolveSourceModule(reExport.modulePath, records);
        const accessorBindings = exportsByModule.get(reExportedModule)?.get(reExport.imported);
        if (mergeAccessorBindings(moduleExports, reExport.exported, accessorBindings)) {
          changed = true;
        }
      }

      for (const reExport of record.namespaceReExports) {
        const reExportedModule = resolveSourceModule(reExport.modulePath, records);
        const accessorBindings = allAccessorBindings(exportsByModule.get(reExportedModule));
        if (mergeAccessorBindings(moduleExports, reExport.exported, accessorBindings)) {
          changed = true;
        }
      }

      for (const starModule of record.starReExports) {
        const reExportedModule = resolveSourceModule(starModule, records);
        for (const [exported, accessorBindings] of exportsByModule.get(reExportedModule) ?? []) {
          if (
            exported !== 'default' &&
            mergeAccessorBindings(moduleExports, exported, accessorBindings)
          ) {
            changed = true;
          }
        }
      }
    }
  }

  for (const record of records.values()) {
    const exposedAccessors = allAccessorBindings(exportsByModule.get(record.modulePath));
    for (const accessorBinding of exposedAccessors) {
      if (isCapsuleBarrel(record.filePath)) {
        violations.push(
          `${record.filePath}: capsule barrel exposes raw persistence accessor ${accessorBinding}`
        );
        continue;
      }

      const policy = ACCESSOR_POLICIES[accessorBinding];
      if (policy && capsuleOwner(record.filePath) !== policy.owner) {
        violations.push(
          `${record.filePath}: cross-owner re-export of raw persistence accessor ${accessorBinding}`
        );
      }
    }
  }
}

function isExactException(importerPath, modulePath) {
  return CROSS_OWNER_EXCEPTIONS.has(`${importerPath}::${modulePath}`);
}

function checkDeepAccessorReference(
  importerPath,
  modulePath,
  violations,
  allowExactImportException = false
) {
  if (!isAccessorModule(modulePath)) {
    return;
  }

  const policy = POLICY_BY_MODULE.get(modulePath);
  if (!policy) {
    violations.push(
      `${importerPath}: raw persistence accessor module has no ownership policy: ${modulePath}`
    );
    return;
  }

  if (
    capsuleOwner(importerPath) !== policy.owner &&
    !(allowExactImportException && isExactException(importerPath, modulePath))
  ) {
    violations.push(
      `${importerPath}: cross-owner raw persistence accessor ${policy.binding} belongs to ${policy.owner}`
    );
  }
}

function checkBarrelBindings(importerPath, modulePath, names, violations) {
  const importedBarrelOwner = barrelOwner(modulePath);
  if (!importedBarrelOwner || capsuleOwner(importerPath) === importedBarrelOwner) {
    return;
  }

  for (const name of names) {
    const policy = ACCESSOR_POLICIES[name];
    if (policy?.owner === importedBarrelOwner) {
      violations.push(
        `${importerPath}: raw persistence accessor ${name} imported from ${importedBarrelOwner} capsule barrel`
      );
    }
  }
}

function checkDeepAccessorModuleText(importerPath, moduleSpecifier, violations) {
  const modulePath = canonicalModule(importerPath, moduleSpecifier);
  if (modulePath) {
    checkDeepAccessorReference(importerPath, modulePath, violations);
  }
}

function checkNestedModuleReferences(sourceFile, importerPath, violations) {
  function isSupportedModuleLoader(expression) {
    if (ts.isImportKeyword(expression)) {
      return true;
    }
    if (ts.isIdentifier(expression)) {
      return expression.text === 'require';
    }
    if (!ts.isPropertyAccessExpression(expression)) {
      return false;
    }
    return new Set(['importActual', 'importMock', 'requireActual', 'requireMock']).has(
      expression.name.text
    );
  }

  function visit(node) {
    if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      checkDeepAccessorModuleText(importerPath, node.argument.literal.text, violations);
    }

    if (ts.isCallExpression(node) && isSupportedModuleLoader(node.expression)) {
      const moduleArgument = node.arguments[0];
      if (moduleArgument && ts.isStringLiteralLike(moduleArgument)) {
        checkDeepAccessorModuleText(importerPath, moduleArgument.text, violations);
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
}

function checkSourceFile(absolutePath, rootDir, violations) {
  const importerPath = toPosix(path.relative(rootDir, absolutePath));
  const sourceText = readFileSync(absolutePath, 'utf8');
  const sourceFile = ts.createSourceFile(
    importerPath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    importerPath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );

  checkNestedModuleReferences(sourceFile, importerPath, violations);

  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const modulePath = canonicalModule(importerPath, statement.moduleSpecifier.text);
      if (!modulePath) {
        continue;
      }

      checkDeepAccessorReference(importerPath, modulePath, violations, true);
      checkBarrelBindings(importerPath, modulePath, importedNames(statement), violations);
      continue;
    }

    if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      const modulePath = canonicalModule(importerPath, statement.moduleSpecifier.text);
      if (!modulePath) {
        continue;
      }

      if (isCapsuleBarrel(importerPath) && isAccessorModule(modulePath)) {
        if (!POLICY_BY_MODULE.has(modulePath)) {
          violations.push(
            `${importerPath}: capsule barrel exports raw persistence accessor module ${statement.moduleSpecifier.text}`
          );
        }
        continue;
      }

      checkDeepAccessorReference(importerPath, modulePath, violations);
      checkBarrelBindings(importerPath, modulePath, exportedNames(statement), violations);
    }
  }
}

function checkAccessorPolicyCoverage(sourceFiles, rootDir, violations) {
  for (const absolutePath of sourceFiles) {
    const relativePath = toPosix(path.relative(rootDir, absolutePath));
    const modulePath = withoutSourceExtension(relativePath);
    if (isAccessorModule(modulePath) && !POLICY_BY_MODULE.has(modulePath)) {
      violations.push(`${relativePath}: raw persistence accessor module has no ownership policy`);
    }
  }
}

export function collectServiceAccessorBoundaryViolations(rootDir = process.cwd()) {
  const sourceRoot = path.join(rootDir, SOURCE_ROOT);
  let sourceFiles = [];

  try {
    sourceFiles = collectSourceFiles(sourceRoot);
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw error;
    }
  }

  const violations = [];
  checkAccessorPolicyCoverage(sourceFiles, rootDir, violations);
  for (const sourceFile of sourceFiles) {
    checkSourceFile(sourceFile, rootDir, violations);
  }
  checkCapsuleBarrelExportChains(sourceFiles, rootDir, violations);
  return [...new Set(violations)].sort();
}

if (import.meta.main) {
  const violations = collectServiceAccessorBoundaryViolations();
  if (violations.length > 0) {
    console.error('Service accessor boundary violations:');
    for (const violation of violations) {
      console.error(`- ${violation}`);
    }
    process.exitCode = 1;
  } else {
    console.log('Service accessor boundaries check passed.');
  }
}
