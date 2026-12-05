// lib/rag/map-links.test.ts
import { describe, expect, it } from 'vitest';

import {
  mapLinkKey,
  playMapOfPosition,
  resolvePlayMaps,
  sourceWithRoom,
  suggestLink,
  type MapLinks,
  type ScannedMap,
} from './map-links';

const map = (fileName: string, mapLabel: string, roomKeys: string[], uploadedAt: string, pageNumber = 1): ScannedMap => ({
  fileName,
  pageNumber,
  mapLabel,
  roomKeys,
  legendBox: null,
  uploadedAt,
});

const entrance = map('100-palace.pdf', 'Entrance Level (EL)', ['1', '2', '14', '19'], '2026-10-01T00:00:00Z', 35);
const upper = map('100-palace.pdf', 'Upper Level (UL)', ['1', '2'], '2026-10-01T00:00:00Z', 36);
const extraWing = map('200-Entrance_Level.png', 'Entrance Level (EL)', ['40', '41'], '2026-12-05T00:00:00Z');
const redraw = map('300-Entrance_Level.png', 'Entrance Level (EL)', ['1', '2', '14', '19', '40'], '2026-12-06T00:00:00Z');
const target = { fileName: entrance.fileName, pageNumber: entrance.pageNumber, mapLabel: entrance.mapLabel };

describe('suggestLink', () => {
  it('suggests replace for a redraw that repeats most room numbers, add for a new section', () => {
    expect(suggestLink(redraw.roomKeys, entrance.roomKeys)).toBe('replace');
    expect(suggestLink(extraWing.roomKeys, entrance.roomKeys)).toBe('add');
  });
});

describe('resolvePlayMaps', () => {
  it('plays maps with different names on their own', () => {
    const { playMaps, conflicts } = resolvePlayMaps([entrance, upper], {});
    expect(playMaps.map((m) => m.mapLabel)).toEqual(['Entrance Level (EL)', 'Upper Level (UL)']);
    expect(conflicts).toEqual([]);
  });

  it('never merges or replaces a same-named map before the owner chooses', () => {
    const { playMaps, conflicts } = resolvePlayMaps([entrance, extraWing], {});
    expect(playMaps.map((m) => m.mapLabel)).toEqual([
      'Entrance Level (EL)',
      'Entrance Level (EL) (Entrance_Level.png)',
    ]);
    expect(playMaps[0].roomKeys).toEqual(entrance.roomKeys);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      map: { fileName: extraWing.fileName },
      other: target,
      suggestion: 'add',
      sharedRooms: 0,
      otherRooms: 4,
    });
  });

  it('adds a section to the older map, with the newer room winning where both have it', () => {
    const links: Record<string, MapLinks> = {
      [extraWing.fileName]: { [mapLinkKey(1, extraWing.mapLabel)]: { mode: 'add', target } },
    };
    const { playMaps, conflicts } = resolvePlayMaps([entrance, extraWing], links);
    expect(conflicts).toEqual([]);
    expect(playMaps).toHaveLength(1);
    expect(playMaps[0].mapLabel).toBe('Entrance Level (EL)');
    expect(playMaps[0].roomKeys).toEqual(['1', '2', '14', '19', '40', '41']);
    expect(playMaps[0].sources.map((s) => s.fileName)).toEqual([extraWing.fileName, entrance.fileName]);
    expect(sourceWithRoom(playMaps[0], '41')?.fileName).toBe(extraWing.fileName);
    expect(sourceWithRoom(playMaps[0], '14')?.fileName).toBe(entrance.fileName);
  });

  it('replaces the older map, hiding it, and takes its name', () => {
    const links: Record<string, MapLinks> = {
      [redraw.fileName]: { [mapLinkKey(1, redraw.mapLabel)]: { mode: 'replace', target } },
    };
    const { playMaps } = resolvePlayMaps([entrance, redraw], links);
    expect(playMaps).toHaveLength(1);
    expect(playMaps[0].mapLabel).toBe('Entrance Level (EL)');
    expect(playMaps[0].sources.map((s) => s.fileName)).toEqual([redraw.fileName]);
  });

  it('keeps a separate map under the name the owner gave', () => {
    const links: Record<string, MapLinks> = {
      [extraWing.fileName]: { [mapLinkKey(1, extraWing.mapLabel)]: { mode: 'separate', target: null, name: 'West Wing' } },
    };
    const { playMaps, conflicts } = resolvePlayMaps([entrance, extraWing], links);
    expect(playMaps.map((m) => m.mapLabel)).toEqual(['Entrance Level (EL)', 'West Wing']);
    expect(conflicts).toEqual([]);
  });

  it('plays a map on its own when the map it was linked to is deleted', () => {
    const links: Record<string, MapLinks> = {
      [redraw.fileName]: { [mapLinkKey(1, redraw.mapLabel)]: { mode: 'replace', target } },
    };
    const { playMaps } = resolvePlayMaps([redraw], links);
    expect(playMaps.map((m) => m.mapLabel)).toEqual(['Entrance Level (EL)']);
    expect(playMaps[0].sources[0].fileName).toBe(redraw.fileName);
  });

  it('adds a section onto a replacement when both are chosen', () => {
    const redrawTarget = { fileName: redraw.fileName, pageNumber: 1, mapLabel: redraw.mapLabel };
    const links: Record<string, MapLinks> = {
      [redraw.fileName]: { [mapLinkKey(1, redraw.mapLabel)]: { mode: 'replace', target } },
      [extraWing.fileName]: { [mapLinkKey(1, extraWing.mapLabel)]: { mode: 'add', target: redrawTarget } },
    };
    const { playMaps, conflicts } = resolvePlayMaps([entrance, extraWing, redraw], links);
    expect(conflicts).toEqual([]);
    expect(playMaps).toHaveLength(1);
    expect(playMaps[0].sources.map((s) => s.fileName).sort()).toEqual([extraWing.fileName, redraw.fileName].sort());
  });
});

describe('playMapOfPosition', () => {
  it('finds the map holding the scanned map a position was saved on, even under a new name', () => {
    const links: Record<string, MapLinks> = {
      [extraWing.fileName]: { [mapLinkKey(1, extraWing.mapLabel)]: { mode: 'add', target } },
    };
    const { playMaps } = resolvePlayMaps([entrance, extraWing], links);
    const position = { fileName: extraWing.fileName, pageNumber: 1, mapLabel: 'Entrance Level (EL)' };
    expect(playMapOfPosition(playMaps, position)?.mapLabel).toBe('Entrance Level (EL)');
  });

  it('falls back to the saved name when its scanned map was replaced', () => {
    const links: Record<string, MapLinks> = {
      [redraw.fileName]: { [mapLinkKey(1, redraw.mapLabel)]: { mode: 'replace', target } },
    };
    const { playMaps } = resolvePlayMaps([entrance, redraw], links);
    const position = { fileName: entrance.fileName, pageNumber: 35, mapLabel: 'Entrance Level (EL)' };
    expect(playMapOfPosition(playMaps, position)?.sources[0].fileName).toBe(redraw.fileName);
  });
});
