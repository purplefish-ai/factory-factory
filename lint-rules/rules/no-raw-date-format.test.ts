import { describeRuleFixtures } from '../testing/rule-fixtures';

describeRuleFixtures('no-raw-date-format', {
  rejected: [
    'export const label = new Date(value).toLocaleString();',
    'export const label = (new Date(value)).toLocaleString(undefined, { month: "short" });',
    'const date = new Date(value);\nexport const label = date.toLocaleString();',
    'export const label = date.toLocaleDateString();',
    'export const label = createdAt.toLocaleTimeString("en-US");',
    'export const label = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).format(date);',
    'export const label = Intl.DateTimeFormat().format(date);',
    'export const label = new Intl.RelativeTimeFormat("en").format(-1, "day");',
    'import { formatDistanceToNow } from "date-fns";',
    'import { formatDistanceToNowStrict as ago } from "date-fns";',
    'import { format } from "date-fns/format";',
    'import lightFormat from "date-fns/lightFormat";',
    'import * as dateFns from "date-fns";\nexport const label = dateFns.format(date, "PPP");',
  ],
  accepted: [
    // Numbers keep locale grouping, time zones are read without formatting,
    // and date-fns date math, machine formats and durations have no shared
    // equivalent.
    'export const label = count.toLocaleString();',
    'const total = 3;\nexport const label = total.toLocaleString();',
    'export const label = (durationMs / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 });',
    'export const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;',
    'export const timeZone = (Intl.DateTimeFormat()).resolvedOptions().timeZone;',
    'export const iso = new Date(value).toISOString();',
    'import { addDays, formatDuration, formatISO, isSameDay } from "date-fns";',
    'import * as dateFns from "date-fns";\nexport const next = dateFns.addDays(date, 1);',
    'export const names = new Intl.ListFormat(undefined, { type: "conjunction" }).format(items);',
  ],
});
