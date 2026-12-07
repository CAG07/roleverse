import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import {
  HIDDEN_EXITS_HEADING,
  ROOM_KEY_HEADING,
  SCAN_NOTES_HEADING,
  formatKnownMaps,
  formatPosition,
  hiddenExitLines,
  matchMapLabel,
  normalizeRoomKey,
} from './map-rooms';
import { foundEntry, roomEntry } from '@/lib/maps/explored';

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
    expect(
      formatKnownMaps([{ mapLabel: 'Entrance Level (EL)', roomKeys: ['1', '2', '19'] }])
    ).toBe('- Entrance Level (EL): rooms 1, 2, 19');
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
        'Connected rooms on the same map:\n\n## Entrance Level (EL) — Room 20'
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
});

describe('hidden exits for the Game Master', () => {
  const at = (roomKey: string, exits: string) => ({
    mapLabel: 'Entrance Level (EL)',
    sourceLabel: 'Entrance Level (EL)',
    roomKey,
    fileName: 'f.pdf',
    pageNumber: 11,
    content: `## Entrance Level (EL) — Room ${roomKey}\n\nExits: ${exits}`,
    connectsTo: [],
    position: null,
    legendBox: null,
  });
  const room12 = at('12', 'east, door to room 11; west, secret door to room 13');
  const room13 = at('13', 'east, secret door to room 12');
  const room11 = at('11', 'west, door to room 12');
  const explored = (key: string) => ({
    fileName: 'f.pdf',
    pageNumber: 11,
    mapLabel: 'Entrance Level (EL)',
    roomKey: key,
  });

  it('lists each hidden exit as not found, and only hidden ones', () => {
    expect(hiddenExitLines([room12, room11], [])).toEqual([
      '- Room 12, west wall: secret door to Room 13. NOT FOUND: describe only the wall, floor or ' +
        'whatever hides it, as it plainly looks; never mention or hint at the exit.',
    ]);
    expect(hiddenExitLines([room11], [])).toEqual([]);
  });

  it('marks an exit found when recorded or walked through', () => {
    const recorded = [foundEntry(explored('12'), { direction: 'west', via: 'secret door' })];
    expect(hiddenExitLines([room12], recorded)[0]).toContain('FOUND by the party');
    const walked = [roomEntry(explored('12')), roomEntry(explored('13'))];
    const lines = hiddenExitLines([room13, room12], walked);
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => l.includes('FOUND by the party'))).toBe(true);
  });

  it('adds the hidden exits section after the rooms, only when there are any', () => {
    const lines = hiddenExitLines([room12], []);
    const text = formatPosition(room12, [room11], false, undefined, null, lines);
    expect(text.endsWith(`${HIDDEN_EXITS_HEADING}\n\n${lines[0]}`)).toBe(true);
    expect(formatPosition(room11, [])).not.toContain(HIDDEN_EXITS_HEADING);
  });
});
