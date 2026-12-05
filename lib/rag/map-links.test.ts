// lib/rag/map-links.test.ts
import { describe, expect, it } from 'vitest';

import {
  findLink,
  isMapRowInPlay,
  mapLinkKey,
  playMapOfPosition,
  resolvePlayMaps,
  sourceWithRoom,
  suggestLink,
  uploadedAtOf,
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

describe('map names and upload order', () => {
  it('gives every same-named upload its own name, even uploads of the same file name', () => {
    const level = (stamp: string, at: string) => map(`${stamp}-Level.png`, 'Level', ['1'], at);
    const { playMaps } = resolvePlayMaps(
      [
        level('1000000000001', '2026-12-01T00:00:00Z'),
        level('1000000000002', '2026-12-02T00:00:00Z'),
        level('1000000000003', '2026-12-03T00:00:00Z'),
      ],
      {}
    );
    expect(playMaps.map((m) => m.mapLabel)).toEqual(['Level', 'Level (Level.png)', 'Level (Level.png) 2']);
  });

  it('reads the upload time from the storage name', () => {
    expect(uploadedAtOf('1733400000000-module.pdf', 'fallback')).toBe(new Date(1733400000000).toISOString());
    expect(uploadedAtOf('module.pdf', 'fallback')).toBe('fallback');
  });
});

describe('deleted uploads and stale rows', () => {
  it("doesn't move the party onto another same-named map when its own upload is deleted", () => {
    const { playMaps } = resolvePlayMaps([extraWing], {});
    const position = { fileName: entrance.fileName, pageNumber: 35, mapLabel: 'Entrance Level (EL)' };
    expect(playMaps[0].mapLabel).toBe('Entrance Level (EL)');
    expect(playMapOfPosition(playMaps, position)).toBeNull();
  });

  it("leaves out rows of a replaced map, and a room a newer sheet redraws", () => {
    const replaceLinks: Record<string, MapLinks> = {
      [redraw.fileName]: { [mapLinkKey(1, redraw.mapLabel)]: { mode: 'replace', target } },
    };
    const replacedMaps = resolvePlayMaps([entrance, redraw], replaceLinks).playMaps;
    const row = (m: ScannedMap, roomKey?: string) => ({
      title: m.fileName,
      pageNumber: m.pageNumber,
      mapLabel: m.mapLabel,
      ...(roomKey ? { roomKey } : {}),
    });
    expect(isMapRowInPlay(replacedMaps, row(entrance, '14'))).toBe(false);
    expect(isMapRowInPlay(replacedMaps, row(redraw, '14'))).toBe(true);

    const overlap = map('400-Entrance_Level.png', 'Entrance Level (EL)', ['14', '50'], '2026-12-07T00:00:00Z');
    const addLinks: Record<string, MapLinks> = {
      [overlap.fileName]: { [mapLinkKey(1, overlap.mapLabel)]: { mode: 'add', target } },
    };
    const addedMaps = resolvePlayMaps([entrance, overlap], addLinks).playMaps;
    expect(isMapRowInPlay(addedMaps, row(entrance, '14'))).toBe(false);
    expect(isMapRowInPlay(addedMaps, row(overlap, '14'))).toBe(true);
    expect(isMapRowInPlay(addedMaps, row(entrance, '19'))).toBe(true);
    expect(isMapRowInPlay(addedMaps, row(entrance))).toBe(true);
  });
});

describe('choices across re-reads and later uploads', () => {
  it('keeps a choice when a re-read words the map title a little differently', () => {
    const links: MapLinks = { [mapLinkKey(1, 'Entrance Level (EL)')]: { mode: 'replace', target } };
    expect(findLink(links, 1, 'Entrance Level')?.link.mode).toBe('replace');
    expect(findLink(links, 2, 'Entrance Level')).toBeNull();
    expect(findLink(links, 1, 'Upper Level')).toBeNull();

    const reread = { ...redraw, mapLabel: 'Entrance Level' };
    const movedTarget = { ...entrance, mapLabel: 'Entrance Level EL' };
    const { playMaps } = resolvePlayMaps([movedTarget, reread], {
      [redraw.fileName]: { [mapLinkKey(1, 'Entrance Level (EL)')]: { mode: 'replace', target } },
    });
    expect(playMaps).toHaveLength(1);
    expect(playMaps[0].sources[0].fileName).toBe(redraw.fileName);
  });

  it("keeps a replacement's name when an unchosen same-named upload came between", () => {
    const between = map('150-Entrance_Level.png', 'Entrance Level (EL)', ['60'], '2026-11-01T00:00:00Z');
    const { playMaps, conflicts } = resolvePlayMaps([entrance, between, redraw], {
      [redraw.fileName]: { [mapLinkKey(1, redraw.mapLabel)]: { mode: 'replace', target } },
    });
    const byFile = (f: string) => playMaps.find((m) => m.sources[0].fileName === f)!;
    expect(byFile(redraw.fileName).mapLabel).toBe('Entrance Level (EL)');
    expect(byFile(between.fileName).mapLabel).toBe('Entrance Level (EL) (Entrance_Level.png)');
    expect(conflicts.map((c) => c.map.fileName)).toEqual([between.fileName]);
  });
});
