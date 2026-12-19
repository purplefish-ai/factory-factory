import { describe, expect, it } from 'vitest';
import { highlightSearchText } from './search-highlight';

describe('search match highlighting', () => {
  it('preserves decomposed display text and surrounding graphemes', () => {
    const text = 'Open E\u0301clair 👍🏽 now';
    const parts = highlightSearchText(text, 'éclair');
    expect(parts.map((part) => part.text).join('')).toBe(text);
    expect(parts.filter((part) => part.matched).map((part) => part.text)).toEqual(['E\u0301clair']);
  });
});

it('matches literal ASCII words longest first and preserves original offsets', () => {
  expect(highlightSearchText('A+B (a+b) a', 'a a+b')).toEqual([
    { start: 0, text: 'A+B', matched: true },
    { start: 3, text: ' (', matched: false },
    { start: 5, text: 'a+b', matched: true },
    { start: 8, text: ') ', matched: false },
    { start: 10, text: 'a', matched: true },
  ]);
});

it('maps successive hits back to whole graphemes even when two hits share one emoji', () => {
  const text = '👍🏽 e\u0301👍🏽é';
  expect(highlightSearchText(text, '👍 🏽 é')).toEqual([
    { start: 0, text: '👍🏽', matched: true },
    { start: 4, text: ' ', matched: false },
    { start: 5, text: 'e\u0301', matched: true },
    { start: 7, text: '👍🏽', matched: true },
    { start: 11, text: 'é', matched: true },
  ]);
});
