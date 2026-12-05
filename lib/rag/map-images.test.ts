// lib/rag/map-images.test.ts
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import { boxRect, mapImagePath, markRing, regionViewRect, roomViewRect } from './map-images';

describe('roomViewRect', () => {
  it('centres a 50% square on the room', () => {
    expect(roomViewRect(3500, 4400, { x: 0.5, y: 0.5 })).toEqual({ x: 650, y: 1100, width: 2200, height: 2200 });
  });

  it('stays inside the page for a room near a corner', () => {
    expect(roomViewRect(3500, 4400, { x: 0.98, y: 0.02 })).toEqual({ x: 1300, y: 0, width: 2200, height: 2200 });
  });
});

describe('regionViewRect', () => {
  it('holds every room with a margin', () => {
    // Rooms at 10% and 60% across, 40% and 45% down a 3500 x 4400 page.
    const rect = regionViewRect(3500, 4400, [
      { x: 0.1, y: 0.4 },
      { x: 0.6, y: 0.45 },
    ]);
    expect(rect.x).toBeLessThanOrEqual(0.1 * 3500 - 0.08 * 3500 + 1);
    expect(rect.x + rect.width).toBeGreaterThanOrEqual(0.6 * 3500 + 0.08 * 3500 - 1);
    expect(rect.height).toBe(Math.round(4400 * 0.3));
  });

  it('stays inside the page', () => {
    const rect = regionViewRect(3500, 4400, [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
    ]);
    expect(rect).toEqual({ x: 0, y: 0, width: 3500, height: 4400 });
  });
});

describe('mapImagePath', () => {
  it('sits in the player folder, outside the campaign upload folder', () => {
    expect(mapImagePath('user-1', 'camp-1', '123-module.pdf', 35)).toBe(
      'user-1/map-images/camp-1/123-module.pdf/page-35.png'
    );
  });
});

describe('boxRect', () => {
  it("turns the legend's page box into pixels with a small margin, inside the image", () => {
    expect(boxRect(4000, 4400, { x: 0.35, y: 0.9, width: 0.6, height: 0.1 })).toEqual({
      x: 1360,
      y: 3916,
      width: 2480,
      height: 484,
    });
  });
});

describe('markRing', () => {
  const rect = { x: 1000, y: 1000, width: 2000, height: 2000 };

  it("places the ring on the room's number inside the crop, scaled to the view", () => {
    expect(markRing(rect, 0.5, 4000, 4000, { x: 0.5, y: 0.5 })).toEqual({ cx: 500, cy: 500, radius: 30 });
  });

  it('is null when the number is outside the crop', () => {
    expect(markRing(rect, 0.5, 4000, 4000, { x: 0.1, y: 0.1 })).toBeNull();
  });
});
