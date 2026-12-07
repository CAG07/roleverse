// lib/mcp/tools/record-hidden-exit.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mapRooms = vi.hoisted(() => ({
  findMapRoom: vi.fn(),
  getMapPosition: vi.fn(),
  listCampaignMaps: vi.fn(async () => [{ mapLabel: 'Entrance Level (EL)' }]),
  mapOfPosition: vi.fn((maps: unknown[], position: unknown) => (position ? maps[0] : undefined)),
}));
vi.mock('./map-rooms', async () => {
  const { exploredRoomOf } = await vi.importActual<typeof import('./map-rooms')>('./map-rooms');
  return { ...mapRooms, exploredRoomOf };
});
const explored = vi.hoisted(() => ({ addExploredEntry: vi.fn(async () => true) }));
vi.mock('@/lib/maps/explored', async () => ({
  ...(await vi.importActual<typeof import('@/lib/maps/explored')>('@/lib/maps/explored')),
  addExploredEntry: explored.addExploredEntry,
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn(async () => ({})) }));

import { executeRecordHiddenExit } from './record-hidden-exit';
import { foundEntry } from '@/lib/maps/explored';

const context = { campaignId: 'camp-1', gameSystem: 'ADD2E', userId: 'user-1' };
const room = (roomKey: string, exits: string) => ({
  mapLabel: 'Entrance Level (EL)',
  sourceLabel: 'Entrance Level (EL)',
  roomKey,
  fileName: 'f.pdf',
  pageNumber: 11,
  content: `Exits: ${exits}`,
  connectsTo: [],
  position: null,
  legendBox: null,
});
const room12 = room('12', 'east, door to room 11; west, secret door to room 13');
const room13 = room('13', 'east, secret door to room 12');
const at = (roomKey: string) => ({ fileName: 'f.pdf', pageNumber: 11, mapLabel: 'Entrance Level (EL)', roomKey });

beforeEach(() => {
  vi.clearAllMocks();
  mapRooms.getMapPosition.mockResolvedValue({ mapLabel: 'Entrance Level (EL)', roomKey: '12' });
  mapRooms.findMapRoom.mockResolvedValue({ room: room12, neighbors: [room13] });
});

describe('recordHiddenExitFound', () => {
  it("records the exit in the party's room, and its far side", async () => {
    const result = await executeRecordHiddenExit({ via: 'secret door' }, context);
    expect(result.recorded).toBe(true);
    expect(mapRooms.findMapRoom).toHaveBeenCalledWith('camp-1', 'Entrance Level (EL)', '12', [
      { mapLabel: 'Entrance Level (EL)' },
    ]);
    const saved = explored.addExploredEntry.mock.calls.map((c) => (c as unknown[])[2]);
    expect(saved).toEqual([
      foundEntry(at('12'), { direction: 'west', via: 'secret door' }),
      foundEntry(at('13'), { direction: 'east', via: 'secret door' }),
    ]);
  });

  it('records nothing for an exit the scanned map does not show', async () => {
    const result = await executeRecordHiddenExit({ via: 'trap door' }, context);
    expect(result.recorded).toBe(false);
    expect(result.note).toContain('stands in the story');
    expect(explored.addExploredEntry).not.toHaveBeenCalled();
    expect((await executeRecordHiddenExit({ via: 'secret door', direction: 'north' }, context)).recorded).toBe(
      false
    );
  });

  it('records nothing when the party is not on a scanned map', async () => {
    mapRooms.getMapPosition.mockResolvedValue(null);
    const result = await executeRecordHiddenExit({ via: 'secret door' }, context);
    expect(result.recorded).toBe(false);
    expect(explored.addExploredEntry).not.toHaveBeenCalled();
  });
});
