// lib/rag/page-text.test.ts
import { describe, expect, it } from 'vitest';
import { pageTextWithLabelsInPlace, type PageTextItem } from './page-text';

const item = (str: string, x: number, y: number, width = 200, hasEOL = true): PageTextItem => ({
  str,
  x,
  y,
  width,
  hasEOL,
});

describe('pageTextWithLabelsInPlace', () => {
  it('moves a margin room label stored out of order to the start of its own line', () => {
    // As on Palace of the Silver Princess page 12: "7." is stored before Room 6's text.
    const items = [
      item('7.', 316, 601, 8, false),
      item('6.', 30, 450, 8, false),
      item(' ', 38, 450, 2, false),
      item('Many dusty, musty, smelly bedrolls provide the', 74, 449),
      item('If the party decides to search this room, roll for a wandering', 332, 688),
      item('This room contains the remains of bunks, bed-', 356, 601),
    ];
    const text = pageTextWithLabelsInPlace(items);
    expect(text).toBe(
      '6. Many dusty, musty, smelly bedrolls provide the\n' +
        'If the party decides to search this room, roll for a wandering\n' +
        '7. This room contains the remains of bunks, bed-\n'
    );
  });

  it('leaves labels already in place, and numbers with no line beside them, alone', () => {
    const items = [
      item('1.', 30, 500, 8, false),
      item(' ', 38, 500, 2, false),
      item('A small room.', 50, 500),
      item('7', 170, 527, 5, true), // a number on a map or table, nothing beside it
    ];
    expect(pageTextWithLabelsInPlace(items)).toBe('1. A small room.\n7\n');
  });

  it('matches plain extraction when there are no labels', () => {
    const items = [item('First line', 30, 600), item('Second line', 30, 588)];
    expect(pageTextWithLabelsInPlace(items)).toBe('First line\nSecond line\n');
  });
});
