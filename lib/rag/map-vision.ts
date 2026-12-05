// lib/rag/map-vision.ts
// Upload-time vision calls that find a module's map pages and read each map
// into structured, retrievable text — including labels baked into the map
// image itself, which is the only place some of that information exists.
//
// Two steps:
// 1. classifyMapPages — every page goes in as a small thumbnail (20 per call,
//    Haiku) and Claude says which pages hold maps. Cheap, and finds a map
//    wherever it sits in the PDF and however much text surrounds it.
// 2. transcribeMapPage — one call per map page with the full page plus four
//    zoomed tiles, using the vision model. A page can hold more than one map
//    (Palace of the Silver Princess prints the Upper Level and the Guard Tower
//    Level side by side, both numbering rooms from 1), so each map on the page
//    comes back separately and room numbers are never merged across maps.
// 3. Every room is then checked on its own, wall by wall, against a close-up
//    of the map (lib/rag/map-room-check.ts, using checkRoomPrompt and
//    parseCheckedRoom here), because one reading of a 40-room page misses
//    doors, stairs and features.
//
// Runs once per upload, never per turn. The Game Master reads the picture
// first and these notes second (see the "Map Layout Reading" prompt block in
// lib/mcp/agents/game-master.ts); reading uses the vision model at high effort
// because play depends on it.

import Anthropic from '@anthropic-ai/sdk';
import type { MapPageImages, PageImage } from './pdf-pages';
import type { MapBox } from './map-images';
import { UserFacingError } from '@/lib/security/client-error';

function getRequiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} environment variable is required`);
  return value;
}

function getClient(): Anthropic {
  return new Anthropic({ apiKey: getRequiredEnv('ANTHROPIC_API_KEY') });
}

const CLASSIFY_BATCH_SIZE = 20;
const CLASSIFY_ATTEMPTS = 2;
const CLASSIFY_MAX_TOKENS = 2000;

/** Room for the model's thinking plus a 60-room level with exits and corridor
 * routes; a cut-off answer can't be parsed at all. Thinking counts toward
 * this on current models, so it is far above the answer's own size. */
const TRANSCRIBE_MAX_TOKENS = 48_000;

const CLASSIFY_PROMPT = `These are thumbnails of pages from a tabletop RPG module PDF, each preceded by its page number. For each page, decide whether it contains a map or floorplan of a dungeon, building, or area with keyed locations (numbered or lettered rooms or areas). Cover art, character or monster illustrations, decorative pages, and text-only pages are not maps, even if they show a small decorative sketch.

Respond with ONLY a JSON array (no markdown fences, no commentary), one entry per page shown:
[{"page": number, "is_map": boolean}]`;

const TRANSCRIBE_PROMPT = `The images above are one page from a tabletop RPG module PDF (or one uploaded map image): the full page, then four zoomed, overlapping tiles of the same page for reading small numbers and symbols. A page may hold MORE THAN ONE map (for example two dungeon levels side by side). Treat each map separately: room numbers often repeat between maps and must never be mixed.

First find the map's printed legend (key), if it has one, and learn its symbols: doors, double doors, secret doors, false doors, trap doors, portcullises, stairs up, stairs down, archways, windows, statues, curtains and anything else it lists. Read every room with those symbols.

Directions: north is the top of the page unless the map prints a compass rose pointing elsewhere.

Respond with ONLY one JSON object (no markdown fences, no commentary) matching exactly this shape:

{
  "maps": [
    {
      "map_label": string,                 // the map's printed title, e.g. "Entrance Level (EL)"; describe it briefly if untitled
      "legend_box": { "x": number, "y": number, "width": number, "height": number } | null, // where this map's legend is printed on the FULL page: left, top, width and height as shares of the page (0 to 1); null if it has no legend
      "rooms": [
        {
          "key": string,                   // the room's number or letter exactly as printed
          "position": { "x": number, "y": number }, // where the room's number sits on the FULL page: x from 0 (left edge) to 1 (right edge), y from 0 (top edge) to 1 (bottom edge)
          "notes": string,                 // up to three sentences: shape and size, then every legend symbol in or at the room (statues, pools, pillars, trap doors, curtains, stairs) and which wall or end it is at
          "exits": [
            {
              "to": string,                // an adjacent room key on THIS map, or "corridor" / "outside"
              "via": string,               // one of: open, door, double door, secret door, false door, portcullis, archway, curtain, stairs up, stairs down, trap door, other
              "direction": string | null,  // the wall the exit is in: north, northeast, east, southeast, south, southwest, west or northwest
              "to_level": string | null,   // only when this exit leads to ANOTHER map, e.g. "Upper Level (UL)"
              "reaches": string[]          // only for "corridor" exits: the room keys on THIS map that the corridor and its branches lead to, nearest first; [] otherwise
            }
          ]
        }
      ],
      "level_connections": string[],       // markers linking to other maps, e.g. "UL marker beside room 33 leads to the Upper Level"
      "other_visible_text": string[]       // legend entries, scale, compass and other notes printed on this map
    }
  ]
}

Rules:
- Include every numbered or lettered location you can see, even if you are unsure of its exits.
- Go round every wall of every room, including diagonal walls, and list each door, opening, archway and stair in it; a missed door makes the room unreachable in play.
- Cave passages, tunnels and natural openings are corridors too, however wide or irregular.
- When the way out of a room, or the corridor beyond it, has stairs, set "via" to "stairs up" or "stairs down" (going away from the room), and say in the notes where the stairs run and what is at each end (for example "a stair climbs north from the northwest corner to a door at the top").
- Only list an exit you can actually see on the map. When a room opens onto an unnumbered corridor, use "corridor" and follow that corridor on the map: along every branch, to every door, junction, stair and dead end. List in "reaches" each room it leads to, nearest first, stopping at each room (do not continue through rooms). In the room's notes, say which way the corridor runs and where it turns or branches (for example "the east exit opens on an east-west corridor; a branch runs north past room 6, and the corridor ends at room 15").
- Give every room a position, measured on the full page image (not a tile), even if approximate.
- Do not guess. If a number is hard to read, give your best reading followed by "?" (for example "2?").
- If the page holds no map, respond {"maps": []}.`;

/** Room for the model's thinking plus one room's wall-by-wall answer. */
const CHECK_MAX_TOKENS = 24_000;

/**
 * The prompt for checking one room on its own (see map-room-check.ts). The
 * images before it are a close-up and a wider view with the room's number
 * circled in red, then the legend when there is one.
 */
export function checkRoomPrompt(input: {
  mapLabel: string;
  roomKey: string;
  firstReading: string;
  claimsFromOthers: string[];
  hasLegend: boolean;
}): string {
  const claims =
    input.claimsFromOthers.length > 0
      ? `\nOther rooms' readings say:\n${input.claimsFromOthers.map((c) => `- ${c}`).join('\n')}\nCheck each of these on the map: confirm it or leave it out.\n`
      : '';
  return `The images above show Room ${input.roomKey} on the map "${input.mapLabel}" from a tabletop RPG module: first a close-up, then a wider view for following corridors${input.hasLegend ? ', then the map\'s printed legend' : ''}. A red circle marks the room's number in both views (if the circle misses the number, find the printed "${input.roomKey}" yourself).

A first, quick reading of the whole page recorded this for the room, and it may be wrong or incomplete:

${input.firstReading}
${claims}
Read the room again, carefully, from the map itself.${input.hasLegend ? ' Use the legend to identify every symbol.' : ''} North is the top of the image unless the map prints a compass rose pointing elsewhere. Go round the room's outline wall by wall (north, northeast, east, southeast, south, southwest, west, northwest; skip walls the room doesn't have) and note every door, secret door, opening, archway, portcullis, window, curtain and stair in each. Follow each way out to where it leads: along corridors, cave passages and stairs, to the next rooms, junctions and dead ends. Note every symbol inside the room and where it is.

Respond with ONLY one JSON object (no markdown fences, no commentary):

{
  "key": "${input.roomKey}",
  "notes": string,      // up to four sentences: shape and size, every feature and symbol in the room and which wall or end it is at, and where stairs run and what is at each end
  "walls": [ { "wall": string, "what": string } ],  // one entry per wall the room has, e.g. { "wall": "northwest", "what": "a door at the top of a stair climbing north" } or { "wall": "south", "what": "solid" }
  "exits": [
    {
      "to": string,                // an adjacent room key on this map, or "corridor" / "outside"
      "via": string,               // one of: open, door, double door, secret door, false door, portcullis, archway, curtain, stairs up, stairs down, trap door, other
      "direction": string | null,  // the wall it is in
      "to_level": string | null,   // only when it leads to ANOTHER map
      "reaches": string[]          // for "corridor" exits: the rooms the corridor and its branches lead to, nearest first; [] otherwise
    }
  ],
  "number_in_closeup": { "x": number, "y": number } | null  // ONLY if the red circle is not on the room's number: where the number actually is in the close-up, 0 to 1 from its top-left; otherwise null
}

Only list what you can see. Do not guess.`;
}

export interface MapExit {
  to: string;
  via: string;
  direction: string | null;
  toLevel: string | null;
  /** For a corridor exit: the rooms on this map the corridor leads to, nearest first. */
  reaches: string[];
}

export interface MapWall {
  wall: string;
  what: string;
}

export interface MapRoom {
  key: string;
  notes: string;
  exits: MapExit[];
  /** Wall by wall, from the room check; empty until the room has been checked. */
  walls: MapWall[];
  /** Where the room sits on the page (0-1 from the top-left corner); null if not given. */
  position: { x: number; y: number } | null;
}

function asPosition(value: unknown): MapRoom['position'] {
  if (typeof value !== 'object' || value === null) return null;
  const { x, y } = value as Record<string, unknown>;
  // Only real numbers: Number(null), Number('') and Number(false) are all 0,
  // which would place the room in the top-left corner.
  if (typeof x !== 'number' || typeof y !== 'number') return null;
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { x, y };
}

export interface MapTranscription {
  pageNumber: number;
  mapLabel: string;
  rooms: MapRoom[];
  levelConnections: string[];
  otherVisibleText: string[];
  /** Where the map's legend is printed on the page (0-1), when it has one. */
  legendBox: MapBox | null;
}

export interface MapPageReading {
  /** Null when the reply couldn't be read (an API error, or JSON cut off at the output limit). */
  maps: MapTranscription[] | null;
  /** True when the model hit its output limit — rooms may be missing. */
  truncated: boolean;
}

/** Strips an optional ```json fence the model may add despite instructions not to. */
function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  return fenced ? fenced[1] : trimmed;
}

function asString(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number') return String(value);
  return null;
}

function asStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(asString).filter((s): s is string => s !== null) : [];
}

function textOf(response: Anthropic.Messages.Message): string {
  return response.content
    .filter((block): block is Anthropic.Messages.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

function imageBlock(pngBase64: string): Anthropic.Messages.ImageBlockParam {
  return { type: 'image', source: { type: 'base64', media_type: 'image/png', data: pngBase64 } };
}

/** Parses the classification reply into the page numbers Claude marked as maps. */
export function parseMapPageClassification(text: string): number[] {
  const parsed: unknown = JSON.parse(stripCodeFence(text));
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((entry): entry is { page: number; is_map: boolean } =>
      typeof entry === 'object' && entry !== null && (entry as { is_map?: unknown }).is_map === true
    )
    .map((entry) => Number(entry.page))
    .filter((page) => Number.isInteger(page) && page > 0);
}

/**
 * Returns the page numbers that hold maps, in page order. A batch that fails
 * is retried once; if it fails again the whole scan fails, so a partial scan
 * is never reported as complete (and the caller keeps the existing map data).
 */
export async function classifyMapPages(thumbnails: PageImage[]): Promise<number[]> {
  const model = getRequiredEnv('ANTHROPIC_HAIKU_MODEL');
  const client = getClient();
  const mapPages = new Set<number>();

  for (let i = 0; i < thumbnails.length; i += CLASSIFY_BATCH_SIZE) {
    const batch = thumbnails.slice(i, i + CLASSIFY_BATCH_SIZE);
    const content: Anthropic.Messages.ContentBlockParam[] = batch.flatMap((t) => [
      { type: 'text' as const, text: `Page ${t.pageNumber}:` },
      imageBlock(t.pngBase64),
    ]);
    content.push({ type: 'text', text: CLASSIFY_PROMPT });

    const batchPages = new Set(batch.map((t) => t.pageNumber));
    let lastError: unknown;
    let classified = false;
    for (let attempt = 1; attempt <= CLASSIFY_ATTEMPTS && !classified; attempt++) {
      try {
        const response = await client.messages.create({
          model,
          max_tokens: CLASSIFY_MAX_TOKENS,
          thinking: { type: 'disabled' },
          messages: [{ role: 'user', content }],
        });
        for (const page of parseMapPageClassification(textOf(response))) {
          if (batchPages.has(page)) mapPages.add(page);
        }
        classified = true;
      } catch (err) {
        lastError = err;
      }
    }
    if (!classified) {
      const first = batch[0].pageNumber;
      const last = batch[batch.length - 1].pageNumber;
      console.warn(`[map-vision] Failed to classify pages ${first}-${last}:`, lastError);
      throw new UserFacingError(`Could not check pages ${first} to ${last} for maps. Try Re-scan maps.`);
    }
  }

  return [...mapPages].sort((a, b) => a - b);
}

function asBox(value: unknown): MapBox | null {
  if (typeof value !== 'object' || value === null) return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  if ([x, y, width, height].some((n) => typeof n !== 'number' || !Number.isFinite(n))) return null;
  const box = { x: x as number, y: y as number, width: width as number, height: height as number };
  if (box.x < 0 || box.y < 0 || box.width <= 0 || box.height <= 0) return null;
  if (box.x + box.width > 1.01 || box.y + box.height > 1.01) return null;
  return box;
}

function parseExits(value: unknown, key: string): MapExit[] {
  return (Array.isArray(value) ? value : []).flatMap((rawExit): MapExit[] => {
    if (typeof rawExit !== 'object' || rawExit === null) return [];
    const exit = rawExit as Record<string, unknown>;
    const to = asString(exit.to);
    if (!to) return [];
    return [
      {
        to,
        via: asString(exit.via) ?? 'open',
        direction: asString(exit.direction),
        toLevel: asString(exit.to_level),
        reaches: asStringList(exit.reaches).filter((reached) => reached !== key),
      },
    ];
  });
}

function parseWalls(value: unknown): MapWall[] {
  return (Array.isArray(value) ? value : []).flatMap((raw): MapWall[] => {
    if (typeof raw !== 'object' || raw === null) return [];
    const wall = asString((raw as Record<string, unknown>).wall);
    const what = asString((raw as Record<string, unknown>).what);
    return wall && what ? [{ wall, what }] : [];
  });
}

/** Parses and normalises the transcription reply; throws on unparseable JSON. */
export function parseMapTranscription(text: string, pageNumber: number): MapTranscription[] {
  const parsed = JSON.parse(stripCodeFence(text)) as { maps?: unknown };
  if (!Array.isArray(parsed.maps)) return [];

  return parsed.maps.flatMap((rawMap, index): MapTranscription[] => {
    if (typeof rawMap !== 'object' || rawMap === null) return [];
    const map = rawMap as Record<string, unknown>;
    const rooms = (Array.isArray(map.rooms) ? map.rooms : []).flatMap((rawRoom): MapRoom[] => {
      if (typeof rawRoom !== 'object' || rawRoom === null) return [];
      const room = rawRoom as Record<string, unknown>;
      const key = asString(room.key);
      if (!key) return [];
      return [
        {
          key,
          notes: asString(room.notes) ?? '',
          exits: parseExits(room.exits, key),
          walls: [],
          position: asPosition(room.position),
        },
      ];
    });
    if (rooms.length === 0) return [];

    return [
      {
        pageNumber,
        mapLabel: asString(map.map_label) ?? `Untitled map ${index + 1} (page ${pageNumber})`,
        rooms,
        levelConnections: asStringList(map.level_connections),
        otherVisibleText: asStringList(map.other_visible_text),
        legendBox: asBox(map.legend_box),
      },
    ];
  });
}

export interface CheckedRoom {
  notes: string;
  exits: MapExit[];
  walls: MapWall[];
  /** Where the number really is in the close-up (0-1), when the ring missed it. */
  numberInCloseup: { x: number; y: number } | null;
}

/** Parses a room check reply; throws on unparseable JSON. */
export function parseCheckedRoom(text: string, key: string): CheckedRoom {
  const room = JSON.parse(stripCodeFence(text)) as Record<string, unknown>;
  if (typeof room !== 'object' || room === null) throw new Error('The room check reply is not an object.');
  return {
    notes: asString(room.notes) ?? '',
    exits: parseExits(room.exits, key),
    walls: parseWalls(room.walls),
    numberInCloseup: asPosition(room.number_in_closeup),
  };
}

/**
 * One room check call (see map-room-check.ts): the images and the prompt go
 * in, the reply's text comes out. Streamed at high effort, like the page read.
 */
export async function runRoomCheck(
  content: Anthropic.Messages.ContentBlockParam[]
): Promise<{ text: string; truncated: boolean }> {
  const response = await getClient()
    .messages.stream({
      model: getRequiredEnv('ANTHROPIC_VISION_MODEL'),
      max_tokens: CHECK_MAX_TOKENS,
      output_config: { effort: 'high' },
      messages: [{ role: 'user', content }],
    })
    .finalMessage();
  return { text: textOf(response), truncated: response.stop_reason === 'max_tokens' };
}

/**
 * Reads every map on one page. maps is null on an API or parse failure
 * (logged, never fatal to the rest of the upload); truncated is kept either way.
 */
export async function transcribeMapPage(images: MapPageImages): Promise<MapPageReading> {
  const { pageNumber } = images;
  try {
    const content: Anthropic.Messages.ContentBlockParam[] = [
      { type: 'text', text: 'Full page:' },
      imageBlock(images.fullPagePngBase64),
      ...images.tiles.flatMap((tile) => [
        { type: 'text' as const, text: `Zoomed tile, ${tile.position} of the same page:` },
        imageBlock(tile.pngBase64),
      ]),
      { type: 'text', text: TRANSCRIBE_PROMPT },
    ];

    // Streamed: a request this large must stream. High effort, since the
    // Game Master relies on this reading for every room and corridor.
    const response = await getClient()
      .messages.stream({
        model: getRequiredEnv('ANTHROPIC_VISION_MODEL'),
        max_tokens: TRANSCRIBE_MAX_TOKENS,
        output_config: { effort: 'high' },
        messages: [{ role: 'user', content }],
      })
      .finalMessage();

    const truncated = response.stop_reason === 'max_tokens';
    if (truncated) {
      console.warn(`[map-vision] Map reading for page ${pageNumber} hit the output limit; rooms may be missing.`);
    }

    try {
      return { maps: parseMapTranscription(textOf(response), pageNumber), truncated };
    } catch (err) {
      // A reply cut off at the output limit usually ends mid-JSON; keep the flag
      // so the player sees why the page wasn't read.
      console.warn(`[map-vision] Could not parse the map reading for page ${pageNumber}:`, err);
      return { maps: null, truncated };
    }
  } catch (err) {
    console.warn(`[map-vision] Failed to read map page ${pageNumber}:`, err);
    return { maps: null, truncated: false };
  }
}

/**
 * The rooms on the same map a room connects to: its exits' rooms plus every
 * room reached along a corridor, so the Game Master sees where a corridor
 * exit actually leads.
 */
export function roomConnections(exits: MapExit[]): string[] {
  return [...new Set(exits.filter((e) => !e.toLevel).flatMap((e) => [e.to, ...e.reaches]))].filter(
    (key) => key !== 'corridor' && key !== 'outside'
  );
}

function formatExit(exit: MapExit): string {
  const target = exit.toLevel ? `${exit.to} on ${exit.toLevel}` : exit.to === 'corridor' || exit.to === 'outside' ? exit.to : `room ${exit.to}`;
  const direction = exit.direction ? `${exit.direction}, ` : '';
  const reaches =
    exit.reaches.length > 0 ? ` leading to room${exit.reaches.length > 1 ? 's' : ''} ${exit.reaches.join(', ')}` : '';
  return `${direction}${exit.via} to ${target}${reaches}`;
}

/**
 * Formats one room as its own embeddable chunk. Each chunk carries its map's
 * label in its own text, not just metadata, so a room number that recurs on
 * another level stays distinguishable to both search and the model.
 */
export function formatMapRoomMarkdown(t: Pick<MapTranscription, 'mapLabel'>, room: MapRoom): string {
  const lines: string[] = [`## ${t.mapLabel} — Room ${room.key}`, ''];
  if (room.notes) lines.push(room.notes);
  if (room.walls.length > 0) lines.push(`Walls: ${room.walls.map((w) => `${w.wall}: ${w.what}`).join('; ')}`);
  if (room.exits.length > 0) lines.push(`Exits: ${room.exits.map(formatExit).join('; ')}`);
  return lines.join('\n').trim();
}

/**
 * Formats the map overview (label, full room index, links to other maps,
 * legend) as its own chunk, so whole-map questions ("what level are we on")
 * still have something to match against.
 */
export function formatMapOverviewMarkdown(t: MapTranscription): string {
  const lines: string[] = [`## ${t.mapLabel} — Map Overview`, ''];
  lines.push(`Rooms on this map: ${t.rooms.map((r) => r.key).join(', ')}`);

  if (t.levelConnections.length > 0) {
    lines.push('', 'Connections to other maps:');
    for (const line of t.levelConnections) lines.push(`- ${line}`);
  }

  if (t.otherVisibleText.length > 0) {
    lines.push('', 'Other text visible on the map:');
    for (const line of t.otherVisibleText) lines.push(`- ${line}`);
  }

  return lines.join('\n').trim();
}
