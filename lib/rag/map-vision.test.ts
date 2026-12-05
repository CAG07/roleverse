import { describe, expect, it } from 'vitest';
import {
  checkRoomPrompt,
  formatMapOverviewMarkdown,
  formatMapRoomMarkdown,
  parseCheckedRoom,
  parseMapPageClassification,
  parseMapTranscription,
  roomConnections,
} from './map-vision';

describe('parseMapPageClassification', () => {
  it('returns only pages marked as maps, ignoring code fences', () => {
    const text = '```json\n[{"page":1,"is_map":false},{"page":2,"is_map":true},{"page":35,"is_map":true}]\n```';
    expect(parseMapPageClassification(text)).toEqual([2, 35]);
  });

  it('returns an empty list for a non-array reply', () => {
    expect(parseMapPageClassification('{"page":2}')).toEqual([]);
  });
});

describe('parseMapTranscription', () => {
  const twoMaps = JSON.stringify({
    maps: [
      {
        map_label: 'Upper Level (UL)',
        rooms: [
          { key: 1, notes: 'Small room', exits: [{ to: '2', via: 'door', direction: 'east', to_level: null }] },
          { key: '2', notes: '', exits: [] },
        ],
        level_connections: [],
        other_visible_text: ['Scale: One square = 10 feet'],
      },
      {
        map_label: 'Guard Tower Level (TL)',
        rooms: [{ key: '1', notes: 'Tower room', exits: [{ to: 'Entrance Level', via: 'stairs down', to_level: 'Entrance Level (EL)' }] }],
      },
    ],
  });

  it('keeps each map on a page separate, so repeated room numbers are not merged', () => {
    const maps = parseMapTranscription(twoMaps, 2);
    expect(maps.map((m) => m.mapLabel)).toEqual(['Upper Level (UL)', 'Guard Tower Level (TL)']);
    expect(maps[0].rooms.map((r) => r.key)).toEqual(['1', '2']);
    expect(maps[1].rooms[0].exits[0]).toEqual({
      to: 'Entrance Level',
      via: 'stairs down',
      direction: null,
      toLevel: 'Entrance Level (EL)',
      reaches: [],
    });
    expect(maps.every((m) => m.pageNumber === 2)).toBe(true);
  });

  it('drops maps without rooms and names an untitled map', () => {
    const maps = parseMapTranscription(
      JSON.stringify({ maps: [{ map_label: 'Legend', rooms: [] }, { rooms: [{ key: 'A', exits: [] }] }] }),
      7
    );
    expect(maps).toHaveLength(1);
    expect(maps[0].mapLabel).toBe('Untitled map 2 (page 7)');
  });

  it("keeps each room's position on the page, dropping one outside the page or not a number", () => {
    const text = JSON.stringify({
      maps: [
        {
          map_label: 'Entrance Level (EL)',
          rooms: [
            { key: '19', position: { x: 0.62, y: 0.47 }, exits: [] },
            { key: '20', position: { x: 1.4, y: 0.5 }, exits: [] },
            { key: '21', exits: [] },
            { key: '22', position: { x: null, y: null }, exits: [] },
            { key: '23', position: { x: '', y: false }, exits: [] },
            { key: '24', position: { x: '0.5', y: '0.5' }, exits: [] },
          ],
        },
      ],
    });
    expect(parseMapTranscription(text, 35)[0].rooms.map((r) => r.position)).toEqual([
      { x: 0.62, y: 0.47 },
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it('throws on a cut-off reply so the caller can report it', () => {
    expect(() => parseMapTranscription('{"maps":[{"map_label":"Entrance Level","rooms":[{"key":"1"', 35)).toThrow();
  });
});

describe('map chunk formatting', () => {
  const [map] = parseMapTranscription(
    JSON.stringify({
      maps: [
        {
          map_label: 'Entrance Level (EL)',
          rooms: [
            {
              key: '19',
              notes: 'Corridor intersection.',
              exits: [
                { to: '20', via: 'door', direction: 'south', to_level: null },
                { to: 'corridor', via: 'open', direction: 'west', to_level: null },
                { to: 'corridor', via: 'open', direction: 'east', to_level: null, reaches: ['15', '19', '22'] },
              ],
            },
          ],
          level_connections: ['UL marker beside room 33 leads to the Upper Level'],
        },
      ],
    }),
    35
  );

  it('labels each room chunk with its map and lists exits', () => {
    expect(formatMapRoomMarkdown(map, map.rooms[0])).toBe(
      '## Entrance Level (EL) — Room 19\n\nCorridor intersection.\nExits: south, door to room 20; west, open to corridor; east, open to corridor leading to rooms 15, 22'
    );
  });

  it("keeps where a corridor leads, without the room's own key", () => {
    expect(map.rooms[0].exits[2].reaches).toEqual(['15', '22']);
    expect(map.rooms[0].exits[0].reaches).toEqual([]);
  });

  it('lists rooms and links to other maps in the overview', () => {
    const overview = formatMapOverviewMarkdown(map);
    expect(overview).toContain('Rooms on this map: 19');
    expect(overview).toContain('- UL marker beside room 33 leads to the Upper Level');
  });
});

describe('legend and room checks', () => {
  it("reads where the map's legend is printed, and drops a box off the page", () => {
    const read = (legend_box: unknown) =>
      parseMapTranscription(
        JSON.stringify({ maps: [{ map_label: 'EL', legend_box, rooms: [{ key: '1', exits: [] }] }] }),
        1
      )[0].legendBox;
    expect(read({ x: 0.35, y: 0.9, width: 0.6, height: 0.1 })).toEqual({ x: 0.35, y: 0.9, width: 0.6, height: 0.1 });
    expect(read({ x: 0.8, y: 0.9, width: 0.6, height: 0.1 })).toBeNull();
    expect(read(null)).toBeNull();
  });

  it('parses a room check with its walls and a corrected number position', () => {
    const checked = parseCheckedRoom(
      JSON.stringify({
        key: '14',
        notes: 'A natural cave with a statue against the west wall.',
        walls: [
          { wall: 'northwest', what: 'a door at the top of a stair climbing north' },
          { wall: 'east', what: 'an opening to the corridor, down a stair' },
          { wall: 'south' },
        ],
        exits: [{ to: 'corridor', via: 'stairs up', direction: 'northwest', to_level: null, reaches: ['9', '13'] }],
        number_in_closeup: { x: 0.4, y: 0.55 },
      }),
      '14'
    );
    expect(checked.walls).toEqual([
      { wall: 'northwest', what: 'a door at the top of a stair climbing north' },
      { wall: 'east', what: 'an opening to the corridor, down a stair' },
    ]);
    expect(checked.exits[0]).toMatchObject({ via: 'stairs up', reaches: ['9', '13'] });
    expect(checked.numberInCloseup).toEqual({ x: 0.4, y: 0.55 });
  });

  it('lists walls in the room chunk', () => {
    const room = {
      key: '14',
      notes: 'A cave.',
      walls: [{ wall: 'northwest', what: 'door at the top of a stair' }],
      exits: [{ to: 'corridor', via: 'stairs down', direction: 'east', toLevel: null, reaches: ['15'] }],
      position: null,
    };
    expect(formatMapRoomMarkdown({ mapLabel: 'Entrance Level (EL)' }, room)).toBe(
      '## Entrance Level (EL) — Room 14\n\nA cave.\nWalls: northwest: door at the top of a stair\nExits: east, stairs down to corridor leading to room 15'
    );
  });

  it('connects a room to the rooms its exits and corridors reach', () => {
    expect(
      roomConnections([
        { to: '13', via: 'door', direction: 'north', toLevel: null, reaches: [] },
        { to: 'corridor', via: 'open', direction: 'east', toLevel: null, reaches: ['15', '13'] },
        { to: '1', via: 'stairs up', direction: 'west', toLevel: 'Upper Level', reaches: [] },
      ])
    ).toEqual(['13', '15']);
  });

  it('names the room, the first reading and what other rooms say in the check prompt', () => {
    const prompt = checkRoomPrompt({
      mapLabel: 'Entrance Level (EL)',
      roomKey: '14',
      firstReading: 'Exits: east, open to corridor',
      claimsFromOthers: ['Room 9: Exits: south, door to room 14'],
      hasLegend: true,
    });
    expect(prompt).toContain('Room 14 on the map "Entrance Level (EL)"');
    expect(prompt).toContain('Exits: east, open to corridor');
    expect(prompt).toContain('- Room 9: Exits: south, door to room 14');
    expect(prompt).toContain('legend');
  });
});
