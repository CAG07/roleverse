// lib/rag/map-room-check.ts
// The second pass of map reading: every room is read again on its own, wall
// by wall, from a close-up of the saved map page with its number circled and
// the legend beside it. One reading of a 40-room page (transcribeMapPage)
// misses doors, stairs and features; a close look at one room at a time
// catches them. The room's map row is then replaced with the checked reading.
//
// Rooms are checked a few at a time, one batch per request
// (app/api/campaigns/[id]/modules/maps/route.ts), so a page with many rooms
// never runs past the request time limit. Progress is kept in the page's
// result (roomsToCheck, roomsChecked in lib/rag/map-scans.ts).

import type Anthropic from '@anthropic-ai/sdk';
import type { Image } from '@napi-rs/canvas';
import { embedBatch } from './embed';
import type { MapPageContext } from './index-map-pages';
import {
  boxRect,
  loadPageImage,
  mapImagePath,
  roomViewRect,
  viewOf,
  type MapBox,
  type MapPoint,
  type MapRect,
  type MapView,
} from './map-images';
import {
  checkRoomPrompt,
  formatMapRoomMarkdown,
  parseCheckedRoom,
  roomConnections,
  runRoomCheck,
  type MapRoom,
} from './map-vision';

/** Rooms checked per request, all at once: one batch has to finish well inside the 5-minute limit. */
export const ROOMS_PER_CHECK_STEP = 6;

/** Close-up and wider view sizes, as shares of the page's long edge. */
const CLOSE_UP_SHARE = 0.22;
const WIDE_SHARE = 0.55;

/** Most claims from other rooms shown for one room. */
const MAX_CLAIMS = 8;

export interface RoomToCheck {
  mapLabel: string;
  roomKey: string;
}

interface MapRow {
  id: string;
  content: string;
  metadata: Record<string, unknown>;
}

function normalizeKey(key: string): string {
  return key.trim().toLowerCase().replace(/[.?]+$/, '');
}

function toPoint(value: unknown): MapPoint | null {
  if (typeof value !== 'object' || value === null) return null;
  const { x, y } = value as Record<string, unknown>;
  return typeof x === 'number' && typeof y === 'number' ? { x, y } : null;
}

function toBox(value: unknown): MapBox | null {
  if (typeof value !== 'object' || value === null) return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  return [x, y, width, height].every((n) => typeof n === 'number')
    ? { x: x as number, y: y as number, width: width as number, height: height as number }
    : null;
}

function imageBlock(view: MapView): Anthropic.Messages.ImageBlockParam {
  return { type: 'image', source: { type: 'base64', media_type: view.mediaType, data: view.base64 } };
}

/** The "Exits: …" line of a room row, for showing what another room claims. */
function exitsLine(content: string): string | null {
  return content.split('\n').find((line) => line.startsWith('Exits:')) ?? null;
}

/**
 * What other rooms on the map say about this one: each room whose reading
 * connects to it, with its exits line, so a door seen from one side only is
 * looked for on the other.
 */
export function claimsAbout(roomKey: string, others: { roomKey: string; content: string; connectsTo: string[] }[]): string[] {
  const key = normalizeKey(roomKey);
  return others
    .filter((o) => normalizeKey(o.roomKey) !== key && o.connectsTo.some((c) => normalizeKey(c) === key))
    .slice(0, MAX_CLAIMS)
    .map((o) => `Room ${o.roomKey}: ${exitsLine(o.content) ?? 'connects to this room'}`);
}

/** Where a point in the close-up (0-1) is on the page (0-1). */
export function closeUpPointToPage(rect: MapRect, imageWidth: number, imageHeight: number, point: MapPoint): MapPoint {
  return {
    x: Math.min(1, Math.max(0, (rect.x + point.x * rect.width) / imageWidth)),
    y: Math.min(1, Math.max(0, (rect.y + point.y * rect.height) / imageHeight)),
  };
}

interface CheckResult {
  row: MapRow;
  content: string;
  metadata: Record<string, unknown>;
}

async function checkOneRoom(
  image: Image,
  row: MapRow,
  mapRows: MapRow[],
  legendBox: MapBox | null
): Promise<CheckResult | null> {
  const mapLabel = String(row.metadata.mapLabel);
  const roomKey = String(row.metadata.roomKey);
  const position = toPoint(row.metadata.position);

  const content: Anthropic.Messages.ContentBlockParam[] = [];
  let closeRect: MapRect | null = null;
  if (position) {
    closeRect = roomViewRect(image.width, image.height, position, CLOSE_UP_SHARE);
    const wideRect = roomViewRect(image.width, image.height, position, WIDE_SHARE);
    content.push(
      { type: 'text', text: 'Close-up:' },
      imageBlock(await viewOf(image, closeRect, { mark: position, enlarge: true })),
      { type: 'text', text: 'Wider view:' },
      imageBlock(await viewOf(image, wideRect, { mark: position }))
    );
  } else {
    // No recorded place: show the whole page and let the model find the number.
    content.push(
      { type: 'text', text: 'The whole map (the room has no recorded place; find its number):' },
      imageBlock(await viewOf(image, { x: 0, y: 0, width: image.width, height: image.height }))
    );
  }
  if (legendBox) {
    content.push(
      { type: 'text', text: 'Legend:' },
      imageBlock(await viewOf(image, boxRect(image.width, image.height, legendBox), { enlarge: true }))
    );
  }

  const others = mapRows
    .filter((r) => r !== row && r.metadata.mapOverview !== true)
    .map((r) => ({
      roomKey: String(r.metadata.roomKey),
      content: r.content,
      connectsTo: Array.isArray(r.metadata.connectsTo) ? r.metadata.connectsTo.map(String) : [],
    }));
  content.push({
    type: 'text',
    text: checkRoomPrompt({
      mapLabel,
      roomKey,
      firstReading: row.content,
      claimsFromOthers: claimsAbout(roomKey, others),
      hasLegend: legendBox !== null,
    }),
  });

  const reply = await runRoomCheck(content);
  if (reply.truncated) console.warn(`[map-room-check] Check of Room ${roomKey} hit the output limit.`);
  const checked = parseCheckedRoom(reply.text, roomKey);

  const corrected =
    checked.numberInCloseup && closeRect
      ? closeUpPointToPage(closeRect, image.width, image.height, checked.numberInCloseup)
      : position;
  const room: MapRoom = {
    key: roomKey,
    notes: checked.notes,
    exits: checked.exits,
    walls: checked.walls,
    position: corrected,
  };
  return {
    row,
    content: formatMapRoomMarkdown({ mapLabel }, room),
    metadata: {
      ...row.metadata,
      ...(corrected ? { position: corrected } : {}),
      connectsTo: roomConnections(room.exits),
      roomChecked: true,
    },
  };
}

/**
 * Checks the given rooms on one page and replaces their map rows with the
 * checked readings. A room whose check fails keeps its first reading. Returns
 * the rooms that were checked and saved.
 *
 * The new rows are saved before the old ones are removed, so a failed save
 * leaves every first reading in place; if removing the old rows then fails,
 * the new ones are taken out again.
 */
export async function checkMapRooms(
  ctx: MapPageContext,
  pageNumber: number,
  rooms: RoomToCheck[]
): Promise<RoomToCheck[]> {
  if (rooms.length === 0) return [];

  const { data, error } = await ctx.supabase
    .from('campaign_embeddings')
    .select('id, content, metadata')
    .eq('campaign_id', ctx.campaignId)
    .eq('source_type', 'user_pdf')
    .eq('metadata->>title', ctx.fileName)
    .eq('metadata->>category', 'map_layout')
    .eq('metadata->>pageNumber', String(pageNumber));
  if (error) throw new Error(`Failed to load the map's rooms: ${error.message}`);
  const rows = (data ?? []) as MapRow[];

  const image = await loadPageImage(ctx.supabase, mapImagePath(ctx.userId, ctx.campaignId, ctx.fileName, pageNumber));
  if (!image) {
    console.warn(`[map-room-check] Page ${pageNumber} of ${ctx.fileName} has no saved image; rooms left as read.`);
    return [];
  }

  const results = await Promise.all(
    rooms.map(async (room) => {
      const mapRows = rows.filter((r) => r.metadata.mapLabel === room.mapLabel);
      const row = mapRows.find((r) => r.metadata.mapOverview !== true && r.metadata.roomKey === room.roomKey);
      if (!row) return null;
      const overview = mapRows.find((r) => r.metadata.mapOverview === true);
      try {
        const checked = await checkOneRoom(image, row, mapRows, toBox(overview?.metadata.legendBox));
        return checked ? { room, checked } : null;
      } catch (err) {
        console.warn(`[map-room-check] Could not check Room ${room.roomKey} on ${room.mapLabel}:`, err);
        return null;
      }
    })
  );
  const done = results.filter((r): r is { room: RoomToCheck; checked: CheckResult } => r !== null);
  if (done.length === 0) return [];

  const embeddings = await embedBatch(done.map((d) => d.checked.content));
  const { data: inserted, error: insertError } = await ctx.supabase
    .from('campaign_embeddings')
    .insert(
      done.map((d, i) => ({
        campaign_id: ctx.campaignId,
        user_id: ctx.userId,
        game_system: ctx.gameSystem,
        content: d.checked.content,
        embedding: embeddings[i],
        metadata: d.checked.metadata,
        source_type: 'user_pdf' as const,
      }))
    )
    .select('id');
  if (insertError) throw new Error(`Failed to save checked rooms: ${insertError.message}`);

  const { error: deleteError } = await ctx.supabase
    .from('campaign_embeddings')
    .delete()
    .in(
      'id',
      done.map((d) => d.checked.row.id)
    );
  if (deleteError) {
    const newIds = ((inserted ?? []) as { id: string }[]).map((r) => r.id);
    if (newIds.length > 0) await ctx.supabase.from('campaign_embeddings').delete().in('id', newIds);
    throw new Error(`Failed to replace checked rooms: ${deleteError.message}`);
  }
  return done.map((d) => d.room);
}
