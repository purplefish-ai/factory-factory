import { ClipboardTextIcon } from '@phosphor-icons/react/dist/csr/ClipboardText';
import { useState } from 'react';
import { ConfirmDialog } from '@/client/components/confirm-dialog';
import { FieldError } from '@/client/components/field-error';
import type { QueryStateQuery } from '@/client/components/query-state';
import {
  SETTING_FIELD_WIDTH,
  SettingField,
  SettingHelp,
  SettingRow,
  SettingsSection,
} from '@/client/components/settings-section';
import { useToolAuditStatus } from '@/client/data/tool-audit-queries';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  type ToolAuditConfigInput,
  type ToolAuditStatus,
  uploadIntervalSchema,
} from '@/shared/tool-audit';
import { AuditLogStatus } from './audit-log-status';
import {
  type ToolAuditConfig,
  type ToolAuditConnectionTest,
  useTestToolAuditConnection,
  useToolAuditConfig,
  useUpdateToolAudit,
} from './use-tool-audit';

/** Every field as typed text, so a cleared number field stays empty instead of becoming 0. */
type Draft = Record<keyof Omit<ToolAuditConfigInput, 'enabled'>, string>;

const FIELDS: readonly {
  key: keyof Draft;
  label: string;
  help?: string;
  placeholder?: string;
  type?: 'number';
}[] = [
  { key: 'bucket', label: 'Bucket', placeholder: 'my-audit-bucket' },
  { key: 'region', label: 'Region', placeholder: 'us-east-1' },
  {
    key: 'prefix',
    label: 'Key prefix',
    help: 'Optional folder inside the bucket.',
    placeholder: 'factory-factory',
  },
  {
    key: 'profile',
    label: 'AWS profile',
    help: 'Optional. Leave empty to use the default login of the AWS CLI.',
    placeholder: 'default',
  },
  {
    key: 'endpointUrl',
    label: 'Endpoint URL',
    help: 'Optional, for an S3-compatible store.',
    placeholder: 'https://s3.example.com',
  },
  {
    key: 'kmsKeyId',
    label: 'KMS key',
    help: 'Optional. Uses SSE-S3 when empty.',
    placeholder: 'alias/audit',
  },
  {
    key: 'awsCliPath',
    label: 'AWS CLI path',
    help: 'Optional absolute path. Uses `aws` from PATH when empty.',
    placeholder: '/usr/local/bin/aws',
  },
  {
    key: 'uploadIntervalSec',
    label: 'Upload interval (seconds)',
    help: '10 to 300.',
    type: 'number',
  },
];

function draftOf(settings: ToolAuditConfig['settings']): Draft {
  const { enabled: _enabled, installationId: _installationId, ...rest } = settings;
  return { ...rest, uploadIntervalSec: String(rest.uploadIntervalSec) };
}

function toInput(draft: Draft, enabled: boolean): ToolAuditConfigInput {
  return { ...draft, uploadIntervalSec: Number(draft.uploadIntervalSec), enabled };
}

function isValidInterval(text: string): boolean {
  // The shared rule, so the form and the server cannot drift; an empty field is not 0.
  return text.trim() !== '' && uploadIntervalSchema.safeParse(Number(text)).success;
}

interface AuditLogViewProps {
  query: QueryStateQuery<ToolAuditConfig>;
  status: ToolAuditStatus | undefined;
  saving: boolean;
  /** `done` runs once the save succeeded, so a dialog can stay open while it is pending. */
  onSave: (input: ToolAuditConfigInput, done?: () => void) => void;
  testing: boolean;
  testResult: ToolAuditConnectionTest | undefined;
  onTest: () => void;
}

function DestinationForm({
  config,
  saving,
  onSave,
  testing,
  testResult,
  onTest,
}: Omit<AuditLogViewProps, 'query' | 'status'> & { config: ToolAuditConfig }) {
  const { settings, locked } = config;
  const [draft, setDraft] = useState<Draft>(() => draftOf(settings));
  const [confirmOff, setConfirmOff] = useState(false);
  const saved = draftOf(settings);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const canEnable = saved.bucket !== '' && saved.region !== '';
  const intervalOk = isValidInterval(draft.uploadIntervalSec);
  return (
    <>
      {locked ? (
        <SettingHelp role="note">
          This installation manages the audit log. Its settings are read-only here.
        </SettingHelp>
      ) : null}
      <SettingRow
        label="Record agent tool calls"
        htmlFor="audit-log-enabled"
        description={
          canEnable
            ? 'Every tool call of every agent session is streamed to your bucket.'
            : 'Save a bucket and region below first.'
        }
        saving={saving}
      >
        <Switch
          id="audit-log-enabled"
          checked={settings.enabled}
          disabled={locked || saving || !(settings.enabled || canEnable)}
          onCheckedChange={(checked) => {
            if (checked) {
              onSave(toInput(saved, true));
            } else {
              setConfirmOff(true);
            }
          }}
        />
      </SettingRow>
      <div className="grid gap-4 border-t pt-4 sm:grid-cols-2">
        {FIELDS.map((field) => (
          <SettingField
            key={field.key}
            label={field.label}
            htmlFor={`audit-${field.key}`}
            description={field.help}
          >
            <Input
              id={`audit-${field.key}`}
              type={field.type ?? 'text'}
              className={`font-mono text-sm ${SETTING_FIELD_WIDTH}`}
              placeholder={field.placeholder}
              disabled={locked}
              value={draft[field.key]}
              onChange={(event) => setDraft({ ...draft, [field.key]: event.target.value })}
            />
          </SettingField>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          onClick={() => onSave(toInput(draft, settings.enabled))}
          disabled={locked || !dirty || !intervalOk}
          pending={saving}
          pendingLabel="Saving…"
        >
          Save destination
        </Button>
        <Button
          variant="outline"
          onClick={onTest}
          disabled={dirty || !canEnable}
          pending={testing}
          pendingLabel="Testing…"
        >
          Test connection
        </Button>
        {dirty ? <SettingHelp>Save before testing.</SettingHelp> : null}
        {intervalOk ? null : <FieldError>The upload interval is 10 to 300 seconds.</FieldError>}
      </div>
      {testResult ? (
        <p role="status" className="text-sm" data-testid="audit-log-test-result">
          {testResult.ok
            ? `Connected${testResult.identity ? ` as ${testResult.identity.arn}` : ''}. A test object was written.`
            : `Test failed: ${testResult.message}`}
        </p>
      ) : null}
      <ConfirmDialog
        open={confirmOff}
        onOpenChange={setConfirmOff}
        title="Turn off the audit log?"
        description="Agent tool calls will stop being recorded, and records not yet delivered will be deleted from this computer. We try once to send a record saying the log was turned off, then delete what has not been delivered."
        confirmText="Turn off"
        pendingText="Turning off…"
        variant="destructive"
        isPending={saving}
        onConfirm={() => onSave(toInput(saved, false), () => setConfirmOff(false))}
      />
    </>
  );
}

export function AuditLogView({ query, status, ...form }: AuditLogViewProps) {
  return (
    <SettingsSection
      title="Audit log"
      icon={<ClipboardTextIcon className="size-5" />}
      description="Record every tool call an agent makes, in every session, and stream the records to an S3 bucket for review."
      query={query}
      errorTitle="Couldn't load the audit log settings"
    >
      {(config) => (
        <>
          {/* Keyed by what was saved, so a change made elsewhere replaces a stale draft. */}
          <DestinationForm key={JSON.stringify(config.settings)} config={config} {...form} />
          {status ? (
            <div className="border-t pt-4">
              <AuditLogStatus status={status} />
            </div>
          ) : null}
          <div className="space-y-2 border-t pt-4">
            <SettingHelp>
              Records hold each command, its working directory, the session and its outcome.
              Commands and file paths can be sensitive, so use a private bucket. Tool output is
              never stored. File changes keep a path and a content hash, not the content. Delivery
              uses your AWS CLI login, so records stop uploading when it expires and resume when you
              sign in; they queue on this computer meanwhile, and agents are never paused.
            </SettingHelp>
            <SettingHelp>
              Give this login <code>s3:PutObject</code> on the prefix only, and turn on versioning
              and Object Lock on the bucket. The log shows calls, not their effects: it cannot see
              which AWS account a command ran against, and it cannot see inside a script an agent
              runs.
            </SettingHelp>
          </div>
        </>
      )}
    </SettingsSection>
  );
}

export function AuditLogSection() {
  const configQuery = useToolAuditConfig();
  const statusQuery = useToolAuditStatus();
  const update = useUpdateToolAudit();
  const test = useTestToolAuditConnection();
  // A connection test describes the settings it ran against; once they change it no longer applies.
  const [testedFor, setTestedFor] = useState<string | null>(null);
  const currentKey = JSON.stringify(configQuery.data?.settings ?? null);
  return (
    <AuditLogView
      query={configQuery}
      status={statusQuery.data}
      saving={update.isPending}
      onSave={(input, done) => {
        test.reset();
        setTestedFor(null);
        update.mutate(input, { onSuccess: done });
      }}
      testing={test.isPending}
      testResult={testedFor === currentKey ? test.data : undefined}
      onTest={() => {
        const key = currentKey;
        test.mutate(undefined, { onSuccess: () => setTestedFor(key) });
      }}
    />
  );
}
