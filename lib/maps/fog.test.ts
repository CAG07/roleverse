// lib/maps/fog.test.ts
import { describe, expect, it } from 'vitest';
import {
  exploredRoomSet,
  foundEntry,
  foundExitSet,
  roomEntry,
  withEntry,
  MAX_EXPLORED_ENTRIES,
} from './explored';
import { fogShapes, hiddenExitsOf, parseExits, viewAround, type FogRoom } from './fog';

const ROOM_12 =
  '## Entrance Level (EL) — Room 12\n\nA hexagonal room.\nExits: east, door to room 11; west, secret door to room 13';

describe('parseExits', () => {
  it('reads the exits line the map scan writes', () => {
    expect(parseExits(ROOM_12)).toEqual([
      { direction: 'east', via: 'door', to: '11', reaches: [] },
      { direction: 'west', via: 'secret door', to: '13', reaches: [] },
    ]);
    expect(parseExits('Exits: south, open to corridor leading to rooms 5, 6')).toEqual([
      { direction: 'south', via: 'open', to: 'corridor', reaches: ['5', '6'] },
    ]);
    expect(hiddenExitsOf(parseExits(ROOM_12))).toEqual([
      { direction: 'west', via: 'secret door', to: '13' },
    ]);
  });

  it('skips exits to another level, and text with no exits line', () => {
    expect(parseExits('Exits: north, stairs up to 1 on Upper Level (UL)')).toEqual([]);
    expect(parseExits('A room.')).toEqual([]);
  });
});

describe('explored trail', () => {
  const r = (roomKey: string) => roomEntry({ fileName: 'f.pdf', pageNumber: 11, roomKey });

  it('adds a room unless it is the last one, and a found exit once', () => {
    let list = withEntry([], r('11'));
    list = withEntry(list, r('11'));
    list = withEntry(list, r('12'));
    list = withEntry(list, r('11'));
    expect(list).toEqual([r('11'), r('12'), r('11')]);
    const found = foundEntry(
      { fileName: 'f.pdf', pageNumber: 11, roomKey: '12' },
      { direction: 'west', via: 'secret door' }
    );
    expect(withEntry(withEntry(list, found), found).filter((e) => e === found)).toHaveLength(1);
  });

  it('keeps the newest entries', () => {
    const many = Array.from({ length: MAX_EXPLORED_ENTRIES }, (_, i) => r(String(i)));
    const next = withEntry(many, r('new'));
    expect(next).toHaveLength(MAX_EXPLORED_ENTRIES);
    expect(next.at(-1)).toBe(r('new'));
  });

  it('marks a hidden exit found when the party walks through it', () => {
    const hidden = (room: { roomKey: string }) =>
      room.roomKey === '12' ? hiddenExitsOf(parseExits(ROOM_12)) : [];
    const walked = [r('11'), r('12'), r('13')];
    expect(
      foundExitSet(walked, hidden).has(
        foundEntry(
          { fileName: 'f.pdf', pageNumber: 11, roomKey: '12' },
          { direction: 'west', via: 'secret door' }
        )
      )
    ).toBe(true);
    expect(foundExitSet([r('11'), r('12')], hidden).size).toBe(0);
    expect(exploredRoomSet(walked).size).toBe(3);
  });
});

describe('fogShapes', () => {
  const rooms: FogRoom[] = [
    {
      key: '11',
      x: 100,
      y: 100,
      connectsTo: ['12'],
      exits: parseExits('Exits: west, door to room 12'),
    },
    { key: '12', x: 200, y: 100, connectsTo: ['11', '13'], exits: parseExits(ROOM_12) },
    { key: '13', x: 300, y: 100, connectsTo: ['12'], exits: [] },
  ];
  const base = { isFound: () => false, current: null, width: 1000, height: 800 };

  it('opens explored rooms and the corridor between connected ones', () => {
    const shapes = fogShapes(rooms, { ...base, explored: new Set(['11', '12']) });
    expect(shapes.holes).toHaveLength(2);
    expect(shapes.bands).toEqual([{ x1: 100, y1: 100, x2: 200, y2: 100, width: 35 }]);
    expect(shapes.radius).toBe(60);
  });

  it('keeps fog over an unfound secret door, and no corridor through it', () => {
    const shapes = fogShapes(rooms, { ...base, explored: new Set(['11', '12', '13']) });
    expect(shapes.patches).toHaveLength(1);
    expect(shapes.patches[0]).toMatchObject({ roomKey: '12', x: 155, y: 100 });
    // 13 has no exits text, but 12's own exit to it is an unfound secret door.
    expect(shapes.bands.some((b) => b.x1 === 200 && b.x2 === 300)).toBe(false);
    const found = fogShapes(rooms, {
      ...base,
      explored: new Set(['11', '12', '13']),
      isFound: () => true,
    });
    expect(found.bands.some((b) => b.x1 === 200 && b.x2 === 300)).toBe(true);
  });

  it('clears the patch once found', () => {
    const shapes = fogShapes(rooms, { ...base, explored: new Set(['12']), isFound: () => true });
    expect(shapes.patches).toHaveLength(0);
  });

  it('rings the current room, which counts as explored', () => {
    const shapes = fogShapes(rooms, { ...base, explored: new Set(), current: '11' });
    expect(shapes.ring).toEqual({ x: 100, y: 100, r: 54 });
    expect(shapes.holes).toHaveLength(1);
  });

  it('keeps a view inside the map', () => {
    expect(viewAround({ x: 10, y: 10 }, 100, { x: 0, y: 0, width: 400, height: 300 })).toEqual({
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    });
  });
});
