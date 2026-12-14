import { SortDescendingIcon } from '@phosphor-icons/react/dist/csr/SortDescending';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { WaitingSortOrder } from './board-view';

export function WaitingSortMenu({
  value,
  onChange,
}: {
  value: WaitingSortOrder;
  onChange: (order: WaitingSortOrder) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-compact" aria-label="Needs attention sort order">
          <SortDescendingIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Sort by</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(order) => {
            if (order === 'attention' || order === 'latest-message' || order === 'created') {
              onChange(order);
            }
          }}
        >
          <DropdownMenuRadioItem value="attention">Oldest first</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="latest-message">Latest message</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="created">Created</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
