// lib/rag/map-room-check.test.ts
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import { claimsAbout, closeUpPointToPage } from './map-room-check';

describe('claimsAbout', () => {
  it("lists other rooms whose reading connects to this one, with their exits", () => {
    const others = [
      { roomKey: '9', content: '## EL — Room 9\n\nRound room.\nExits: south, door to room 14', connectsTo: ['14'] },
      { roomKey: '13', content: '## EL — Room 13', connectsTo: ['12', '14?'] },
      { roomKey: '6', content: '## EL — Room 6\nExits: north, door to room 7', connectsTo: ['7'] },
    ];
    expect(claimsAbout('14', others)).toEqual([
      'Room 9: Exits: south, door to room 14',
      'Room 13: connects to this room',
    ]);
  });
});

describe('closeUpPointToPage', () => {
  it('turns a point in the close-up into a point on the page', () => {
    expect(closeUpPointToPage({ x: 400, y: 1000, width: 800, height: 800 }, 4000, 5000, { x: 0.5, y: 0.25 })).toEqual({
      x: 0.2,
      y: 0.24,
    });
  });
});
