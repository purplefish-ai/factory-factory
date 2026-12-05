import { describeRuleFixtures } from '../testing/rule-fixtures';

describeRuleFixtures('focus-ring', {
  rejected: [
    'const c = "rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";',
    'const x = <a className="hover:underline focus-visible:outline-ring" />;',
    // A stacked variant still hand-rolls the ring.
    'const c = "after:absolute after:inset-0 outline-none focus-visible:after:ring-2";',
    // The shadcn half-opacity ring.
    'const c = "focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";',
    'const c = "focus:ring-2 focus:ring-ring focus:ring-offset-2";',
    'const c = "focus-visible:ring-4 focus-visible:outline-hidden";',
    'const c = "focus-visible:ring ring-ring";',
    'const c = "focus-visible:ring-[.5rem]";',
    // Arbitrary and named-group variants.
    'const c = "focus-visible:[&>svg]:ring-2";',
    'const c = "focus-visible:group-data-[state=open]/row:outline-2";',
    // Every outline utility: styles, colors, offsets and arbitrary values.
    'const c = "focus-visible:outline-dashed";',
    'const c = "focus-visible:outline-ring/50";',
    'const c = "focus-visible:outline-offset-2";',
    'const c = "focus-visible:outline-[3px]";',
    'const c = "focus:!outline-none";',
  ],
  accepted: [
    'const c = "focus-ring focus-visible:ring-inset";',
    'const c = "focus-ring focus-visible:ring-offset-2 ring-offset-background";',
    'const c = "after:absolute after:inset-0 after:rounded-xl focus-ring-stretched";',
    'const c = "focus-visible:ring-0 dark:focus-visible:ring-destructive/40";',
    'const c = "has-[[role=tab]:focus-visible]:ring-2 group-focus-visible:ring-2 focus-within:ring-2";',
    'const c = "focus:bg-accent focus:text-accent-foreground focus:ring-0";',
    'const c = "focus-visible:[&>svg]:text-foreground outline-hidden data-[highlighted]:bg-accent";',
  ],
});
