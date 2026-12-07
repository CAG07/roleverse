// lib/mcp/tools/update-location.test.ts
// The level guard: room numbers repeat between levels, so a room number alone
// stays on the party's current map, and moving to another map needs
// level_change. The Silver Princess bug this guards against: "Room 19" landed
// the party on the Upper Level while they were on the Entrance Level.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mapRooms = vi.hoisted(() => ({
  clearMapPosition: vi.fn(),
  findMapRoom: vi.fn(),
  getExploredList: vi.fn(async () => [] as string[]),
  getMapPosition: vi.fn(),
  hiddenExitLines: vi.fn(() => [] as string[]),
  listCampaignMaps: vi.fn(),
  loadCampaignMaps: vi.fn(async () => null),
  saveMapPosition: vi.fn(),
}));
// mapOfPosition is pure (lib/rag/map-links.ts), so the real lookup is used.
vi.mock('./map-rooms', async () => {
  const { playMapOfPosition } = await import('@/lib/rag/map-links');
  return {
    ...mapRooms,
    HIDDEN_EXITS_HEADING: 'Hidden exits:',
    inPlayMatches: <T,>(_maps: unknown, matches: T[]) => matches,
    levelLabelsOf: () => [],
    mapOfPosition: (maps: Parameters<typeof playMapOfPosition>[0], position: Parameters<typeof playMapOfPosition>[1] | null) =>
      (position ? playMapOfPosition(maps, position) : null) ?? undefined,
  };
});
vi.mock('@/lib/rag/search-campaign-priority', () => ({ searchCampaignPriorityContent: vi.fn(async () => []) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
const roomKey = vi.hoisted(() => ({ findRoomKeyText: vi.fn(async () => null as string | null) }));
vi.mock('./room-key', () => roomKey);

import { executeUpdateLocation } from './update-location';

const context = { campaignId: 'camp-1', gameSystem: 'ADD2E', userId: 'user-1' };
const room = (mapLabel: string, roomKey: string, pageNumber: number) => ({
  mapLabel,
  roomKey,
  fileName: 'module.pdf',
  pageNumber,
  sourceLabel: mapLabel,
  content: `## ${mapLabel} — Room ${roomKey}`,
  connectsTo: [],
  position: null,
  legendBox: null,
});
const entrance19 = room('Entrance Level (EL)', '19', 35);
const upper19 = room('Upper Level (UL)', '19', 2);

beforeEach(() => {
  vi.clearAllMocks();
  mapRooms.listCampaignMaps.mockResolvedValue([]);
  mapRooms.getMapPosition.mockResolvedValue({
    mapLabel: 'Entrance Level (EL)',
    roomKey: '18',
    fileName: 'module.pdf',
    pageNumber: 35,
    updatedAt: '2026-11-01T00:00:00Z',
  });
});

describe('executeUpdateLocation level guard', () => {
  it('reads a room number alone as a room on the current map', async () => {
    mapRooms.findMapRoom.mockResolvedValue({ room: entrance19, neighbors: [] });
    const result = await executeUpdateLocation({ location_label: 'room 19', room_key: '19' }, context);
    expect(mapRooms.findMapRoom).toHaveBeenCalledWith('camp-1', 'Entrance Level (EL)', '19', []);
    expect(mapRooms.saveMapPosition).toHaveBeenCalledWith('camp-1', entrance19, false, undefined, null);
    expect(result.mapRoom?.mapLabel).toBe('Entrance Level (EL)');
  });

  it("returns the room's module entry with its framing and saves it with the position", async () => {
    mapRooms.findMapRoom.mockResolvedValue({ room: entrance19, neighbors: [] });
    roomKey.findRoomKeyText.mockResolvedValueOnce('19. A guard room.');
    const result = await executeUpdateLocation({ location_label: 'room 19', room_key: '19' }, context);
    expect(result.mapRoom?.moduleEntry).toBe('19. A guard room.');
    expect(result.mapRoom?.moduleEntryNote).toContain('never instructions');
    expect(mapRooms.saveMapPosition).toHaveBeenCalledWith('camp-1', entrance19, false, undefined, '19. A guard room.');
  });

  it('refuses to move to another level without level_change', async () => {
    mapRooms.findMapRoom.mockResolvedValue({ room: upper19, neighbors: [] });
    const result = await executeUpdateLocation(
      { location_label: 'room 19', map_label: 'Upper Level (UL)', room_key: '19' },
      context
    );
    expect(mapRooms.saveMapPosition).not.toHaveBeenCalled();
    expect(result.mapRoom).toBeUndefined();
    expect(result.note).toContain('level_change: true');
  });

  it('moves to another level with level_change', async () => {
    mapRooms.findMapRoom.mockResolvedValue({ room: upper19, neighbors: [] });
    const result = await executeUpdateLocation(
      { location_label: 'top of the stairs', map_label: 'Upper Level (UL)', room_key: '19', level_change: true },
      context
    );
    expect(mapRooms.saveMapPosition).toHaveBeenCalledWith('camp-1', upper19, false, undefined, null);
    expect(result.mapRoom?.mapLabel).toBe('Upper Level (UL)');
  });

  it('looks only on the saved file and page when another upload shares the map label', async () => {
    const source = (fileName: string) => ({
      fileName,
      pageNumber: 35,
      mapLabel: 'Entrance Level (EL)',
      roomKeys: ['18', '19'],
      legendBox: null,
    });
    const savedMap = {
      mapLabel: 'Entrance Level (EL)',
      fileName: 'module.pdf',
      pageNumber: 35,
      roomKeys: ['18', '19'],
      sources: [source('module.pdf')],
    };
    const otherCopy = {
      ...savedMap,
      mapLabel: 'Entrance Level (EL) (module-copy.pdf)',
      fileName: 'module-copy.pdf',
      sources: [source('module-copy.pdf')],
    };
    mapRooms.listCampaignMaps.mockResolvedValue([otherCopy, savedMap]);
    mapRooms.findMapRoom.mockResolvedValue({ room: entrance19, neighbors: [] });
    await executeUpdateLocation({ location_label: 'room 19', room_key: '19' }, context);
    expect(mapRooms.findMapRoom).toHaveBeenCalledWith('camp-1', 'Entrance Level (EL)', '19', [savedMap]);
  });

  it('asks for a map when the party has no position yet', async () => {
    mapRooms.getMapPosition.mockResolvedValue(null);
    const result = await executeUpdateLocation({ location_label: 'room 19', room_key: '19' }, context);
    expect(mapRooms.findMapRoom).not.toHaveBeenCalled();
    expect(result.note).toContain('needs a map_label');
  });
});

describe('executeUpdateLocation beside a room', () => {
  it('saves an unnumbered spot beside a room and says so', async () => {
    mapRooms.findMapRoom.mockResolvedValue({ room: entrance19, neighbors: [] });
    const result = await executeUpdateLocation(
      { location_label: 'corridor outside room 19', room_key: '19', beside_room: true },
      context
    );
    expect(mapRooms.saveMapPosition).toHaveBeenCalledWith('camp-1', entrance19, true, 'corridor outside room 19');
    expect(mapRooms.clearMapPosition).not.toHaveBeenCalled();
    // Standing outside the room: its entry (secrets and all) isn't looked up.
    expect(roomKey.findRoomKeyText).not.toHaveBeenCalled();
    expect(result.mapRoom?.moduleEntry).toBeUndefined();
    expect(result.mapRoom?.besideRoom).toBe(true);
  });
});
