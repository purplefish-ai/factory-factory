import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import {
  appendSamples,
  createHistorySnapshot,
  historyDigest,
  normalizeShardSpeeds,
  parseHistory,
  validateReports,
} from './timings.ts';

// Usage: validate-reports.mjs <shard count>
const count = Number(process.argv[2]);
if (!Number.isInteger(count) || count < 1) {
  throw new Error(`Expected the shard count, got ${process.argv[2]}`);
}
const expected = Array.from({ length: count }, (_, index) => `timings-${index + 1}.json`);
const found = readdirSync('.vitest/results').filter((name) => /^timings-\d+\.json$/.test(name));
if (found.length !== count || expected.some((name) => !found.includes(name))) {
  throw new Error(`Expected timing reports ${expected.join(', ')}; found ${found.join(', ')}`);
}
const { shards, history } = validateReports(
  expected.map((name) => JSON.parse(readFileSync(`.vitest/results/${name}`, 'utf8'))),
  count
);

// Append to the snapshot every shard planned from. If it cannot be restored
// again, the next history starts from this run alone.
const historyPath = '.vitest/timings-history.json';
const raw = existsSync(historyPath) ? readFileSync(historyPath, 'utf8') : undefined;
const previous = historyDigest(raw) === history ? parseHistory(raw ?? '') : {};
if (history !== 'none' && raw === undefined) {
  process.stdout.write('Planned duration history is unavailable; recording this run only\n');
}
const { durations, speeds } = normalizeShardSpeeds(shards, previous);
writeFileSync(
  historyPath,
  JSON.stringify(createHistorySnapshot(appendSamples(previous, durations)))
);
process.stdout.write(
  `Validated ${count} shards: ${Object.keys(durations).length} unique test files\n` +
    `Recorded durations relative to shard runner speeds ${speeds.map((speed) => speed.toFixed(2)).join(', ')}\n`
);
