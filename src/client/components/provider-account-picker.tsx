import { UserCircleIcon } from '@phosphor-icons/react/dist/csr/UserCircle';
import { ComposerMenuTrigger } from '@/client/components/composer-menu-trigger';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export interface ProviderAccountPickerProps {
  accounts: readonly {
    id: string;
    label: string;
    authenticated: boolean;
    enabled: boolean;
    kind?: 'NATIVE_DEFAULT' | 'MANAGED';
  }[];
  value?: string;
  disabled?: boolean;
  onChange: (id: string | undefined) => void;
}

const AUTO = '__auto__';
export function ProviderAccountPicker({
  providerLabel,
  signInHint,
  nativeSignInHint = signInHint,
  accounts,
  value,
  disabled,
  onChange,
}: ProviderAccountPickerProps & {
  providerLabel: string;
  signInHint: string;
  nativeSignInHint?: string;
}) {
  const label = value
    ? (accounts.find((account) => account.id === value)?.label ?? 'Saved account')
    : 'Auto';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <ComposerMenuTrigger
          disabled={disabled}
          className="max-w-32 shrink-0"
          aria-label={`${providerLabel} account: ${label}`}
          icon={<UserCircleIcon aria-hidden="true" />}
        >
          {label}
        </ComposerMenuTrigger>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>{providerLabel} account</DropdownMenuLabel>
        <p className="px-2 py-1 text-xs text-muted-foreground">
          Auto chooses an available account for this new chat.
        </p>
        <DropdownMenuRadioGroup
          value={value ?? AUTO}
          onValueChange={(id) => onChange(id === AUTO ? undefined : id)}
        >
          <DropdownMenuRadioItem value={AUTO}>Auto</DropdownMenuRadioItem>
          {accounts.map((account) => (
            <DropdownMenuRadioItem
              key={account.id}
              value={account.id}
              disabled={!account.authenticated}
              title={
                account.authenticated
                  ? account.enabled
                    ? 'Included in Auto'
                    : 'Manual selection only'
                  : account.kind === 'NATIVE_DEFAULT'
                    ? nativeSignInHint
                    : signInHint
              }
            >
              {account.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
