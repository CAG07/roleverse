// lib/rag/map-links.ts
// How uploaded maps combine into the maps used in play. Everything uploaded
// to Modules & Files is canon, so a later upload can extend or redraw a map
// from an earlier one: a map whose name matches a map in another upload is
// never merged or replaced on a guess. The owner chooses, per map, in the
// Modules & Files panel (saved in module_map_scans.map_links):
//
// - add:      the map is an extra section of the other one. Both play as one
//             map under the other's name; where both have a room number, the
//             newer upload's room is used.
// - replace:  the map is a redraw of the other one, which is hidden in play
//             (not deleted). The map takes the other's name.
// - separate: the map is its own map, under a name the owner gives.
//
// Until the owner chooses, a same-named map from a later upload plays as a
// separate map with its file name added, and nothing existing changes. A
// suggestion (from how many room numbers the two share) is shown, never
// applied on its own.
//
// Pure functions only: used by the panel in the browser and by the Game
// Master's map lookups on the server (lib/mcp/tools/map-rooms.ts).

import type { MapBox } from './map-images';

export type MapLinkMode = 'add' | 'replace' | 'separate';

/** One map as the scan saved it: file, page, and the label read for it. */
export interface MapRef {
  fileName: string;
  pageNumber: number;
  mapLabel: string;
}

export interface MapLink {
  mode: MapLinkMode;
  /** The map in another upload this one adds to or replaces (null for separate). */
  target: MapRef | null;
  /** For separate: the name to play it under. */
  name?: string;
}

/** A file's choices, keyed by mapLinkKey(pageNumber, mapLabel) of each of its maps. */
export type MapLinks = Record<string, MapLink>;

export function mapLinkKey(pageNumber: number, mapLabel: string): string {
  return `${pageNumber}|${mapLabel}`;
}

export interface ScannedMap extends MapRef {
  roomKeys: string[];
  legendBox: MapBox | null;
  /** When its file was uploaded (uploads are compared in this order); see uploadedAtOf. */
  uploadedAt: string;
}

export interface PlayMapSource extends MapRef {
  roomKeys: string[];
  legendBox: MapBox | null;
}

/** A map as used in play: one name, and the scanned maps (newest first) that make it up. */
export interface PlayMap {
  mapLabel: string;
  roomKeys: string[];
  sources: PlayMapSource[];
  /** Scanned maps this one replaces by the owner's choice (hidden in play). */
  replaces: MapRef[];
}

export interface MapConflict {
  /** The newer map, whose file holds the choice. */
  map: MapRef;
  /** The older map with the same name. */
  other: MapRef;
  /** Room numbers both have, and how many the older map has. */
  sharedRooms: number;
  otherRooms: number;
  suggestion: 'add' | 'replace';
  /** The name the newer map plays under until the owner chooses. */
  interimLabel: string;
}

/** Share of the older map's room numbers a redraw is expected to repeat. */
const REPLACE_OVERLAP = 0.6;

export function normalizeMapLabel(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** "Room 19", "19.", " 19? " → "19"; letters compare case-insensitively. */
export function normalizeRoomKey(key: string): string {
  return key
    .trim()
    .toLowerCase()
    .replace(/^(room|area)\s+/, '')
    .replace(/[.?]+$/, '')
    .trim();
}

/** A storage name without its upload time prefix, for showing to people. */
export function displayFileName(fileName: string): string {
  return fileName.replace(/^\d+-/, '');
}

/**
 * When a file was uploaded: the upload time the panel puts at the front of
 * every storage name ("1733400000000-module.pdf"), or the fallback (the
 * file's first map scan) for a name without one.
 */
export function uploadedAtOf(fileName: string, fallback: string): string {
  const match = fileName.match(/^(\d{10,})-/);
  if (!match) return fallback;
  const time = new Date(Number(match[1]));
  return Number.isNaN(time.getTime()) ? fallback : time.toISOString();
}

function refId(ref: MapRef): string {
  return `${ref.fileName}|${ref.pageNumber}|${ref.mapLabel}`;
}

export function sameMap(a: MapRef, b: MapRef): boolean {
  return a.fileName === b.fileName && a.pageNumber === b.pageNumber && a.mapLabel === b.mapLabel;
}

/** How many of the older map's room numbers the newer one also has. */
export function sharedRoomCount(newer: string[], older: string[]): number {
  const newerKeys = new Set(newer.map(normalizeRoomKey));
  return new Set(older.map(normalizeRoomKey).filter((k) => newerKeys.has(k))).size;
}

export function suggestLink(newer: string[], older: string[]): 'add' | 'replace' {
  const olderCount = new Set(older.map(normalizeRoomKey)).size;
  return olderCount > 0 && sharedRoomCount(newer, older) / olderCount >= REPLACE_OVERLAP ? 'replace' : 'add';
}

/** Labels close enough to be the same map read twice: equal, or one inside the other, once normalised. */
function labelsMatch(a: string, b: string): boolean {
  const x = normalizeMapLabel(a);
  const y = normalizeMapLabel(b);
  return x !== '' && y !== '' && (x === y || x.includes(y) || y.includes(x));
}

/**
 * The owner's saved choice for one of a file's maps. A re-read can word the
 * map's title a little differently ("Entrance Level (EL)" / "Entrance Level"),
 * so when the exact key is gone, a single choice on the same page with a
 * matching title is used.
 */
export function findLink(
  links: MapLinks | undefined,
  pageNumber: number,
  mapLabel: string
): { key: string; link: MapLink } | null {
  if (!links) return null;
  const exactKey = mapLinkKey(pageNumber, mapLabel);
  if (links[exactKey]) return { key: exactKey, link: links[exactKey] };
  const near = Object.entries(links).filter(([key]) => {
    const split = key.indexOf('|');
    return Number(key.slice(0, split)) === pageNumber && labelsMatch(key.slice(split + 1), mapLabel);
  });
  return near.length === 1 ? { key: near[0][0], link: near[0][1] } : null;
}

/** The scanned map a saved reference points to: exactly, or a single same-page map whose title matches. */
export function findMap<T extends MapRef>(maps: T[], ref: MapRef): T | undefined {
  const exact = maps.find((m) => sameMap(m, ref));
  if (exact) return exact;
  const near = maps.filter(
    (m) => m.fileName === ref.fileName && m.pageNumber === ref.pageNumber && labelsMatch(m.mapLabel, ref.mapLabel)
  );
  return near.length === 1 ? near[0] : undefined;
}

function byUpload(a: ScannedMap, b: ScannedMap): number {
  return a.uploadedAt.localeCompare(b.uploadedAt) || a.fileName.localeCompare(b.fileName) || a.pageNumber - b.pageNumber;
}

/**
 * Applies the owner's choices to every scanned map: the maps used in play,
 * and the same-name clashes still waiting for a choice.
 */
export function resolvePlayMaps(
  maps: ScannedMap[],
  linksByFile: Record<string, MapLinks>
): { playMaps: PlayMap[]; conflicts: MapConflict[] } {
  const ordered = [...maps].sort(byUpload);
  const byId = new Map(ordered.map((m) => [refId(m), m]));
  const parent = new Map<string, string>();
  const replaced = new Map<string, string>(); // replacement id → the id it replaced
  const hidden = new Set<string>();
  const ownName = new Map<string, string>();
  const linked = new Set<string>();

  for (const m of ordered) {
    const link = findLink(linksByFile[m.fileName], m.pageNumber, m.mapLabel)?.link;
    if (!link) continue;
    const id = refId(m);
    if (link.mode === 'separate') {
      linked.add(id);
      ownName.set(id, link.name?.trim() || `${m.mapLabel} (${displayFileName(m.fileName)})`);
      continue;
    }
    const target = link.target ? findMap(ordered, link.target) : undefined;
    if (!target || refId(target) === id) continue; // the other map is gone: play this one on its own
    linked.add(id);
    const targetId = refId(target);
    if (link.mode === 'add') {
      parent.set(id, targetId);
    } else {
      hidden.add(targetId);
      parent.set(targetId, id);
      replaced.set(id, targetId);
    }
  }

  const root = (id: string): string => {
    const seen = new Set<string>();
    let current = id;
    while (parent.has(current) && !seen.has(current)) {
      seen.add(current);
      current = parent.get(current)!;
    }
    return current;
  };
  const labelOf = (id: string, seen = new Set<string>()): string => {
    if (ownName.has(id)) return ownName.get(id)!;
    const was = replaced.get(id);
    if (was && !seen.has(was)) {
      seen.add(id);
      return labelOf(was, seen);
    }
    return byId.get(id)!.mapLabel;
  };

  // Group every visible map under its root, oldest first.
  const groups = new Map<string, ScannedMap[]>();
  for (const m of ordered) {
    const id = refId(m);
    if (hidden.has(id)) continue;
    const r = root(id);
    groups.set(r, [...(groups.get(r) ?? []), m]);
  }

  /** Every map these members replaced, along a chain of replacements. */
  const replacedBy = (members: ScannedMap[]): ScannedMap[] => {
    const found: ScannedMap[] = [];
    const pending = members.map(refId);
    const seen = new Set<string>();
    while (pending.length > 0) {
      const was = replaced.get(pending.pop()!);
      if (!was || seen.has(was)) continue;
      seen.add(was);
      found.push(byId.get(was)!);
      pending.push(was);
    }
    return found;
  };

  interface Group {
    rootId: string;
    label: string;
    members: ScannedMap[]; // oldest first
    replaces: ScannedMap[];
    /** The oldest upload in the group, replaced maps included: a redraw keeps its original's place. */
    oldest: ScannedMap;
  }
  const grouped: Group[] = [...groups.entries()].map(([rootId, members]) => {
    const replaces = replacedBy(members);
    return {
      rootId,
      label: labelOf(rootId),
      members,
      replaces,
      oldest: [...members, ...replaces].sort(byUpload)[0],
    };
  });

  // Same name still clashing: the oldest keeps the name, later ones get their
  // file name added (and a number, if that is taken too), and an unchosen
  // clash is reported. Every map in play ends up with its own name.
  const conflicts: MapConflict[] = [];
  const holderOf = new Map<string, Group>(); // name in play → the map holding it
  const freeName = (base: string): string => {
    let name = base;
    for (let n = 2; holderOf.has(normalizeMapLabel(name)); n++) name = `${base} ${n}`;
    return name;
  };
  for (const group of [...grouped].sort((a, b) => byUpload(a.oldest, b.oldest))) {
    const first = holderOf.get(normalizeMapLabel(group.label));
    if (!first) {
      holderOf.set(normalizeMapLabel(group.label), group);
      continue;
    }
    const newest = group.members[group.members.length - 1];
    const interimLabel = freeName(`${group.label} (${displayFileName(newest.fileName)})`);
    holderOf.set(normalizeMapLabel(interimLabel), group);
    if (!linked.has(group.rootId)) {
      const older = first.members[0];
      const newer = byId.get(group.rootId)!;
      const olderKeys = first.members.flatMap((m) => m.roomKeys);
      conflicts.push({
        map: { fileName: newer.fileName, pageNumber: newer.pageNumber, mapLabel: newer.mapLabel },
        other: { fileName: older.fileName, pageNumber: older.pageNumber, mapLabel: older.mapLabel },
        sharedRooms: sharedRoomCount(newer.roomKeys, olderKeys),
        otherRooms: new Set(olderKeys.map(normalizeRoomKey)).size,
        suggestion: suggestLink(newer.roomKeys, olderKeys),
        interimLabel,
      });
    }
    group.label = interimLabel;
  }

  const playMaps: PlayMap[] = grouped.map((group) => {
    const roomKeys: string[] = [];
    const seen = new Set<string>();
    for (const m of group.members) {
      for (const key of m.roomKeys) {
        const k = normalizeRoomKey(key);
        if (!seen.has(k)) {
          seen.add(k);
          roomKeys.push(key);
        }
      }
    }
    return {
      mapLabel: group.label,
      roomKeys,
      replaces: group.replaces.map((m) => ({ fileName: m.fileName, pageNumber: m.pageNumber, mapLabel: m.mapLabel })),
      sources: [...group.members].reverse().map((m) => ({
        fileName: m.fileName,
        pageNumber: m.pageNumber,
        mapLabel: m.mapLabel,
        roomKeys: m.roomKeys,
        legendBox: m.legendBox,
      })),
    };
  });
  playMaps.sort((a, b) => {
    const oldest = (p: PlayMap) => p.sources[p.sources.length - 1];
    const ma = byId.get(refId(oldest(a)))!;
    const mb = byId.get(refId(oldest(b)))!;
    return byUpload(ma, mb);
  });
  return { playMaps, conflicts };
}

/** The newest source of a play map that has this room, or null. */
export function sourceWithRoom(map: PlayMap, roomKey: string): PlayMapSource | null {
  const key = normalizeRoomKey(roomKey);
  return map.sources.find((s) => s.roomKeys.some((k) => normalizeRoomKey(k) === key)) ?? null;
}

/**
 * The play map a saved position is on: the map holding the exact scanned map
 * it was saved on, or the map that replaced it by the owner's choice. Null
 * when that scanned map is gone (its upload was deleted): the party is not
 * moved onto some other map that happens to share the name.
 */
export function playMapOfPosition(
  maps: PlayMap[],
  position: { fileName: string; pageNumber: number; mapLabel: string; sourceLabel?: string }
): PlayMap | null {
  const saved: MapRef = {
    fileName: position.fileName,
    pageNumber: position.pageNumber,
    mapLabel: position.sourceLabel ?? position.mapLabel,
  };
  return (
    maps.find((m) => m.sources.some((s) => sameMap(s, saved))) ??
    maps.find((m) => m.replaces.some((r) => sameMap(r, saved))) ??
    null
  );
}

/**
 * Whether a map row from search (a map overview or a room) is part of a map
 * in play: its scanned map wasn't replaced, and for a room, no newer sheet of
 * the same map has that room number.
 */
export function isMapRowInPlay(maps: PlayMap[], metadata: Record<string, unknown>): boolean {
  if (typeof metadata.title !== 'string' || typeof metadata.mapLabel !== 'string') return false;
  const row: MapRef = { fileName: metadata.title, pageNumber: Number(metadata.pageNumber), mapLabel: metadata.mapLabel };
  const map = maps.find((m) => m.sources.some((s) => sameMap(s, row)));
  if (!map) return false;
  if (typeof metadata.roomKey !== 'string') return true;
  const winner = sourceWithRoom(map, metadata.roomKey);
  return winner === null || sameMap(winner, row);
}

function toBox(value: unknown): MapBox | null {
  if (typeof value !== 'object' || value === null) return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  return [x, y, width, height].every((n) => typeof n === 'number')
    ? { x: x as number, y: y as number, width: width as number, height: height as number }
    : null;
}

/**
 * A scanned map from a map-overview row's metadata, or null when it isn't one.
 * uploadedAt comes from the file's map scan (module_map_scans.created_at).
 */
export function scannedMapFromMetadata(metadata: Record<string, unknown>, uploadedAt: string): ScannedMap | null {
  if (typeof metadata.mapLabel !== 'string' || typeof metadata.title !== 'string') return null;
  return {
    fileName: metadata.title,
    pageNumber: Number(metadata.pageNumber),
    mapLabel: metadata.mapLabel,
    roomKeys: Array.isArray(metadata.roomKeys) ? metadata.roomKeys.map(String) : [],
    legendBox: toBox(metadata.legendBox),
    uploadedAt,
  };
}
