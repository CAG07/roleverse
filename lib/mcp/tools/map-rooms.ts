// lib/mcp/tools/map-rooms.ts
// Exact lookups over an uploaded module's map data (written at upload time by
// lib/rag/index-map-pages.ts) and the party's saved position on it
// (campaigns.current_map_position). Vector search can't tell "Room 19" from
// "Room 18", or level 1's Room 19 from level 2's, so mapped rooms are looked
// up here by map label and room key instead.
//
// The Game Master is also shown the map itself around the party's room
// (roomMapView), so corridors, junctions and doors the text reading missed
// still come from the printed map.

import { createClient } from '@/lib/supabase/server';
import { loadMapView, mapImagePath, type MapPoint, type MapView } from '@/lib/rag/map-images';

export interface CampaignMap {
  mapLabel: string;
  roomKeys: string[];
  fileName: string;
  pageNumber: number;
}

export interface MapRoomRecord {
  mapLabel: string;
  roomKey: string;
  fileName: string;
  pageNumber: number;
  content: string;
  connectsTo: string[];
  /** Where the room sits on its map page (0-1 from the top-left), if the scan recorded it. */
  position: MapPoint | null;
}

export interface MapPosition {
  mapLabel: string;
  roomKey: string;
  fileName: string;
  pageNumber: number;
  updatedAt: string;
  /** True when the party is in an unnumbered spot (entrance, corridor) beside this room, not inside it. */
  beside?: boolean;
  /** The Game Master's own name for that spot ("corridor south of Room 14"), when beside. */
  spot?: string;
}

interface MapRow {
  content: string;
  metadata: Record<string, unknown>;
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

function normalizeLabel(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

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

function toCampaignMap(row: MapRow): CampaignMap | null {
  const m = row.metadata;
  if (typeof m.mapLabel !== 'string' || typeof m.title !== 'string') return null;
  return {
    mapLabel: m.mapLabel,
    roomKeys: Array.isArray(m.roomKeys) ? m.roomKeys.map(String) : [],
    fileName: m.title,
    pageNumber: Number(m.pageNumber),
  };
}

function toPoint(value: unknown): MapPoint | null {
  if (typeof value !== 'object' || value === null) return null;
  const { x, y } = value as Record<string, unknown>;
  return typeof x === 'number' && typeof y === 'number' ? { x, y } : null;
}

function toRoomRecord(row: MapRow): MapRoomRecord | null {
  const m = row.metadata;
  if (typeof m.mapLabel !== 'string' || typeof m.roomKey !== 'string' || typeof m.title !== 'string') {
    return null;
  }
  return {
    mapLabel: m.mapLabel,
    roomKey: m.roomKey,
    fileName: m.title,
    pageNumber: Number(m.pageNumber),
    content: row.content,
    connectsTo: Array.isArray(m.connectsTo) ? m.connectsTo.map(String) : [],
    position: toPoint(m.position),
  };
}

/** Every map read from this campaign's uploads (one entry per map, not per page). */
export async function listCampaignMaps(campaignId: string): Promise<CampaignMap[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('campaign_embeddings')
    .select('content, metadata')
    .eq('campaign_id', campaignId)
    .eq('source_type', 'user_pdf')
    .eq('metadata->>category', 'map_layout')
    .eq('metadata->>mapOverview', 'true');
  if (error || !data) return [];
  return (data as MapRow[])
    .map(toCampaignMap)
    .filter((m): m is CampaignMap => m !== null)
    .sort((a, b) => a.pageNumber - b.pageNumber);
}

async function fetchRoomsOnMap(campaignId: string, map: Pick<CampaignMap, 'mapLabel' | 'fileName' | 'pageNumber'>) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('campaign_embeddings')
    .select('content, metadata')
    .eq('campaign_id', campaignId)
    .eq('source_type', 'user_pdf')
    .eq('metadata->>category', 'map_layout')
    .eq('metadata->>title', map.fileName)
    .eq('metadata->>pageNumber', String(map.pageNumber))
    .eq('metadata->>mapLabel', map.mapLabel);
  if (error || !data) return [];
  return (data as MapRow[]).map(toRoomRecord).filter((r): r is MapRoomRecord => r !== null);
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
  const label = matchMapLabel(requestedMap, known.map((m) => m.mapLabel));
  const map = label ? known.find((m) => m.mapLabel === label) : undefined;
  if (!map) return null;

  const rooms = await fetchRoomsOnMap(campaignId, map);
  const key = normalizeRoomKey(requestedRoom);
  const room = rooms.find((r) => normalizeRoomKey(r.roomKey) === key);
  if (!room) return null;

  const neighborKeys = new Set(room.connectsTo.map(normalizeRoomKey));
  const neighbors = rooms.filter((r) => r !== room && neighborKeys.has(normalizeRoomKey(r.roomKey)));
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
  return value && typeof value.mapLabel === 'string' && typeof value.roomKey === 'string' ? value : null;
}

/** Longest saved spot name; the Game Master's labels are a few words. */
const MAX_SPOT_CHARS = 200;

export async function saveMapPosition(
  campaignId: string,
  room: MapRoomRecord,
  beside = false,
  spot?: string
): Promise<void> {
  const spotName = beside ? spot?.trim().slice(0, MAX_SPOT_CHARS) : undefined;
  const supabase = await createClient();
  const position: MapPosition = {
    mapLabel: room.mapLabel,
    roomKey: room.roomKey,
    fileName: room.fileName,
    pageNumber: room.pageNumber,
    updatedAt: new Date().toISOString(),
    ...(beside ? { beside: true } : {}),
    ...(spotName ? { spot: spotName } : {}),
  };
  const { error } = await supabase
    .from('campaigns')
    .update({ current_map_position: position })
    .eq('id', campaignId);
  if (error) console.warn('[map-rooms] Failed to save the party position:', error.message);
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
export function formatKnownMaps(maps: CampaignMap[]): string {
  return maps.map((m) => `- ${m.mapLabel}: rooms ${m.roomKeys.join(', ')}`).join('\n');
}

/**
 * The party's current room (or the room they are beside, in an unnumbered
 * entrance or corridor) and the rooms it connects to, for the prompt.
 */
export function formatPosition(
  room: MapRoomRecord,
  neighbors: MapRoomRecord[],
  beside = false,
  spot?: string
): string {
  const where = beside
    ? `The party is in an unnumbered spot (an entrance, corridor or junction) beside Room ${room.roomKey} on ` +
      `${room.mapLabel}, not inside the room${spot ? `: ${spot}` : ''}. Find that spot on the map picture ` +
      'around the room; the picture does not mark it.'
    : `The party is in Room ${room.roomKey} on ${room.mapLabel}.`;
  const lines = [where, '', room.content];
  if (neighbors.length > 0) {
    lines.push('', 'Connected rooms on the same map:', '', neighbors.map((n) => n.content).join('\n\n'));
  }
  return lines.join('\n');
}

/**
 * The map around a room: a zoomed crop of its saved page image centred on the
 * room, or the whole page when the scan didn't record where the room is. Null
 * when the page has no saved image (scanned before images were saved).
 */
export async function roomMapView(userId: string, campaignId: string, room: MapRoomRecord): Promise<MapView | null> {
  const supabase = await createClient();
  return loadMapView(supabase, mapImagePath(userId, campaignId, room.fileName, room.pageNumber), room.position);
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
  view: MapView;
}

/**
 * A view of part of a map for the Game Master's viewMap tool: the area holding
 * the given rooms, or the whole map when no rooms are given (or none of them
 * have a recorded place). The map is the requested label, or the map the
 * party is on. Returns a note instead when the map can't be identified or has
 * no saved image.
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
    const label = matchMapLabel(requestedMap, maps.map((m) => m.mapLabel));
    map = label ? maps.find((m) => m.mapLabel === label) : undefined;
    if (!map) return { note: `No map matches "${requestedMap}". Known maps: ${known}.` };
  } else {
    const position = await getMapPosition(campaignId);
    map = position
      ? maps.find(
          (m) =>
            m.fileName === position.fileName &&
            m.pageNumber === position.pageNumber &&
            m.mapLabel === position.mapLabel
        )
      : undefined;
    if (!map) return { note: `The party has no saved map position; pass map_label. Known maps: ${known}.` };
  }

  const rooms = roomKeys.length > 0 ? await fetchRoomsOnMap(campaignId, map) : [];
  const found: MapRoomRecord[] = [];
  const missing: string[] = [];
  for (const key of roomKeys) {
    const room = rooms.find((r) => normalizeRoomKey(r.roomKey) === normalizeRoomKey(key));
    if (room?.position) found.push(room);
    else missing.push(key);
  }

  const supabase = await createClient();
  const view = await loadMapView(
    supabase,
    mapImagePath(userId, campaignId, map.fileName, map.pageNumber),
    // Any requested room without a recorded place gets the full page, so it
    // can't fall outside a crop around the others.
    found.length > 0 && missing.length === 0 ? found.map((r) => r.position!) : null
  );
  if (!view) return { note: `${map.mapLabel} has no saved map image. Re-scan maps on the module to add it.` };
  return { mapLabel: map.mapLabel, roomKeys: found.map((r) => r.roomKey), missing, view };
}

export interface MapContext {
  knownMaps: string;
  currentPosition: string;
  /** The map around the party's room, shown to the Game Master with the player's message. */
  currentView: { mapLabel: string; roomKey: string; view: MapView } | null;
}

/**
 * Everything the Game Master needs about maps for one turn: the list of known
 * maps and, if one is saved, the party's current room with its neighbours and
 * a view of the map around it. Empty for a campaign with no maps.
 */
export async function fetchMapContext(campaignId: string, userId: string): Promise<MapContext> {
  const empty: MapContext = { knownMaps: '', currentPosition: '', currentView: null };
  try {
    const maps = await listCampaignMaps(campaignId);
    if (maps.length === 0) return empty;

    // Restore on the exact map it was saved on (same file, page, and label), so
    // a duplicate label in another upload can't make it ambiguous, and deleting
    // that upload can't move the party onto a different map.
    const position = await getMapPosition(campaignId);
    const savedMap = position
      ? maps.find(
          (m) =>
            m.fileName === position.fileName &&
            m.pageNumber === position.pageNumber &&
            m.mapLabel === position.mapLabel
        )
      : undefined;
    const found =
      position && savedMap ? await findMapRoom(campaignId, savedMap.mapLabel, position.roomKey, [savedMap]) : null;
    const view = found ? await roomMapView(userId, campaignId, found.room) : null;

    return {
      knownMaps: formatKnownMaps(maps),
      currentPosition: found ? formatPosition(found.room, found.neighbors, position?.beside === true, position?.spot) : '',
      currentView:
        found && view ? { mapLabel: found.room.mapLabel, roomKey: found.room.roomKey, view } : null,
    };
  } catch (err) {
    console.warn('[map-rooms] Failed to load map context:', err);
    return empty;
  }
}
