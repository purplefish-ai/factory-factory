import { CheckCircleIcon } from '@phosphor-icons/react/dist/csr/CheckCircle';
import { MicrophoneIcon } from '@phosphor-icons/react/dist/csr/Microphone';
import type { QueryStateQuery } from '@/client/components/query-state';
import {
  SETTING_FIELD_WIDTH,
  SettingField,
  SettingRow,
  SettingSelect,
  SettingsSection,
  useSliderDraft,
} from '@/client/components/settings-section';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import {
  DEEPGRAM_FLUX_ENGLISH_VOICES,
  DEEPGRAM_TTS_SPEED_MAX,
  DEEPGRAM_TTS_SPEED_MIN,
  DEEPGRAM_TTS_SPEED_STEP,
} from '@/shared/deepgram-voices';
import {
  deriveAggressivenessLabel,
  VOICE_BARGE_IN_SUSTAINED_MS_MAX,
  VOICE_BARGE_IN_SUSTAINED_MS_MIN,
  VOICE_BARGE_IN_SUSTAINED_MS_STEP,
  VOICE_UTTERANCE_END_MS_MAX,
  VOICE_UTTERANCE_END_MS_MIN,
  VOICE_UTTERANCE_END_MS_STEP,
} from '@/shared/voice-vad';
import {
  type DeepgramKeyDraft,
  useDeepgramKeyDraft,
  useUpdateVoiceConfig,
  useVoiceConfig,
  type VoiceConfig,
  type VoiceConfigPatch,
} from './use-voice-config';

const VOICE_OPTIONS = DEEPGRAM_FLUX_ENGLISH_VOICES.map((voice) => ({
  value: voice.model,
  label: voice.description ? `${voice.name} — ${voice.description}` : voice.name,
}));

interface VoiceSliderProps {
  id: string;
  label: string;
  helpText?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  formatValue: (value: number) => string;
  disabled: boolean;
  saving: boolean;
  onCommit: (value: number) => void;
}

/** A saved slider: shows its value while dragging and saves on release. */
function VoiceSlider({
  id,
  label,
  helpText,
  value,
  min,
  max,
  step,
  formatValue,
  disabled,
  saving,
  onCommit,
}: VoiceSliderProps) {
  const { shown, onValueChange, onValueCommit } = useSliderDraft(value, onCommit);
  return (
    <SettingField
      label={label}
      htmlFor={id}
      saving={saving}
      labelAccessory={
        <span className="text-xs text-muted-foreground font-mono">{formatValue(shown)}</span>
      }
      description={helpText}
    >
      <Slider
        id={id}
        className={SETTING_FIELD_WIDTH}
        value={[shown]}
        onValueChange={onValueChange}
        onValueCommit={onValueCommit}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
      />
    </SettingField>
  );
}

interface DeepgramApiKeyFieldProps {
  apiKey: string;
  onApiKeyChange: (value: string) => void;
  validated: boolean;
  hasStoredKey: boolean;
  validating: boolean;
  saving: boolean;
  onValidate: () => void;
  onSave: () => void;
}

/** Split out of VoiceModeSection so its validity-badge/button-label branching doesn't count against that component's own complexity budget. */
function DeepgramApiKeyField({
  apiKey,
  onApiKeyChange,
  validated,
  hasStoredKey,
  validating,
  saving,
  onValidate,
  onSave,
}: DeepgramApiKeyFieldProps) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div className="w-full min-w-0 space-y-1.5 sm:w-auto">
        <div className="flex items-center gap-2">
          <Label htmlFor="deepgram-api-key">Deepgram API Key</Label>
          {validated && (
            <span className="flex items-center gap-1 text-xs text-success">
              <CheckCircleIcon className="w-3 h-3" />
              Valid
            </span>
          )}
        </div>
        <Input
          id="deepgram-api-key"
          type="password"
          value={apiKey}
          onChange={(e) => onApiKeyChange(e.target.value)}
          placeholder={hasStoredKey ? '••••••••••••••••••••' : 'Enter your Deepgram API key'}
          className={`font-mono text-sm ${SETTING_FIELD_WIDTH}`}
        />
      </div>
      <Button
        variant="outline"
        onClick={onValidate}
        pending={validating}
        pendingLabel="Validating…"
        disabled={!apiKey}
      >
        Validate
      </Button>
      {validated && (
        <Button onClick={onSave} pending={saving} pendingLabel="Saving…">
          Save
        </Button>
      )}
    </div>
  );
}

interface VoiceModeViewProps {
  query: QueryStateQuery<VoiceConfig>;
  /** Whether a change to this setting is being saved. */
  isSaving: (field: Extract<keyof VoiceConfigPatch, string>) => boolean;
  onUpdate: (patch: VoiceConfigPatch) => void;
  keyDraft: Omit<DeepgramKeyDraft, 'reset'>;
  /** Saves the validated key in the draft. */
  onSaveKey: () => void;
}

export function VoiceModeView({
  query,
  isSaving,
  onUpdate,
  keyDraft,
  onSaveKey,
}: VoiceModeViewProps) {
  return (
    <SettingsSection
      title="Voice mode"
      icon={<MicrophoneIcon className="w-5 h-5" />}
      description="Talk to Claude/Codex sessions by voice using your own Deepgram API key for speech-to-text and text-to-speech."
      query={query}
      errorTitle="Couldn't load voice settings"
    >
      {(config) => (
        <>
          <SettingRow
            label="Enable voice mode"
            htmlFor="voice-mode-enabled"
            description={
              config.hasApiKey ? 'Available in workspace chat' : 'Requires a Deepgram API key below'
            }
            saving={isSaving('enabled')}
          >
            <Switch
              id="voice-mode-enabled"
              checked={config.enabled}
              onCheckedChange={(checked) => onUpdate({ enabled: checked })}
              disabled={!config.hasApiKey}
            />
          </SettingRow>

          <DeepgramApiKeyField
            apiKey={keyDraft.apiKey}
            onApiKeyChange={keyDraft.onApiKeyChange}
            validated={keyDraft.validated}
            hasStoredKey={config.hasApiKey}
            validating={keyDraft.validating}
            saving={isSaving('apiKey')}
            onValidate={keyDraft.onValidate}
            onSave={onSaveKey}
          />

          <p className="text-xs text-muted-foreground">
            Create an API key at{' '}
            <a
              href="https://console.deepgram.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="underline"
            >
              console.deepgram.com
            </a>
          </p>

          <div className="border-t pt-4 space-y-4">
            <SettingSelect
              id="voice-model"
              label="Voice"
              description="Deepgram Flux TTS English voices"
              saving={isSaving('ttsModel')}
              value={config.ttsModel}
              options={VOICE_OPTIONS}
              onValueChange={(ttsModel) => onUpdate({ ttsModel })}
              disabled={!config.hasApiKey}
              triggerClassName={SETTING_FIELD_WIDTH}
            />

            <VoiceSlider
              id="voice-speed"
              label="Speed"
              value={config.ttsSpeed}
              min={DEEPGRAM_TTS_SPEED_MIN}
              max={DEEPGRAM_TTS_SPEED_MAX}
              step={DEEPGRAM_TTS_SPEED_STEP}
              formatValue={(value) => `${value.toFixed(2)}x`}
              disabled={!config.hasApiKey}
              saving={isSaving('ttsSpeed')}
              onCommit={(ttsSpeed) => onUpdate({ ttsSpeed })}
            />

            <VoiceSlider
              id="voice-utterance-end"
              label="Stop-speaking sensitivity"
              helpText="How long a pause before voice mode decides you've finished talking."
              value={config.utteranceEndMs}
              min={VOICE_UTTERANCE_END_MS_MIN}
              max={VOICE_UTTERANCE_END_MS_MAX}
              step={VOICE_UTTERANCE_END_MS_STEP}
              formatValue={(value) =>
                `${(value / 1000).toFixed(2)}s · ${deriveAggressivenessLabel(value, VOICE_UTTERANCE_END_MS_MIN, VOICE_UTTERANCE_END_MS_MAX)}`
              }
              disabled={!config.hasApiKey}
              saving={isSaving('utteranceEndMs')}
              onCommit={(utteranceEndMs) => onUpdate({ utteranceEndMs })}
            />

            <VoiceSlider
              id="voice-barge-in"
              label="Barge-in sensitivity"
              helpText="How quickly voice mode notices you've started talking over its spoken reply and stops to listen."
              value={config.bargeInSustainedMs}
              min={VOICE_BARGE_IN_SUSTAINED_MS_MIN}
              max={VOICE_BARGE_IN_SUSTAINED_MS_MAX}
              step={VOICE_BARGE_IN_SUSTAINED_MS_STEP}
              formatValue={(value) =>
                `${value}ms · ${deriveAggressivenessLabel(value, VOICE_BARGE_IN_SUSTAINED_MS_MIN, VOICE_BARGE_IN_SUSTAINED_MS_MAX)}`
              }
              disabled={!config.hasApiKey}
              saving={isSaving('bargeInSustainedMs')}
              onCommit={(bargeInSustainedMs) => onUpdate({ bargeInSustainedMs })}
            />
          </div>
        </>
      )}
    </SettingsSection>
  );
}

export function VoiceModeSection() {
  const configQuery = useVoiceConfig();
  const updateConfig = useUpdateVoiceConfig();
  const keyDraft = useDeepgramKeyDraft();
  return (
    <VoiceModeView
      query={configQuery}
      isSaving={updateConfig.isSaving}
      onUpdate={(patch) => updateConfig.mutate(patch)}
      keyDraft={keyDraft}
      onSaveKey={() => {
        if (keyDraft.apiKey && keyDraft.validated) {
          // Cleared only on success — clearing eagerly would force re-entering
          // and re-validating the key after a failed save, even though the
          // validated text the user already typed is still sitting right there.
          updateConfig.mutate({ apiKey: keyDraft.apiKey }, { onSuccess: keyDraft.reset });
        }
      }}
    />
  );
}
