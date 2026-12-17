import { expect, it } from 'vitest';
import { scanFileCitations } from './codex-file-citations';

it('returns exact citation spans in source order', () => {
  const first =
    ':codex-file-citation{path="/repo/.tmp/performance pilot/Performance-Review.xlsx" artifact_kind="workbook" purpose="output"}';
  const second =
    "::codex-file-citation[codex-file-citation]{purpose=source path='C:\\work\\a}b.txt'}";
  const third = ':::codex-file-citation{path=src/app.ts}';
  const source = `📊 ${first} ${second}${third}.`;
  expect(
    scanFileCitations(source).map(({ start, end, path }) => [source.slice(start, end), path])
  ).toEqual([
    [first, '/repo/.tmp/performance pilot/Performance-Review.xlsx'],
    [second, 'C:\\work\\a}b.txt'],
    [third, 'src/app.ts'],
  ]);
});

it.each([
  '\\:codex-file-citation{path=a.txt}',
  '::::codex-file-citation{path=a.txt}',
  ':codex-file-citation{path=" "}',
  ':codex-file-citation{path=a path=b}',
  ':codex-file-citation{path="a\nb"}',
  ':codex-file-citation{path="a}',
  ':codex-file-citation[caption]{path=a}',
  ':codex-file-citation{path='.repeat(500),
  `:codex-file-citation{path=${'a'.repeat(4096)}}`,
])('leaves malformed input alone and resumes on the following line (#%#)', (bad) => {
  const source = `${bad}\n:codex-file-citation{path=b.txt}`;
  expect(scanFileCitations(source)).toEqual([
    { start: bad.length + 1, end: source.length, path: 'b.txt' },
  ]);
});

it.each([
  ['line_range_start=12 line_range_end=18 page_number=3', 'L12–18'],
  ['line_range_start=12 line_range_end=3', 'L12'],
  ['page_number="4"', 'p. 4'],
  ['sheet=Budget range=A1:D8', 'Budget!A1:D8'],
  ['line_range_start=0 page_number=-1', undefined],
])('formats %s', (metadata, location) => {
  const source = `:codex-file-citation{path="a\\"b.txt" ${metadata}}`;
  expect(scanFileCitations(source)).toEqual([
    { start: 0, end: source.length, path: 'a"b.txt', location },
  ]);
});
