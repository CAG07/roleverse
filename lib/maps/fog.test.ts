// lib/maps/fog.test.ts
import { describe, expect, it } from 'vitest';
import {
  MAX_EXPLORED_ENTRIES,
  exploredRoomSet,
  foundEntry,
  foundExitSet,
  roomEntry,
  roomId,
  seenEntry,
  withEntry,
  type ExploredRoom,
} from './explored';
import { fogShapes, hiddenExitsOf, normKey, parseExits, viewAround, type FogRoom } from './fog';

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
      { direction: 'west', via: 'secret door', to: '13', reaches: [] },
    ]);
  });

  it('skips exits to another level, and text with no exits line', () => {
    expect(parseExits('Exits: north, stairs up to 1 on Upper Level (UL)')).toEqual([]);
    expect(parseExits('A room.')).toEqual([]);
  });

  it('compares room keys loosely', () => {
    expect(normKey('Room 13.')).toBe('13');
    expect(normKey(' 1A ')).toBe('1a');
  });
});

describe('explored trail', () => {
  const at = (roomKey: string, mapLabel = 'Entrance Level (EL)'): ExploredRoom => ({
    fileName: 'f.pdf',
    pageNumber: 11,
    mapLabel,
    roomKey,
  });
  const hidden = (room: ExploredRoom) =>
    room.roomKey === '12' && room.mapLabel === 'Entrance Level (EL)'
      ? hiddenExitsOf(parseExits(ROOM_12))
      : [];
  const door12 = foundEntry(at('12'), { direction: 'west', via: 'secret door' });

  it('adds a room unless it repeats the last place, and a found mark once', () => {
    let list = withEntry([], roomEntry(at('11')));
    list = withEntry(list, roomEntry(at('11')));
    list = withEntry(list, roomEntry(at('12')));
    expect(list).toEqual([roomEntry(at('11')), roomEntry(at('12'))]);
    expect(withEntry(withEntry(list, door12), door12).filter((e) => e === door12)).toHaveLength(1);
  });

  it('marks a hidden exit found when the Game Master moves the party through it', () => {
    expect(foundExitSet([roomEntry(at('12')), roomEntry(at('13'))], hidden).has(door12)).toBe(true);
    expect(foundExitSet([roomEntry(at('11')), roomEntry(at('12'))], hidden).size).toBe(0);
  });

  it('never counts a position set by hand as walking through a door', () => {
    expect(foundExitSet([roomEntry(at('12')), seenEntry(at('13'))], hidden).size).toBe(0);
    expect(foundExitSet([seenEntry(at('13')), roomEntry(at('12'))], hidden).size).toBe(0);
  });

  it('counts a hidden exit along a corridor', () => {
    const corridor = (room: ExploredRoom) =>
      room.roomKey === '5'
        ? hiddenExitsOf(parseExits('Exits: west, secret door to corridor leading to room 6'))
        : [];
    const found = foundExitSet([roomEntry(at('5')), roomEntry(at('6'))], corridor);
    expect(found.has(foundEntry(at('5'), { direction: 'west', via: 'secret door' }))).toBe(true);
  });

  it('keeps two maps printed on one page apart', () => {
    const list = [roomEntry(at('3', 'Level 1'))];
    expect(exploredRoomSet(list).has(roomId(at('3', 'Level 1')))).toBe(true);
    expect(exploredRoomSet(list).has(roomId(at('3', 'Level 2')))).toBe(false);
    expect(foundExitSet([roomEntry(at('12')), roomEntry(at('13', 'Level 2'))], hidden).size).toBe(0);
  });

  it('drops repeat visits first, then the oldest rooms, and never a found mark', () => {
    let list: string[] = [door12];
    for (let i = 0; i < MAX_EXPLORED_ENTRIES; i++) list.push(roomEntry(at(i % 2 ? 'a' : 'b')));
    list = withEntry(list, roomEntry(at('first-new')));
    expect(list).toHaveLength(MAX_EXPLORED_ENTRIES);
    expect(list).toContain(door12);
    expect(exploredRoomSet(list).has(roomId(at('a')))).toBe(true);
    expect(exploredRoomSet(list).has(roomId(at('b')))).toBe(true);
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
    expect(shapes.bands.some((b) => b.x1 === 200 && b.x2 === 300)).toBe(false);
    const found = fogShapes(rooms, {
      ...base,
      explored: new Set(['11', '12', '13']),
      isFound: () => true,
    });
    expect(found.patches).toHaveLength(0);
    expect(found.bands.some((b) => b.x1 === 200 && b.x2 === 300)).toBe(true);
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
