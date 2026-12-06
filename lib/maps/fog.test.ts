// lib/maps/fog.test.ts
import { describe, expect, it } from 'vitest';
import {
  MAX_EXPLORED_ENTRIES,
  exploredRoomSet,
  foundEntry,
  foundExitSet,
  markEntry,
  markedOnlySet,
  roomEntry,
  roomId,
  seenEntry,
  withEntry,
  withoutMark,
  type ExploredRoom,
} from './explored';
import {
  fogShapes,
  hiddenExitsOf,
  normKey,
  parseExits,
  revealedBounds,
  roomArea,
  type FogRoom,
  type Point,
} from './fog';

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
    expect(foundExitSet([roomEntry(at('12')), roomEntry(at('13', 'Level 2'))], hidden).size).toBe(
      0
    );
  });

  it('reveals a room marked explored, and only marked rooms can be unmarked', () => {
    let list = withEntry([roomEntry(at('11'))], markEntry(at('5')));
    list = withEntry(list, markEntry(at('5')));
    list = withEntry(list, markEntry(at('11')));
    expect(list.filter((e) => e === markEntry(at('5')))).toHaveLength(1);
    expect(exploredRoomSet(list).has(roomId(at('5')))).toBe(true);
    // Room 11 is on the trail (the Game Master moved the party there): not unmarkable.
    expect([...markedOnlySet(list)]).toEqual([roomId(at('5'))]);
    const after = withoutMark(withoutMark(list, at('5')), at('11'));
    expect(exploredRoomSet(after).has(roomId(at('5')))).toBe(false);
    expect(exploredRoomSet(after).has(roomId(at('11')))).toBe(true);
    expect(withoutMark(after, at('5'))).toBe(after);
  });

  it('never counts a marked room as a step on the trail', () => {
    // A mark between two moves doesn't separate them...
    const walk = [roomEntry(at('12')), markEntry(at('9')), roomEntry(at('13'))];
    expect(foundExitSet(walk, hidden).has(door12)).toBe(true);
    // ...nor does a mark next to a move make a walk through the secret door.
    expect(foundExitSet([roomEntry(at('12')), markEntry(at('13'))], hidden).size).toBe(0);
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
  const inside = (points: Point[], p: Point) => {
    let hit = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [a, b] = [points[i], points[j]];
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
        hit = !hit;
    }
    return hit;
  };

  it('reveals explored rooms and the corridor between connected ones', () => {
    const shapes = fogShapes(rooms, { ...base, explored: new Set(['11', '12']) });
    expect(shapes.areas.map((a) => a.roomKey)).toEqual(['11', '12']);
    expect(shapes.bands).toEqual([{ x1: 100, y1: 100, x2: 200, y2: 100, width: 50 }]);
    expect(shapes.spacing).toBe(100);
  });

  it("reveals a room's own area, never past the halfway line to a neighbour", () => {
    const shapes = fogShapes(rooms, { ...base, explored: new Set(['12']) });
    const area = shapes.areas[0].points;
    expect(inside(area, { x: 200, y: 100 })).toBe(true);
    expect(inside(area, { x: 240, y: 150 })).toBe(true);
    expect(inside(area, { x: 100, y: 100 })).toBe(false);
    expect(inside(area, { x: 300, y: 100 })).toBe(false);
    expect(Math.max(...area.map((p) => p.x))).toBeCloseTo(250);
  });

  it('caps a room with no near neighbour', () => {
    const area = roomArea({ x: 0, y: 0 }, [{ x: 0, y: 0 }], 50);
    expect(Math.max(...area.map((p) => Math.hypot(p.x, p.y)))).toBeCloseTo(50);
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

  it("gives the current room's area separately, and counts it as explored", () => {
    const shapes = fogShapes(rooms, { ...base, explored: new Set(['12']), current: '11' });
    expect(shapes.areas).toHaveLength(2);
    expect(shapes.currentArea?.roomKey).toBe('11');
    expect(fogShapes(rooms, { ...base, explored: new Set(['12']) }).currentArea).toBeNull();
  });

  it('frames everything revealed, at least the minimum size, inside the map', () => {
    const shapes = fogShapes(rooms, { ...base, explored: new Set(['11', '12']) });
    const box = revealedBounds(shapes, 600);
    expect(box.x).toBeLessThanOrEqual(50);
    expect(box.x + box.width).toBeGreaterThanOrEqual(250);
    expect(box.width).toBe(Math.min(600, shapes.bounds.width));
    expect(box.x).toBeGreaterThanOrEqual(shapes.bounds.x);
    expect(box.x + box.width).toBeLessThanOrEqual(shapes.bounds.x + shapes.bounds.width);
    const none = fogShapes(rooms, { ...base, explored: new Set() });
    expect(revealedBounds(none, 600)).toEqual(none.bounds);
  });
});
