import {
  ProviderAccountPicker,
  type ProviderAccountPickerProps,
} from '@/client/components/provider-account-picker';

export type CodexAccountPickerProps = ProviderAccountPickerProps;

export function CodexAccountPicker(props: CodexAccountPickerProps) {
  return (
    <ProviderAccountPicker
      {...props}
      providerLabel="Codex"
      signInHint="Sign in from Settings"
      nativeSignInHint="Run ff codex login in your terminal"
    />
  );
}
