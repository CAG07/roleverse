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

describe('pageTextWithLabelsInPlace leaves numbers stored with their line alone', () => {
  it('keeps table cells, contents page numbers and per-digit keys in place', () => {
    // A table row whose last cell sits level with the other column's prose.
    const table = [
      item('1 Goblin', 30, 600, 60, false),
      item('2-8', 200, 600, 15, true),
      item('Due to the width of the corridor', 230, 600),
    ];
    expect(pageTextWithLabelsInPlace(table)).toBe(
      '1 Goblin2-8\nDue to the width of the corridor\n'
    );
    // A key split into one item per digit.
    const digits = [
      item('1', 30, 500, 5, false),
      item('0', 35, 500, 5, false),
      item('.', 40, 500, 2, false),
      item(' The Gorevitch house', 45, 500),
    ];
    expect(pageTextWithLabelsInPlace(digits)).toBe('10. The Gorevitch house\n');
  });

  it('keeps the line break of a moved label that ended a line', () => {
    const items = [
      item('Last line of room 6.', 30, 640, 200, true),
      item('7.', 316, 601, 8, true),
      item('Room 6 text continues.', 30, 588),
      item('This room contains', 356, 601),
    ];
    expect(pageTextWithLabelsInPlace(items)).toBe(
      'Last line of room 6.\nRoom 6 text continues.\n7. This room contains\n'
    );
    // Stored mid-line (after text with no break), it still ends that line.
    const midLine = [
      item('Room 6 ends here', 30, 640, 200, false),
      item('7.', 316, 601, 8, true),
      item('More of room 6', 30, 588),
      item('This room contains', 356, 601),
    ];
    expect(pageTextWithLabelsInPlace(midLine)).toBe(
      'Room 6 ends here\nMore of room 6\n7. This room contains\n'
    );
  });
});
