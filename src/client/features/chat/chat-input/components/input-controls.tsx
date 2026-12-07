import { BrainIcon } from '@phosphor-icons/react/dist/csr/Brain';
import { ClipboardIcon } from '@phosphor-icons/react/dist/csr/Clipboard';
import { ImageIcon } from '@phosphor-icons/react/dist/csr/Image';
import { MapTrifoldIcon } from '@phosphor-icons/react/dist/csr/MapTrifold';
import { PaperPlaneTiltIcon } from '@phosphor-icons/react/dist/csr/PaperPlaneTilt';
import { SlidersHorizontalIcon } from '@phosphor-icons/react/dist/csr/SlidersHorizontal';
import { SquareIcon } from '@phosphor-icons/react/dist/csr/Square';
import { memo, useMemo, useRef, useState } from 'react';
import { getConfigPresentation } from '@/client/components/acp-config-presentation';
import { AcpConfigSelector } from '@/client/components/acp-config-selector';
import { IconButton } from '@/client/components/icon-button';
import {
  getRuntimeControlVisibility,
  supportsImageAttachments,
} from '@/client/features/chat/chat-input/runtime-control-visibility';
import type { AcpConfigOption } from '@/client/features/chat/reducer';
import { AttachmentPreview } from '@/client/features/composer';
import { ProviderModelPicker } from '@/client/features/session-selection';
import { ShortcutKeys } from '@/client/features/shortcuts';
import { formatShortcut } from '@/client/lib/keyboard-shortcuts';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { Spinner } from '@/components/ui/spinner';
import { useIsMobile } from '@/hooks/use-mobile';
import type { ChatSettings, MessageAttachment } from '@/lib/chat-protocol';
import {
  type ChatBarCapabilities,
  type ChatModelOption,
  hasResolvedChatBarCapabilities,
} from '@/shared/chat-capabilities';
import { ModelSelector } from './model-selector';
import { QuickActionsDropdown } from './quick-actions-dropdown';
import { SettingsToggle } from './settings-toggle';

export const AttachmentSection = memo(function AttachmentSection({
  attachments,
  onRemove,
}: {
  attachments: MessageAttachment[];
  onRemove: (id: string) => void;
}) {
  if (attachments.length === 0) {
    return null;
  }

  return (
    <div className="shrink-0 px-3 pt-2 pb-1">
      <AttachmentPreview attachments={attachments} onRemove={onRemove} />
    </div>
  );
});

const FileUploadButton = memo(function FileUploadButton({
  fileInputRef,
  onFileSelect,
  onPasteImage,
  pasteInputRef,
  supportedImageTypes,
  disabled,
}: {
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onFileSelect: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onPasteImage?: () => Promise<void>;
  pasteInputRef?: React.RefObject<HTMLTextAreaElement | null>;
  supportedImageTypes: readonly string[];
  disabled: boolean;
}) {
  const pasteSelected = useRef(false);
  const openFilePicker = () => fileInputRef.current?.click();
  const uploadLabel = (
    <span className="flex items-center gap-2">
      Upload image
      <ShortcutKeys id="composer.attachImage" />
    </span>
  );
  return (
    <>
      {onPasteImage ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton
              label="Image attachments"
              size="icon-xs"
              disabled={disabled}
              tooltipSide="top"
              tooltip={uploadLabel}
            >
              <ImageIcon />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="top"
            align="start"
            onCloseAutoFocus={(event) => {
              if (!pasteSelected.current) {
                return;
              }
              pasteSelected.current = false;
              const input = pasteInputRef?.current;
              if (input && !input.disabled) {
                event.preventDefault();
                input.focus({ preventScroll: true });
              }
            }}
          >
            <DropdownMenuItem onSelect={openFilePicker}>
              <ImageIcon />
              {uploadLabel}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                pasteSelected.current = true;
                void onPasteImage();
              }}
            >
              <ClipboardIcon />
              Paste image
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <IconButton
          label="Upload image"
          size="icon-xs"
          onClick={openFilePicker}
          disabled={disabled}
          tooltipSide="top"
          tooltip={uploadLabel}
        >
          <ImageIcon />
        </IconButton>
      )}
      <input
        ref={fileInputRef}
        type="file"
        accept={supportedImageTypes.join(',')}
        multiple
        onChange={onFileSelect}
        className="hidden"
        aria-label="File upload input"
      />
    </>
  );
});

export interface LeftControlsProps {
  settings?: ChatSettings;
  capabilities?: ChatBarCapabilities;
  capabilitiesLoaded?: boolean;
  onModelChange: (model: string) => void;
  onReasoningChange: (effort: string) => void;
  onThinkingChange: (enabled: boolean) => void;
  onPlanModeChange: (enabled: boolean) => void;
  running: boolean;
  stopping?: boolean;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onFileSelect: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onPasteImage?: () => Promise<void>;
  pasteInputRef?: React.RefObject<HTMLTextAreaElement | null>;
  supportedImageTypes: readonly string[];
  disabled: boolean;
  onQuickAction: (action: string) => void;
  /** Lets quick actions start a new chat; omit where only this chat applies. */
  onRunQuickActionInNewChat?: (name: string, prompt: string) => void;
  newChatUnavailableReason?: string | null;
  quickActionsOpen: boolean;
  onQuickActionsOpenChange: (open: boolean) => void;
  acpConfigOptions?: AcpConfigOption[] | null;
  onSetConfigOption?: (configId: string, value: string) => void;
}

type RuntimeControlsInput = Pick<
  LeftControlsProps,
  | 'capabilities'
  | 'capabilitiesLoaded'
  | 'settings'
  | 'acpConfigOptions'
  | 'onSetConfigOption'
  | 'onModelChange'
>;

function getRuntimeControls(props: RuntimeControlsInput) {
  const { capabilities, settings, onSetConfigOption } = props;
  const { modelOption, nativeOptions, showReasoning, showThinking, showPlanning } =
    getRuntimeControlVisibility(props);
  const modelOptions: ChatModelOption[] = modelOption
    ? modelOption.options.flatMap((entry) =>
        'group' in entry
          ? entry.options.map((option) => ({ value: option.value, label: option.name }))
          : [{ value: entry.value, label: entry.name }]
      )
    : (capabilities?.model.options ?? []);
  const loaded = props.capabilitiesLoaded ?? hasResolvedChatBarCapabilities(capabilities);
  const loading = !loaded;
  const model =
    settings?.selectedModel ?? modelOption?.currentValue ?? capabilities?.model.selected;
  return {
    nativeOptions,
    modelOptions,
    model,
    updating: Boolean(modelOption && model !== modelOption.currentValue),
    provider: loaded ? (capabilities?.provider ?? null) : null,
    loading,
    modelEditable: modelOption ? Boolean(onSetConfigOption) : capabilities?.model.enabled === true,
    onModelChange:
      modelOption && onSetConfigOption
        ? (value: string) => onSetConfigOption(modelOption.id, value)
        : props.onModelChange,
    showReasoning,
    showThinking,
    showPlanning,
  };
}

type RuntimeControls = ReturnType<typeof getRuntimeControls>;

/** Recomputes the controls only when their inputs change, so memoized children can skip renders. */
function useRuntimeControls({
  capabilities,
  capabilitiesLoaded,
  settings,
  acpConfigOptions,
  onSetConfigOption,
  onModelChange,
}: RuntimeControlsInput): RuntimeControls {
  return useMemo(
    () =>
      getRuntimeControls({
        capabilities,
        capabilitiesLoaded,
        settings,
        acpConfigOptions,
        onSetConfigOption,
        onModelChange,
      }),
    [capabilities, capabilitiesLoaded, settings, acpConfigOptions, onSetConfigOption, onModelChange]
  );
}

/** Passed as individual props so the memoized options skip renders that change none of them. */
interface RuntimeOptionsProps extends Pick<
  LeftControlsProps,
  | 'capabilities'
  | 'settings'
  | 'onSetConfigOption'
  | 'onReasoningChange'
  | 'onThinkingChange'
  | 'onPlanModeChange'
> {
  controls: RuntimeControls;
  disabled?: boolean;
}

const RuntimeOptions = memo(function RuntimeOptions({
  controls,
  capabilities,
  settings,
  onSetConfigOption,
  onReasoningChange,
  onThinkingChange,
  onPlanModeChange,
  disabled,
  mobile = false,
}: RuntimeOptionsProps & { mobile?: boolean }) {
  const row = (label: string, control: React.ReactNode) =>
    mobile ? (
      <div className="flex items-center justify-between gap-2 rounded-md border p-2">
        <span className="text-sm text-muted-foreground">{label}</span>
        {control}
      </div>
    ) : (
      control
    );
  return (
    <>
      {controls.nativeOptions.map((option) => (
        <div key={option.id}>
          {onSetConfigOption &&
            row(
              getConfigPresentation(option).label,
              <AcpConfigSelector
                configOption={option}
                onSelect={onSetConfigOption}
                disabled={disabled}
                compact={!mobile}
              />
            )}
        </div>
      ))}
      {controls.showReasoning &&
        row(
          'Reasoning',
          <ModelSelector
            selectedModel={settings?.reasoningEffort ?? capabilities?.reasoning.selected ?? ''}
            options={capabilities?.reasoning.options ?? []}
            onChange={onReasoningChange}
            disabled={disabled}
          />
        )}
      {controls.showThinking &&
        row(
          'Extended thinking',
          <SettingsToggle
            pressed={settings?.thinkingEnabled ?? false}
            onPressedChange={onThinkingChange}
            disabled={disabled}
            icon={BrainIcon}
            label="Extended thinking mode"
            ariaLabel="Toggle thinking mode"
            shortcutId="composer.toggleThinking"
          />
        )}
      {controls.showPlanning &&
        row(
          'Planning mode',
          <SettingsToggle
            pressed={settings?.planModeEnabled ?? false}
            onPressedChange={onPlanModeChange}
            disabled={disabled}
            icon={MapTrifoldIcon}
            label="Planning mode"
            ariaLabel="Toggle planning mode"
            shortcutId="composer.togglePlanMode"
          />
        )}
    </>
  );
});

const MobileSettingsSheet = memo(function MobileSettingsSheet(props: RuntimeOptionsProps) {
  const { controls } = props;
  const [open, setOpen] = useState(false);
  if (
    !(
      controls.nativeOptions.length ||
      controls.showReasoning ||
      controls.showThinking ||
      controls.showPlanning
    )
  ) {
    return null;
  }
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          className="shrink-0 text-muted-foreground hover:text-foreground"
          aria-label="Open chat options"
          data-testid="chat-options-trigger"
        >
          <SlidersHorizontalIcon />
          <span className="@max-sm/composer:sr-only">Options</span>
        </Button>
      </SheetTrigger>
      <SheetContent
        side="bottom"
        className="max-h-[80dvh] overflow-y-auto"
        data-testid="chat-options-sheet"
      >
        <SheetHeader>
          <SheetTitle>Chat options</SheetTitle>
          <SheetDescription>
            Changes can take effect during this turn or when the next turn starts.
          </SheetDescription>
        </SheetHeader>
        <div className="space-y-3 py-4">
          <RuntimeOptions {...props} mobile />
        </div>
      </SheetContent>
    </Sheet>
  );
});

function getModelDisabledReason(props: LeftControlsProps, controls: RuntimeControls) {
  if (props.stopping) {
    return 'Wait for the agent to stop before changing models';
  }
  if (props.disabled) {
    return 'Model selection is unavailable while the session is disconnected or starting';
  }
  if (controls.loading) {
    return 'Loading model options';
  }
  if (!controls.modelEditable) {
    return 'This session does not support model changes';
  }
  return undefined;
}

export const LeftControls = memo(function LeftControls(props: LeftControlsProps) {
  const isMobile = useIsMobile();
  const controls = useRuntimeControls(props);
  const disabledReason = getModelDisabledReason(props, controls);
  const runtimeOptions: RuntimeOptionsProps = {
    controls,
    capabilities: props.capabilities,
    settings: props.settings,
    onSetConfigOption: props.onSetConfigOption,
    onReasoningChange: props.onReasoningChange,
    onThinkingChange: props.onThinkingChange,
    onPlanModeChange: props.onPlanModeChange,
    disabled: props.disabled || props.stopping,
  };
  const showAttachments = supportsImageAttachments(props.capabilities);

  return (
    <div className="flex min-w-0 flex-1 basis-auto items-center gap-1 pr-1">
      <ProviderModelPicker
        provider={controls.provider}
        model={controls.model}
        models={controls.modelOptions}
        onModelChange={controls.onModelChange}
        loading={controls.loading}
        updating={!controls.loading && controls.updating}
        disabled={Boolean(props.disabled || props.stopping || !controls.modelEditable)}
        disabledReason={disabledReason}
      />
      {isMobile ? (
        <MobileSettingsSheet {...runtimeOptions} />
      ) : (
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto scrollbar-hide">
          <RuntimeOptions {...runtimeOptions} />
        </div>
      )}
      {showAttachments && (
        <FileUploadButton
          fileInputRef={props.fileInputRef}
          onFileSelect={props.onFileSelect}
          onPasteImage={props.onPasteImage}
          pasteInputRef={props.pasteInputRef}
          supportedImageTypes={props.supportedImageTypes}
          disabled={props.disabled}
        />
      )}
      <QuickActionsDropdown
        onRunInThisChat={props.onQuickAction}
        thisChatDisabled={props.disabled}
        onRunInNewChat={props.onRunQuickActionInNewChat}
        newChatUnavailableReason={props.newChatUnavailableReason}
        open={props.quickActionsOpen}
        onOpenChange={props.onQuickActionsOpenChange}
      />
    </div>
  );
});

export const RightControls = memo(function RightControls({
  pendingMessageCount,
  hasDraft,
  running,
  promptInFlight = running,
  stopping,
  onStop,
  onSendClick,
  disabled,
  inputRef,
  children,
}: {
  children?: React.ReactNode;
  pendingMessageCount: number;
  hasDraft: boolean;
  running: boolean;
  promptInFlight?: boolean;
  stopping: boolean;
  onStop?: () => void;
  onSendClick: (ref: React.RefObject<HTMLTextAreaElement | null>) => void;
  disabled: boolean;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const showStop = !hasDraft && (stopping || (running && Boolean(onStop)));
  const sendLabel = promptInFlight ? 'Queue message' : 'Send message';

  return (
    <div className="ml-auto flex shrink-0 items-center gap-1">
      {children}
      {pendingMessageCount > 0 && (
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <Spinner aria-hidden="true" className="size-3" />
          <span className="@max-sm/composer:sr-only">Sending…</span>
        </div>
      )}
      <IconButton
        type="button"
        label={showStop ? 'Stop agent' : sendLabel}
        tooltip={showStop ? `Stop agent (${formatShortcut('composer.stop')})` : sendLabel}
        tooltipWhileDisabled
        onClick={showStop ? onStop : () => onSendClick(inputRef)}
        pending={showStop && stopping}
        pendingLabel="Stopping…"
        disabled={!showStop && disabled}
        size="icon-compact"
        variant="default"
      >
        {showStop ? <SquareIcon weight="fill" /> : <PaperPlaneTiltIcon />}
      </IconButton>
    </div>
  );
});
