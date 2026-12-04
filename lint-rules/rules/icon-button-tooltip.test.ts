import { describeRuleFixtures } from '../testing/rule-fixtures';

describeRuleFixtures('icon-button-tooltip', {
  rejected: [
    'const x = <Tooltip><TooltipTrigger asChild><Button size="icon" aria-label="Close"><XIcon /></Button></TooltipTrigger><TooltipContent>Close</TooltipContent></Tooltip>;',
    'const x = <TooltipTrigger asChild><DropdownMenuTrigger asChild><Button size="icon-xs" aria-label="More"><DotsIcon /></Button></DropdownMenuTrigger></TooltipTrigger>;',
    'const x = <Button size="icon-sm" title="Close"><XIcon /></Button>;',
    'const x = <TooltipTrigger asChild><Button size="icon" title="Close"><XIcon /></Button></TooltipTrigger>;',
    // A raw icon-only button: no Button focus style and no tooltip.
    'const x = <button type="button" aria-label="Delete" className="rounded-full"><XIcon className="size-3" /></button>;',
    'const x = <button title="Close"><Toolkit.CloseIcon /></button>;',
    // Wrapped icons and a screen-reader-only name still show only an icon.
    'const x = <button type="button" aria-label="Delete"><span><XIcon /></span></button>;',
    'const x = <button type="button"><XIcon aria-hidden="true" /><span className="sr-only">Close</span></button>;',
    'const x = <button type="button" aria-label="Close"><Icons.Close /></button>;',
    // Every branch renders an icon.
    'const x = <button type="button" aria-label="Toggle">{open ? <MinusIcon /> : <PlusIcon />}</button>;',
  ],
  accepted: [
    'const x = <IconButton label="Close" size="icon-xs"><XIcon /></IconButton>;',
    'const x = <Tooltip><TooltipTrigger asChild><Button size="sm">Archive</Button></TooltipTrigger></Tooltip>;',
    'const x = <Button size="sm" title="Archive every workspace">Archive</Button>;',
    // Raw buttons with visible text, an image or other expressions are rows and hit targets.
    'const x = <button type="button"><XIcon aria-hidden="true" /> Remove</button>;',
    'const x = <button type="button" aria-label="Delete"><span><XIcon /></span>Remove</button>;',
    'const x = <button type="button" aria-label="Open screenshot"><img alt="" src="a.png" /></button>;',
    'const x = <button type="button" aria-label="Toggle">{open ? <MinusIcon /> : label}</button>;',
    // An aria-hidden sr-only span is no name, so this unnamed button is not reported here.
    'const x = <button type="button"><XIcon /><span className="sr-only" aria-hidden>Close</span></button>;',
  ],
});
