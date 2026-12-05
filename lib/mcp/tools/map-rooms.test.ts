import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import {
  NEIGHBOR_ENTRY_NOTE,
  NEIGHBOR_NO_ENTRY_NOTE,
  NEIGHBOR_OPENING_NOTE,
  isWholeEntry,
  wholeNeighbors,
  ROOM_KEY_HEADING,
  SCAN_NOTES_HEADING,
  formatKnownMaps,
  formatPosition,
  matchMapLabel,
  normalizeRoomKey,
  within,
} from './map-rooms';

const LABELS = ['Upper Level (UL)', 'Guard Tower Level (TL)', 'Entrance Level (EL)'];

describe('normalizeRoomKey', () => {
  it('strips "Room", trailing punctuation, and case', () => {
    expect(normalizeRoomKey('Room 19')).toBe('19');
    expect(normalizeRoomKey(' 19. ')).toBe('19');
    expect(normalizeRoomKey('2?')).toBe('2');
    expect(normalizeRoomKey('A')).toBe('a');
  });
});

describe('matchMapLabel', () => {
  it('matches the exact label regardless of case and punctuation', () => {
    expect(matchMapLabel('entrance level (el)', LABELS)).toBe('Entrance Level (EL)');
  });

  it('matches the printed abbreviation', () => {
    expect(matchMapLabel('TL', LABELS)).toBe('Guard Tower Level (TL)');
  });

  it('matches a shortened label when only one map fits', () => {
    expect(matchMapLabel('Upper Level', LABELS)).toBe('Upper Level (UL)');
  });

  it('refuses an ambiguous or unknown label instead of guessing', () => {
    expect(matchMapLabel('Level', LABELS)).toBeNull();
    expect(matchMapLabel('Dungeon Level 3', LABELS)).toBeNull();
  });
});

describe('prompt formatting', () => {
  it('lists each map with its rooms', () => {
    expect(formatKnownMaps([{ mapLabel: 'Entrance Level (EL)', roomKeys: ['1', '2', '19'] }])).toBe(
      '- Entrance Level (EL): rooms 1, 2, 19'
    );
  });

  it('describes the current room and its neighbours', () => {
    const room = {
      mapLabel: 'Entrance Level (EL)',
      roomKey: '19',
      fileName: 'f.pdf',
      pageNumber: 35,
      content: '## Entrance Level (EL) — Room 19',
      connectsTo: ['20'],
      position: null,
      sourceLabel: 'Entrance Level (EL)',
      legendBox: null,
    };
    const neighbor = { ...room, roomKey: '20', content: '## Entrance Level (EL) — Room 20' };
    expect(formatPosition(room, [neighbor])).toBe(
      `The party is in Room 19 on Entrance Level (EL).\n\n${SCAN_NOTES_HEADING}\n\n` +
        '## Entrance Level (EL) — Room 19\n\n' +
        `Connected rooms on the same map:\n\n## Entrance Level (EL) — Room 20\n\n${NEIGHBOR_NO_ENTRY_NOTE}`
    );
    expect(formatPosition(room, [], true)).toContain(
      'in an unnumbered spot (an entrance, corridor or junction) beside Room 19'
    );
    const withEntry = formatPosition(room, [], false, undefined, '19. A guard room with two cots.');
    expect(withEntry).toContain(`${ROOM_KEY_HEADING}\n\n19. A guard room with two cots.`);
    expect(withEntry.indexOf(ROOM_KEY_HEADING)).toBeLessThan(withEntry.indexOf(SCAN_NOTES_HEADING));
    expect(formatPosition(room, [], true, 'corridor south of Room 19')).toContain(
      'not inside the room: corridor south of Room 19.'
    );
  });

  it("gives each connected room's module entry, so a move can be described without a lookup", () => {
    const room = {
      mapLabel: 'Entrance Level (EL)',
      roomKey: '11',
      fileName: 'f.pdf',
      pageNumber: 35,
      content: '## Entrance Level (EL) — Room 11',
      connectsTo: ['12'],
      position: null,
      sourceLabel: 'Entrance Level (EL)',
      legendBox: null,
    };
    const neighbor = { ...room, roomKey: '12', content: '## Entrance Level (EL) — Room 12' };
    const text = formatPosition(
      room,
      [neighbor],
      false,
      undefined,
      null,
      new Map([['12', '12. A mosaic room.']])
    );
    expect(text).toContain(
      `## Entrance Level (EL) — Room 12\n\n${NEIGHBOR_ENTRY_NOTE}\n12. A mosaic room.`
    );
  });

  it('marks a cut-short entry, and lists only whole ones as described', () => {
    const room = {
      mapLabel: 'Entrance Level (EL)',
      roomKey: '11',
      fileName: 'f.pdf',
      pageNumber: 35,
      content: '## Entrance Level (EL) — Room 11',
      connectsTo: ['12', '13'],
      position: null,
      sourceLabel: 'Entrance Level (EL)',
      legendBox: null,
    };
    const long = `13. ${'A long hall. '.repeat(200)}`;
    const entries = new Map([
      ['12', '12. A mosaic room.'],
      ['13', long],
    ]);
    const text = formatPosition(
      room,
      [{ ...room, roomKey: '13', content: '## Room 13' }],
      false,
      undefined,
      null,
      entries
    );
    expect(text).toContain(NEIGHBOR_OPENING_NOTE);
    expect(isWholeEntry('12. A mosaic room.')).toBe(true);
    expect(wholeNeighbors('Entrance Level (EL)', entries)).toEqual({
      mapLabel: 'Entrance Level (EL)',
      entries: { '12': '12. A mosaic room.' },
    });
    expect(wholeNeighbors(undefined, entries)).toBeNull();
  });
});

describe('within', () => {
  it('gives the value when it is ready in time, undefined otherwise', async () => {
    expect(await within(Promise.resolve('entry'), 50)).toBe('entry');
    expect(
      await within(new Promise((resolve) => setTimeout(() => resolve('late'), 200)), 20)
    ).toBeUndefined();
  });
});
