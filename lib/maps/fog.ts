// lib/maps/fog.ts
// The fog-of-war map's shapes, worked out from the map scan's rooms (no AI,
// nothing stored beyond the explored list in lib/maps/explored.ts):
// - each explored room's own area: the part of the map nearer that room than
//   any other (up to the halfway line to each neighbour), capped at a size
//   worked out from how far apart the map's rooms are;
// - a band between two explored rooms that connect, so the corridors between
//   them show (a straight band, not the printed path);
// - a patch of fog kept over each hidden exit (secret door, false door, trap
//   door) of an explored room until it is found, on the wall the scan gives;
// - the party's current room's area, shown brighter than the rest.
// Positions are in the page image's pixels.

export const HIDDEN_VIAS = ['secret door', 'false door', 'trap door'] as const;
export type HiddenVia = (typeof HIDDEN_VIAS)[number];

export interface HiddenExit {
  /** The wall it is in ("west"), when the scan gave one. */
  direction: string | null;
  via: HiddenVia;
  /** The room it leads to ("13"), or "corridor" / "outside". */
  to: string;
  /** For a corridor: the rooms it reaches. */
  reaches: string[];
}

/** A room key as compared: "Room 13." and "13" are the same room. */
export function normKey(key: string): string {
  return key
    .trim()
    .toLowerCase()
    .replace(/^room\s+/, '')
    .replace(/[.:)]+$/, '');
}

/** One exit of a scanned room: where it leads and how. */
export interface RoomExit {
  direction: string | null;
  via: string;
  /** The room it leads to ("13"), or "corridor" / "outside". */
  to: string;
  /** For a corridor: the rooms it reaches. */
  reaches: string[];
}

const DIRECTIONS: Record<string, [number, number]> = {
  north: [0, -1],
  northeast: [Math.SQRT1_2, -Math.SQRT1_2],
  east: [1, 0],
  southeast: [Math.SQRT1_2, Math.SQRT1_2],
  south: [0, 1],
  southwest: [-Math.SQRT1_2, Math.SQRT1_2],
  west: [-1, 0],
  northwest: [-Math.SQRT1_2, -Math.SQRT1_2],
};

const EXIT_PART = /^(?:([a-z]+), )?(.+?) to (?:room )?(.+?)(?: leading to rooms? (.+))?$/i;

/**
 * The exits in a scanned room's text, from its "Exits:" line as
 * lib/rag/map-vision.ts writes it ("west, secret door to room 13; east, door
 * to corridor leading to rooms 5, 6"). Exits to another level are left out.
 */
export function parseExits(content: string): RoomExit[] {
  const line = content.split('\n').find((l) => l.startsWith('Exits: '));
  if (!line) return [];
  const exits: RoomExit[] = [];
  for (const part of line.slice('Exits: '.length).split('; ')) {
    const m = EXIT_PART.exec(part.trim());
    if (!m || / on /.test(m[3])) continue;
    const direction = m[1] && DIRECTIONS[m[1].toLowerCase()] ? m[1].toLowerCase() : null;
    const reaches = m[4]
      ? m[4]
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean)
      : [];
    exits.push({ direction, via: m[2].toLowerCase(), to: m[3].trim(), reaches });
  }
  return exits;
}

function isHiddenVia(via: string): via is HiddenVia {
  return (HIDDEN_VIAS as readonly string[]).includes(via);
}

/** The hidden exits among a room's exits. */
export function hiddenExitsOf(exits: RoomExit[]): HiddenExit[] {
  return exits.flatMap(({ direction, via, to, reaches }) =>
    isHiddenVia(via) ? [{ direction, via, to, reaches }] : []
  );
}

export interface FogRoom {
  key: string;
  x: number;
  y: number;
  /** Rooms joined by the scan (all exits). */
  connectsTo: string[];
  /** Its exits as read from the scan's text; empty when the text has none. */
  exits: RoomExit[];
}

export interface Point {
  x: number;
  y: number;
}

export interface Circle extends Point {
  r: number;
}

export interface Band {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
}

export interface Patch extends Circle {
  roomKey: string;
  exit: HiddenExit;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** An explored room's revealed area, as a polygon. */
export interface RoomArea {
  roomKey: string;
  points: Point[];
}

export interface FogShapes {
  areas: RoomArea[];
  bands: Band[];
  patches: Patch[];
  /** The party's current room's area on this page, shown brighter; null when elsewhere. */
  currentArea: RoomArea | null;
  /** The part of the page holding the map's rooms. */
  bounds: Box;
  /** The median distance between neighbouring rooms. */
  spacing: number;
  /** A room's nominal radius (where its walls, and hidden exits, are taken to be). */
  radius: number;
}

const norm = normKey;

/** The median distance from each room to its nearest neighbour. */
export function roomSpacing(rooms: Pick<FogRoom, 'x' | 'y'>[], fallback: number): number {
  if (rooms.length < 2) return fallback;
  const nearest = rooms.map((a) =>
    Math.min(...rooms.filter((b) => b !== a).map((b) => Math.hypot(a.x - b.x, a.y - b.y)))
  );
  nearest.sort((a, b) => a - b);
  const median = nearest[Math.floor(nearest.length / 2)];
  return median > 0 ? median : fallback;
}

/** Sides of the polygon a room's area starts from (its cap). */
const AREA_SIDES = 32;

/** The polygon cut down to the side of the line halfway between a and b that a is on. */
function keepNearer(polygon: Point[], a: Point, b: Point): Point[] {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const side = (p: Point) => (p.x - mx) * dx + (p.y - my) * dy;
  const out: Point[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i];
    const q = polygon[(i + 1) % polygon.length];
    const sp = side(p);
    const sq = side(q);
    if (sp <= 0) out.push(p);
    if ((sp < 0 && sq > 0) || (sp > 0 && sq < 0)) {
      const t = sp / (sp - sq);
      out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    }
  }
  return out;
}

/**
 * A room's area: the part of the map nearer this room than any other room
 * (each neighbour's halfway line bounds it), within a circle of radius cap.
 */
export function roomArea(room: Point, rooms: Point[], cap: number): Point[] {
  let polygon: Point[] = Array.from({ length: AREA_SIDES }, (_, i) => {
    const angle = (i / AREA_SIDES) * Math.PI * 2;
    return { x: room.x + Math.cos(angle) * cap, y: room.y + Math.sin(angle) * cap };
  });
  for (const other of rooms) {
    if (other.x === room.x && other.y === room.y) continue;
    polygon = keepNearer(polygon, room, other);
    if (polygon.length === 0) break;
  }
  return polygon;
}

/**
 * The fog's shapes for one map page.
 * explored: room keys explored on this page (lower case); isFound: whether a
 * room's hidden exit has been found; current: the party's room on this page.
 */
export function fogShapes(
  rooms: FogRoom[],
  options: {
    explored: Set<string>;
    isFound: (roomKey: string, exit: HiddenExit) => boolean;
    current: string | null;
    width: number;
    height: number;
  }
): FogShapes {
  const { explored, isFound, current, width, height } = options;
  const spacing = roomSpacing(rooms, Math.max(width, height) * 0.05);
  const radius = spacing * 0.6;
  const cap = spacing * 1.2;
  const isCurrent = (r: FogRoom) => current !== null && norm(r.key) === norm(current);
  const isOpen = (r: FogRoom) => explored.has(norm(r.key)) || isCurrent(r);
  const open = rooms.filter(isOpen);

  // Two rooms show as linked when an exit of either joins them that isn't
  // hidden, or is hidden and found. Without exits in the text, the scan's
  // connections stand.
  const hiddenFrom = (from: FogRoom, to: FogRoom) =>
    hiddenExitsOf(from.exits).some((e) => norm(e.to) === norm(to.key) && !isFound(from.key, e));
  const joins = (from: FogRoom, to: FogRoom) => {
    // No exits in this room's text: its scan connection stands, unless the
    // other room's own exit to it is a hidden one not yet found.
    if (from.exits.length === 0) {
      return from.connectsTo.some((k) => norm(k) === norm(to.key)) && !hiddenFrom(to, from);
    }
    return from.exits.some((e) => {
      const reaches =
        norm(e.to) === norm(to.key) || e.reaches.some((k) => norm(k) === norm(to.key));
      if (!reaches) return false;
      return (
        !isHiddenVia(e.via) ||
        isFound(from.key, { direction: e.direction, via: e.via, to: e.to, reaches: e.reaches })
      );
    });
  };

  const bands: Band[] = [];
  for (let i = 0; i < open.length; i++) {
    for (let j = i + 1; j < open.length; j++) {
      const [a, b] = [open[i], open[j]];
      if (joins(a, b) || joins(b, a))
        bands.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, width: spacing * 0.5 });
    }
  }

  const patches: Patch[] = [];
  for (const room of open) {
    for (const exit of hiddenExitsOf(room.exits)) {
      if (isFound(room.key, exit) || !exit.direction) continue;
      const [dx, dy] = DIRECTIONS[exit.direction];
      patches.push({
        x: room.x + dx * radius * 0.75,
        y: room.y + dy * radius * 0.75,
        r: radius * 0.45,
        roomKey: room.key,
        exit,
      });
    }
  }

  const areas: RoomArea[] = open.map((r) => ({ roomKey: r.key, points: roomArea(r, rooms, cap) }));

  const margin = spacing * 1.5;
  const xs = rooms.map((r) => r.x);
  const ys = rooms.map((r) => r.y);
  const x0 = Math.max(0, Math.min(...xs) - margin);
  const y0 = Math.max(0, Math.min(...ys) - margin);
  const x1 = Math.min(width, Math.max(...xs) + margin);
  const y1 = Math.min(height, Math.max(...ys) + margin);

  return {
    areas,
    bands,
    patches,
    currentArea: areas.find((a) => current !== null && norm(a.roomKey) === norm(current)) ?? null,
    bounds:
      rooms.length > 0
        ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
        : { x: 0, y: 0, width, height },
    spacing,
    radius,
  };
}

/**
 * The box around everything revealed, with a margin, at least minSize on
 * each side and kept inside the map's bounds where it fits. The whole map's
 * bounds when nothing is revealed.
 */
export function revealedBounds(shapes: FogShapes, minSize: number): Box {
  const points = [
    ...shapes.areas.flatMap((a) => a.points),
    ...shapes.bands.flatMap((b) => [
      { x: b.x1, y: b.y1 },
      { x: b.x2, y: b.y2 },
    ]),
  ];
  if (points.length === 0) return shapes.bounds;
  const margin = shapes.spacing * 0.25;
  const fit = (lo: number, hi: number, start: number, length: number): [number, number] => {
    let a = lo - margin;
    let b = hi + margin;
    const grow = Math.max(0, minSize - (b - a)) / 2;
    a -= grow;
    b += grow;
    const size = Math.min(b - a, length);
    const from = Math.min(Math.max(a, start), start + length - size);
    return [from, size];
  };
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const { bounds } = shapes;
  const [x, width] = fit(Math.min(...xs), Math.max(...xs), bounds.x, bounds.width);
  const [y, height] = fit(Math.min(...ys), Math.max(...ys), bounds.y, bounds.height);
  return { x, y, width, height };
}
