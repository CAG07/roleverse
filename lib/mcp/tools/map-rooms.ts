// lib/mcp/tools/map-rooms.ts
// Exact lookups over an uploaded module's map data (written at upload time by
// lib/rag/index-map-pages.ts) and the party's saved position on it
// (campaigns.current_map_position). Vector search can't tell "Room 19" from
// "Room 18", or level 1's Room 19 from level 2's, so mapped rooms are looked
// up here by map label and room key instead.
//
// The Game Master is also shown the map itself around the party's room
// (roomMapView), with the party's room number circled and the map's legend,
// so corridors, junctions, doors and symbols come from the printed map.
//
// Maps are the play maps of lib/rag/map-links.ts: a later upload can add to or
// replace a same-named map once the owner chooses, so one map can be made of
// several scanned maps (sources), each with its own page image.

import { createClient } from '@/lib/supabase/server';
import {
  loadMapView,
  mapImagePath,
  type MapBox,
  type MapPoint,
  type MapView,
} from '@/lib/rag/map-images';
import { ROOM_KEY_VERSION, findRoomKeyText } from './room-key';

/** Every name the campaign's maps go by (as played and as scanned), for recognising each level's section in the module. */
export function levelLabelsOf(maps: CampaignMap[]): string[] {
  return [...new Set(maps.flatMap((m) => [m.mapLabel, ...m.sources.map((s) => s.mapLabel)]))];
}
import {
  isMapRowInPlay,
  normalizeMapLabel,
  normalizeRoomKey,
  playMapOfPosition,
  resolvePlayMaps,
  scannedMapFromMetadata,
  uploadedAtOf,
  type MapLinks,
  type PlayMap,
  type ScannedMap,
} from '@/lib/rag/map-links';

export { normalizeRoomKey };

/** A map used in play. fileName and pageNumber are its first (original) upload's. */
export interface CampaignMap extends PlayMap {
  fileName: string;
  pageNumber: number;
}

export interface MapRoomRecord {
  /** The name the map plays under. */
  mapLabel: string;
  /** The label the scan read for the map this room came from (its source). */
  sourceLabel: string;
  roomKey: string;
  fileName: string;
  pageNumber: number;
  content: string;
  connectsTo: string[];
  /** Where the room sits on its map page (0-1 from the top-left), if the scan recorded it. */
  position: MapPoint | null;
  /** Where the room's map prints its legend, if the scan found it. */
  legendBox: MapBox | null;
}

export interface MapPosition {
  /** The name the map plays under. */
  mapLabel: string;
  /** The scanned map's own label, when it differs from mapLabel. */
  sourceLabel?: string;
  roomKey: string;
  fileName: string;
  pageNumber: number;
  updatedAt: string;
  /** True when the party is in an unnumbered spot (entrance, corridor) beside this room, not inside it. */
  beside?: boolean;
  /** The Game Master's own name for that spot ("corridor south of Room 14"), when beside. */
  spot?: string;
  /** The room's own module entry (room-key.ts), saved on a move so later turns don't look it up. */
  entry?: string;
  /** The lookup version that found entry; an entry from an older version is looked up again. */
  entryVersion?: number;
  /**
   * The connected rooms' entry openings (room key → text), saved on the first
   * turn in a room so later turns there don't look them up again. Same
   * version rule as entry.
   */
  neighborEntries?: Record<string, string>;
}

interface MapRow {
  content: string;
  metadata: Record<string, unknown>;
}

const normalizeLabel = normalizeMapLabel;

/** Abbreviation printed in parentheses, e.g. "Entrance Level (EL)" → "el". */
function labelAbbreviation(label: string): string | null {
  const match = label.match(/\(([A-Za-z0-9]{1,6})\)/);
  return match ? match[1].toLowerCase() : null;
}

/**
 * Picks the map a label the Game Master wrote refers to: exact match first,
 * then the printed abbreviation ("EL"), then a label that contains the other
 * ("entrance level" ⊂ "entrance level el"). Null when none or several match.
 */
export function matchMapLabel(requested: string, mapLabels: string[]): string | null {
  const wanted = normalizeLabel(requested);
  if (!wanted) return null;

  const exact = mapLabels.filter((l) => normalizeLabel(l) === wanted);
  if (exact.length === 1) return exact[0];

  const byAbbreviation = mapLabels.filter((l) => labelAbbreviation(l) === wanted);
  if (byAbbreviation.length === 1) return byAbbreviation[0];

  const partial = mapLabels.filter((l) => {
    const normalized = normalizeLabel(l);
    return normalized.includes(wanted) || wanted.includes(normalized);
  });
  return partial.length === 1 ? partial[0] : null;
}

function toPoint(value: unknown): MapPoint | null {
  if (typeof value !== 'object' || value === null) return null;
  const { x, y } = value as Record<string, unknown>;
  return typeof x === 'number' && typeof y === 'number' ? { x, y } : null;
}

function toRoomRecord(row: MapRow, map: PlayMap): MapRoomRecord | null {
  const m = row.metadata;
  if (
    typeof m.mapLabel !== 'string' ||
    typeof m.roomKey !== 'string' ||
    typeof m.title !== 'string'
  ) {
    return null;
  }
  const pageNumber = Number(m.pageNumber);
  const source = map.sources.find(
    (s) => s.fileName === m.title && s.pageNumber === pageNumber && s.mapLabel === m.mapLabel
  );
  return {
    mapLabel: map.mapLabel,
    sourceLabel: m.mapLabel,
    roomKey: m.roomKey,
    fileName: m.title,
    pageNumber,
    content: row.content,
    connectsTo: Array.isArray(m.connectsTo) ? m.connectsTo.map(String) : [],
    position: toPoint(m.position),
    legendBox: source?.legendBox ?? null,
  };
}

/** Each file's first scan time and map choices; without the choices if they can't be read. */
async function loadScanInfo(
  supabase: Awaited<ReturnType<typeof createClient>>,
  campaignId: string
): Promise<{ uploadedAt: Map<string, string>; links: Record<string, MapLinks> }> {
  const uploadedAt = new Map<string, string>();
  const links: Record<string, MapLinks> = {};
  type ScanRow = { file_name: string; created_at: string; map_links?: unknown };
  const withLinks = await supabase
    .from('module_map_scans')
    .select('file_name, created_at, map_links')
    .eq('campaign_id', campaignId);
  // Before the map_links column exists: play every map on its own.
  const rows: ScanRow[] = withLinks.error
    ? (((
        await supabase
          .from('module_map_scans')
          .select('file_name, created_at')
          .eq('campaign_id', campaignId)
      ).data ?? []) as ScanRow[])
    : ((withLinks.data ?? []) as ScanRow[]);
  for (const row of rows) {
    uploadedAt.set(row.file_name, row.created_at);
    if (typeof row.map_links === 'object' && row.map_links !== null)
      links[row.file_name] = row.map_links as MapLinks;
  }
  return { uploadedAt, links };
}

/**
 * Every map used in play in this campaign: the scanned maps with the owner's
 * add/replace/separate choices applied (lib/rag/map-links.ts). Empty when
 * the maps can't be loaded; see loadCampaignMaps to tell that apart.
 */
export async function listCampaignMaps(campaignId: string): Promise<CampaignMap[]> {
  return (await loadCampaignMaps(campaignId)) ?? [];
}

/** The maps in play, or null when they couldn't be loaded (a query failed). */
export async function loadCampaignMaps(campaignId: string): Promise<CampaignMap[] | null> {
  const supabase = await createClient();
  const [{ data, error }, scans] = await Promise.all([
    supabase
      .from('campaign_embeddings')
      .select('content, metadata')
      .eq('campaign_id', campaignId)
      .eq('source_type', 'user_pdf')
      .eq('metadata->>category', 'map_layout')
      .eq('metadata->>mapOverview', 'true'),
    loadScanInfo(supabase, campaignId),
  ]);
  if (error || !data) return null;
  const scanned = (data as MapRow[])
    .map((row) => {
      const fileName = String(row.metadata.title);
      // Upload time from the storage name; the first scan time only as a fallback.
      const fallback = scans.uploadedAt.get(fileName) ?? new Date(0).toISOString();
      return scannedMapFromMetadata(row.metadata, uploadedAtOf(fileName, fallback));
    })
    .filter((m): m is ScannedMap => m !== null);
  return resolvePlayMaps(scanned, scans.links).playMaps.map((map) => {
    const original = map.sources[map.sources.length - 1];
    return { ...map, fileName: original.fileName, pageNumber: original.pageNumber };
  });
}

/**
 * Keeps only search matches that are part of the maps in play: map rows from
 * a replaced map, or a room a newer sheet of the same map redraws, are left
 * out. Non-map matches pass through, and everything passes when the maps
 * couldn't be loaded (null): better the unfiltered text than none this turn.
 */
export function inPlayMatches<T extends { metadata: Record<string, unknown> }>(
  maps: CampaignMap[] | null,
  matches: T[]
): T[] {
  if (maps === null) return matches;
  return matches.filter(
    (m) => m.metadata?.category !== 'map_layout' || isMapRowInPlay(maps, m.metadata)
  );
}

/** The play map a saved position is on, or undefined. */
export function mapOfPosition(
  maps: CampaignMap[],
  position: MapPosition | null
): CampaignMap | undefined {
  return position
    ? ((playMapOfPosition(maps, position) as CampaignMap | null) ?? undefined)
    : undefined;
}

/** Every room of a play map. Where two of its sources have a room number, the newer one's room is used. */
async function fetchRoomsOnMap(campaignId: string, map: CampaignMap): Promise<MapRoomRecord[]> {
  const supabase = await createClient();
  const perSource = await Promise.all(
    map.sources.map(async (source) => {
      const { data, error } = await supabase
        .from('campaign_embeddings')
        .select('content, metadata')
        .eq('campaign_id', campaignId)
        .eq('source_type', 'user_pdf')
        .eq('metadata->>category', 'map_layout')
        .eq('metadata->>title', source.fileName)
        .eq('metadata->>pageNumber', String(source.pageNumber))
        .eq('metadata->>mapLabel', source.mapLabel);
      if (error || !data) return [];
      return (data as MapRow[])
        .map((row) => toRoomRecord(row, map))
        .filter((r): r is MapRoomRecord => r !== null);
    })
  );
  const seen = new Set<string>();
  const rooms: MapRoomRecord[] = [];
  for (const room of perSource.flat()) {
    const key = normalizeRoomKey(room.roomKey);
    if (seen.has(key)) continue;
    seen.add(key);
    rooms.push(room);
  }
  return rooms;
}

/**
 * One room plus the rooms it connects to on the same map. Null when the map
 * label is unknown/ambiguous or the room isn't on that map.
 */
export async function findMapRoom(
  campaignId: string,
  requestedMap: string,
  requestedRoom: string,
  maps?: CampaignMap[]
): Promise<{ room: MapRoomRecord; neighbors: MapRoomRecord[] } | null> {
  const known = maps ?? (await listCampaignMaps(campaignId));
  const label = matchMapLabel(
    requestedMap,
    known.map((m) => m.mapLabel)
  );
  const map = label ? known.find((m) => m.mapLabel === label) : undefined;
  if (!map) return null;

  const rooms = await fetchRoomsOnMap(campaignId, map);
  const key = normalizeRoomKey(requestedRoom);
  const room = rooms.find((r) => normalizeRoomKey(r.roomKey) === key);
  if (!room) return null;

  const neighborKeys = new Set(room.connectsTo.map(normalizeRoomKey));
  const neighbors = rooms.filter(
    (r) => r !== room && neighborKeys.has(normalizeRoomKey(r.roomKey))
  );
  return { room, neighbors };
}

export async function getMapPosition(campaignId: string): Promise<MapPosition | null> {
  const supabase = await createClient();
  const { data } = await supabase
    .from('campaigns')
    .select('current_map_position')
    .eq('id', campaignId)
    .maybeSingle();
  const value = data?.current_map_position as MapPosition | null | undefined;
  return value && typeof value.mapLabel === 'string' && typeof value.roomKey === 'string'
    ? value
    : null;
}

/** Longest saved spot name; the Game Master's labels are a few words. */
const MAX_SPOT_CHARS = 200;

export async function saveMapPosition(
  campaignId: string,
  room: MapRoomRecord,
  beside = false,
  spot?: string,
  entry?: string | null
): Promise<void> {
  const spotName = beside ? spot?.trim().slice(0, MAX_SPOT_CHARS) : undefined;
  const supabase = await createClient();
  const position: MapPosition = {
    mapLabel: room.mapLabel,
    ...(room.sourceLabel !== room.mapLabel ? { sourceLabel: room.sourceLabel } : {}),
    roomKey: room.roomKey,
    fileName: room.fileName,
    pageNumber: room.pageNumber,
    updatedAt: new Date().toISOString(),
    ...(beside ? { beside: true } : {}),
    ...(spotName ? { spot: spotName } : {}),
    ...(entry && !beside ? { entry, entryVersion: ROOM_KEY_VERSION } : {}),
  };
  const { error } = await supabase
    .from('campaigns')
    .update({ current_map_position: position })
    .eq('id', campaignId);
  if (error) console.warn('[map-rooms] Failed to save the party position:', error.message);
}

/**
 * Adds looked-up entries (the room's own, the connected rooms' openings) to
 * the saved position, unless the party has moved since it was read (the saved
 * time no longer matches). Best effort.
 */
async function saveRoomEntries(
  campaignId: string,
  position: MapPosition,
  found: { entry?: string; neighborEntries?: Record<string, string> }
): Promise<void> {
  try {
    const supabase = await createClient();
    const { error } = await supabase
      .from('campaigns')
      .update({ current_map_position: { ...position, ...found, entryVersion: ROOM_KEY_VERSION } })
      .eq('id', campaignId)
      .eq('current_map_position->>updatedAt', position.updatedAt);
    if (error) console.warn('[map-rooms] Failed to save the room entry:', error.message);
  } catch (err) {
    console.warn('[map-rooms] Failed to save the room entry:', err);
  }
}

/** The party left the mapped area: forget the saved room. */
export async function clearMapPosition(campaignId: string): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase
    .from('campaigns')
    .update({ current_map_position: null })
    .eq('id', campaignId)
    .not('current_map_position', 'is', null);
  if (error) console.warn('[map-rooms] Failed to clear the party position:', error.message);
}

/** "Known maps" prompt lines: each map's label and its room keys. */
export function formatKnownMaps(maps: Pick<CampaignMap, 'mapLabel' | 'roomKeys'>[]): string {
  return maps.map((m) => `- ${m.mapLabel}: rooms ${m.roomKeys.join(', ')}`).join('\n');
}

export const SCAN_NOTES_HEADING =
  'Scan notes (a machine reading of the map; where the map picture shows something different, the picture is right):';

export const ROOM_KEY_HEADING =
  "The module's own entry for this room (canon: describe what the party can see from it, and reveal hidden " +
  'things, secrets and treasure only as play uncovers them):';

export const NEIGHBOR_ENTRY_NOTE =
  "Complete module entry (the module's own text, so a move here can be described without looking " +
  'it up; canon, with hidden things revealed only as play uncovers them):';

export const NEIGHBOR_OPENING_NOTE =
  "Opening of the module entry (cut short: if the party moves here, call updateLocation before " +
  'describing the room, for the whole entry):';

export const NEIGHBOR_NO_ENTRY_NOTE =
  'No module entry is included for this room: if the party moves here, call updateLocation before ' +
  'describing it.';

/** Most connected rooms whose module entries come with the position, and how much of each. */
export const MAX_NEIGHBOR_ENTRIES = 6;
const NEIGHBOR_ENTRY_CHARS = 1_500;
/**
 * How long a turn waits for the connected rooms' entries. Lookups still
 * running then finish in the background (and are cached), so they are there
 * on a later turn; this turn goes on without them.
 */
export const NEIGHBOR_LOOKUP_MS = 1_500;

/** An entry's opening, as given for a connected room. */
function entryOpening(entry: string): string {
  return entry.length > NEIGHBOR_ENTRY_CHARS ? `${entry.slice(0, NEIGHBOR_ENTRY_CHARS)}…` : entry;
}

/** Whether an opening holds the whole entry (a cut one, here or in the lookup, ends in "…"). */
export function isWholeEntry(opening: string): boolean {
  return !opening.endsWith('…');
}

/** The connected rooms given with their whole entry, for MapContext.describedNeighbors. */
export function wholeNeighbors(
  mapLabel: string | undefined,
  neighborEntries: Map<string, string>
): MapContext['describedNeighbors'] {
  const entries = Object.fromEntries(
    [...neighborEntries].filter(([, entry]) => isWholeEntry(entryOpening(entry)))
  );
  return mapLabel && Object.keys(entries).length > 0 ? { mapLabel, entries } : null;
}

/** The value, or undefined if it isn't ready within ms. */
export function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * The party's current room (or the room they are beside, in an unnumbered
 * entrance or corridor), the module's own entry for it when found, and the
 * rooms it connects to with their own entries' openings, for the prompt.
 */
export function formatPosition(
  room: MapRoomRecord,
  neighbors: MapRoomRecord[],
  beside = false,
  spot?: string,
  keyText?: string | null,
  neighborEntries: Map<string, string> = new Map()
): string {
  const where = beside
    ? `The party is in an unnumbered spot (an entrance, corridor or junction) beside Room ${room.roomKey} on ` +
      `${room.mapLabel}, not inside the room${spot ? `: ${spot}` : ''}. Find that spot on the map picture ` +
      "around the room (the red circle marks the room's number, not the spot)."
    : `The party is in Room ${room.roomKey} on ${room.mapLabel}.`;
  const lines = [where];
  if (keyText) lines.push('', ROOM_KEY_HEADING, '', keyText);
  lines.push('', SCAN_NOTES_HEADING, '', room.content);
  if (neighbors.length > 0) {
    const described = neighbors.map((n) => {
      const entry = neighborEntries.get(normalizeRoomKey(n.roomKey));
      if (!entry) return `${n.content}\n\n${NEIGHBOR_NO_ENTRY_NOTE}`;
      const opening = entryOpening(entry);
      return `${n.content}\n\n${isWholeEntry(opening) ? NEIGHBOR_ENTRY_NOTE : NEIGHBOR_OPENING_NOTE}\n${opening}`;
    });
    lines.push('', 'Connected rooms on the same map:', '', described.join('\n\n'));
  }
  return lines.join('\n');
}

/**
 * The map around a room: a zoomed crop of its saved page image centred on the
 * room with its number circled, or the whole page when the scan didn't record
 * where the room is, plus the map's legend when its place is known and
 * includeLegend is set. Null when the page has no saved image (scanned before
 * images were saved).
 */
export async function roomMapView(
  userId: string,
  campaignId: string,
  room: MapRoomRecord,
  includeLegend = true
): Promise<MapView | null> {
  const supabase = await createClient();
  return loadMapView(
    supabase,
    mapImagePath(userId, campaignId, room.fileName, room.pageNumber),
    room.position,
    {
      legend: includeLegend ? room.legendBox : null,
      mark: room.position,
    }
  );
}

/** A whole map page's saved image, or null if it has none. */
export async function pageMapView(
  userId: string,
  campaignId: string,
  fileName: string,
  pageNumber: number
): Promise<MapView | null> {
  const supabase = await createClient();
  return loadMapView(supabase, mapImagePath(userId, campaignId, fileName, pageNumber), null);
}

export interface MapRegionView {
  mapLabel: string;
  /** The rooms the view was asked to hold that were found on the map. */
  roomKeys: string[];
  /** Asked-for rooms that aren't on the map, or whose place on the page the scan didn't record. */
  missing: string[];
  /** Asked-for rooms printed on another sheet of this map (another upload), not in this view. */
  otherSheet: string[];
  /** How many sheets (uploads) the map is made of. */
  sheets: number;
  view: MapView;
}

/**
 * A view of part of a map for the Game Master's viewMap tool: the area holding
 * the given rooms, or the whole map when no rooms are given (or any of them
 * have no recorded place), with the map's legend. The map is the requested
 * label, or the map the party is on. A map made of several uploads shows the
 * sheet holding the first room found (or its original sheet). Returns a note
 * instead when the map can't be identified or has no saved image.
 */
export async function regionMapView(
  userId: string,
  campaignId: string,
  requestedMap: string | undefined,
  roomKeys: string[]
): Promise<MapRegionView | { note: string }> {
  const maps = await listCampaignMaps(campaignId);
  const known = maps.map((m) => m.mapLabel).join('; ') || 'none';
  let map: CampaignMap | undefined;
  if (requestedMap?.trim()) {
    const label = matchMapLabel(
      requestedMap,
      maps.map((m) => m.mapLabel)
    );
    map = label ? maps.find((m) => m.mapLabel === label) : undefined;
    if (!map) return { note: `No map matches "${requestedMap}". Known maps: ${known}.` };
  } else {
    map = mapOfPosition(maps, await getMapPosition(campaignId));
    if (!map)
      return { note: `The party has no saved map position; pass map_label. Known maps: ${known}.` };
  }

  const rooms = roomKeys.length > 0 ? await fetchRoomsOnMap(campaignId, map) : [];
  const requested = roomKeys.map((key) => ({
    key,
    room: rooms.find((r) => normalizeRoomKey(r.roomKey) === normalizeRoomKey(key)),
  }));
  const sheet = requested.find((r) => r.room)?.room ?? null;
  const fileName = sheet?.fileName ?? map.fileName;
  const pageNumber = sheet?.pageNumber ?? map.pageNumber;
  const source = map.sources.find((s) => s.fileName === fileName && s.pageNumber === pageNumber);

  const found: MapRoomRecord[] = [];
  const missing: string[] = [];
  const otherSheet: string[] = [];
  for (const { key, room } of requested) {
    if (room && (room.fileName !== fileName || room.pageNumber !== pageNumber))
      otherSheet.push(key);
    else if (room?.position) found.push(room);
    else missing.push(key);
  }

  const supabase = await createClient();
  const view = await loadMapView(
    supabase,
    mapImagePath(userId, campaignId, fileName, pageNumber),
    // Any requested room without a recorded place gets the full page, so it
    // can't fall outside a crop around the others.
    found.length > 0 && missing.length === 0 ? found.map((r) => r.position!) : null,
    { legend: source?.legendBox ?? null }
  );
  if (!view)
    return {
      note: `${map.mapLabel} has no saved map image. Re-scan maps on the module to add it.`,
    };
  return {
    mapLabel: map.mapLabel,
    roomKeys: found.map((r) => r.roomKey),
    missing,
    otherSheet,
    sheets: map.sources.length,
    view,
  };
}

export interface MapContext {
  /** The maps in play this turn; null when they couldn't be loaded. */
  maps: CampaignMap[] | null;
  knownMaps: string;
  currentPosition: string;
  /** The map around the party's room, shown to the Game Master with the player's message. */
  currentView: { mapLabel: string; roomKey: string; view: MapView } | null;
  /**
   * The connected rooms whose whole module entry is in the prompt (room key →
   * entry), on the party's map: a move into one can be described before it is
   * recorded, in one model call. Null when there are none.
   */
  describedNeighbors: { mapLabel: string; entries: Record<string, string> } | null;
}

/**
 * Everything the Game Master needs about maps for one turn: the list of known
 * maps and, if one is saved, the party's current room with its neighbours and
 * a view of the map around it. Empty for a campaign with no maps.
 *
 * includeLegend: whether the view carries the map's legend. The Game Master
 * asks for it on a session's first turn; a move (updateLocation) brings it
 * again, so later turns skip it and stay a little cheaper.
 */
export async function fetchMapContext(
  campaignId: string,
  userId: string,
  includeLegend = true
): Promise<MapContext> {
  const empty: MapContext = {
    maps: [],
    knownMaps: '',
    currentPosition: '',
    currentView: null,
    describedNeighbors: null,
  };
  try {
    const maps = await loadCampaignMaps(campaignId);
    if (maps === null) return { ...empty, maps: null };
    if (maps.length === 0) return empty;

    // Restore on the map holding the exact scanned map it was saved on, so a
    // duplicate name in another upload can't make it ambiguous.
    const position = await getMapPosition(campaignId);
    const savedMap = mapOfPosition(maps, position);
    const found =
      position && savedMap
        ? await findMapRoom(campaignId, savedMap.mapLabel, position.roomKey, [savedMap])
        : null;
    // The room's own module entry: saved with the position on a move, looked
    // up otherwise. Not given when the party is only beside the room.
    const current = position?.entryVersion === ROOM_KEY_VERSION;
    const savedEntry = current && position?.entry ? position.entry : null;
    const inRoom = !!found && !position?.beside;
    const keyLookup: Promise<string | null | undefined> =
      !found || !inRoom
        ? Promise.resolve(null)
        : savedEntry
          ? Promise.resolve(savedEntry)
          : findRoomKeyText(campaignId, found.room, levelLabelsOf(maps));
    // The connected rooms' entry openings too, so the Game Master can describe
    // a move into one without a lookup first: saved with the position after
    // the first turn in a room, otherwise looked up in parallel within a time
    // limit. Not given when the party is only beside a room.
    const savedNeighbors = current ? position?.neighborEntries : undefined;
    type NeighborLookup = { entries: Record<string, string>; complete: boolean };
    const neighborLookup: Promise<NeighborLookup | undefined> =
      !found || !inRoom
        ? Promise.resolve({ entries: {}, complete: false })
        : savedNeighbors
          ? Promise.resolve({ entries: savedNeighbors, complete: false })
          : within(
              Promise.all(
                found.neighbors.slice(0, MAX_NEIGHBOR_ENTRIES).map(async (n) => {
                  const entry = await findRoomKeyText(campaignId, n, levelLabelsOf(maps));
                  return [normalizeRoomKey(n.roomKey), entry] as const;
                })
              ).then((pairs) => ({
                entries: Object.fromEntries(
                  pairs.flatMap(([key, entry]) =>
                    entry ? [[key, entryOpening(entry)] as const] : []
                  )
                ),
                // Saved even if a lookup failed: that room is then shown with
                // no entry ("look it up first"), so a move there takes the
                // usual two calls, rather than every turn here waiting on a
                // lookup that keeps failing.
                complete: true,
              })),
              NEIGHBOR_LOOKUP_MS
            );
    const [view, keyText, neighborResult] = found
      ? await Promise.all([
          roomMapView(userId, campaignId, found.room, includeLegend),
          keyLookup,
          neighborLookup,
        ])
      : [null, null, undefined];
    const neighbors = neighborResult?.entries;

    // Saved with the position, so later turns in this room don't look them
    // up again. The neighbours are saved once their lookups finished within
    // the time limit (otherwise they finish in the background, cached, and
    // are saved on a later turn).
    if (inRoom && position) {
      const neighborsDone = neighborResult?.complete
        ? { neighborEntries: neighborResult.entries }
        : {};
      const toSave = { ...(keyText && !savedEntry ? { entry: keyText } : {}), ...neighborsDone };
      if (Object.keys(toSave).length > 0) {
        const kept = savedEntry ? { entry: savedEntry } : { entry: undefined };
        const keptNeighbors = savedNeighbors
          ? { neighborEntries: savedNeighbors }
          : { neighborEntries: undefined };
        void saveRoomEntries(campaignId, { ...position, ...kept, ...keptNeighbors }, toSave);
      }
    }
    const neighborEntries = new Map(Object.entries(neighbors ?? {}));

    return {
      maps,
      knownMaps: formatKnownMaps(maps),
      currentPosition: found
        ? formatPosition(
            found.room,
            found.neighbors,
            position?.beside === true,
            position?.spot,
            keyText,
            neighborEntries
          )
        : '',
      currentView:
        found && view ? { mapLabel: found.room.mapLabel, roomKey: found.room.roomKey, view } : null,
      describedNeighbors: wholeNeighbors(found?.room.mapLabel, neighborEntries),
    };
  } catch (err) {
    console.warn('[map-rooms] Failed to load map context:', err);
    return { ...empty, maps: null };
  }
}
