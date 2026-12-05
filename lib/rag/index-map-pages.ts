// lib/rag/index-map-pages.ts
// Finds and indexes the maps in an uploaded module PDF, after its text has
// been indexed by ingest-campaign-pdf.ts. Split into two calls so each fits
// in its own request: findMapPages (thumbnails of every page → which pages
// are maps) and indexMapPage (read one map page → one overview chunk per map
// plus one chunk per room, category 'map_layout').
//
// Room chunks carry structured metadata (mapLabel, roomKey, connectsTo) so the
// Game Master can look a room up exactly by level and number during play
// (lib/mcp/tools/map-rooms.ts) instead of relying on vector search, which
// can't tell "Room 19" from "Room 18".
//
// Each map page's high-resolution render is also saved (map-images.ts), and
// each room chunk records where the room sits on the page, so the Game Master
// can be shown the map around the party's room during play.
//
// An uploaded map image (PNG, JPG, GIF) is one map page (page 1), named after
// its file. After a page is read, its rooms are listed in roomsToCheck and
// checked one by one (lib/rag/map-room-check.ts).

import type { SupabaseClient } from '@supabase/supabase-js';
import { embedBatch } from './embed';
import { deleteMapImages, mapImagePath, saveMapPageImage } from './map-images';
import { renderImageMap, renderMapPage, renderPageThumbnails } from './pdf-pages';
import {
  classifyMapPages,
  formatMapOverviewMarkdown,
  formatMapRoomMarkdown,
  roomConnections,
  transcribeMapPage,
  type MapTranscription,
} from './map-vision';
import { isImageMapFile, mapNameFromFile } from './module-file-types';
import type { RoomToCheck } from './map-room-check';
import type { ChunkMetadata } from './types';

export interface MapPageContext {
  supabase: SupabaseClient;
  campaignId: string;
  userId: string;
  gameSystem: string;
  /** Storage object name — matched against metadata.title like every other chunk of this file. */
  fileName: string;
  fileBuffer: Buffer;
}

export interface IndexMapPageResult {
  pageNumber: number;
  mapsFound: number;
  roomsFound: number;
  truncated: boolean;
  /** False when the page couldn't be read at all (API or parse failure). */
  read: boolean;
  /** Rooms read but not yet checked one by one (map-room-check.ts). */
  roomsToCheck?: RoomToCheck[];
  /** Rooms already checked one by one. */
  roomsChecked?: number;
  /** Rooms whose check failed; they keep their first reading. */
  roomsUnchecked?: number;
}

/** Removes this file's map chunks — every page, or just one page. */
export async function deleteMapChunks(
  supabase: SupabaseClient,
  campaignId: string,
  fileName: string,
  pageNumber?: number
): Promise<void> {
  let query = supabase
    .from('campaign_embeddings')
    .delete()
    .eq('campaign_id', campaignId)
    .eq('source_type', 'user_pdf')
    .eq('metadata->>title', fileName)
    .eq('metadata->>category', 'map_layout');
  if (pageNumber != null) query = query.eq('metadata->>pageNumber', String(pageNumber));

  const { error } = await query;
  if (error) throw new Error(`Failed to remove previous map data: ${error.message}`);
}

/**
 * Returns the page numbers that hold maps. Existing map data is only touched
 * once classification has succeeded: pages that no longer hold a map lose
 * their old rows here, and map pages keep theirs until indexMapPage has a
 * replacement ready. A failed scan leaves everything as it was.
 */
export async function findMapPages(ctx: MapPageContext): Promise<number[]> {
  // An uploaded image is one map; there are no pages to check.
  const mapPages = isImageMapFile(ctx.fileName)
    ? [1]
    : await classifyMapPages(await renderPageThumbnails(ctx.fileBuffer));
  await deleteStaleMapChunks(ctx, mapPages);
  await deleteMapImages(ctx.supabase, ctx.userId, ctx.campaignId, ctx.fileName, mapPages).catch((err) =>
    console.warn('[map-pages] Failed to remove old map images:', err)
  );
  return mapPages;
}

async function deleteStaleMapChunks(ctx: MapPageContext, mapPages: number[]): Promise<void> {
  let query = ctx.supabase
    .from('campaign_embeddings')
    .delete()
    .eq('campaign_id', ctx.campaignId)
    .eq('source_type', 'user_pdf')
    .eq('metadata->>title', ctx.fileName)
    .eq('metadata->>category', 'map_layout');
  if (mapPages.length > 0) query = query.not('metadata->>pageNumber', 'in', `(${mapPages.join(',')})`);

  const { error } = await query;
  if (error) throw new Error(`Failed to remove old map data: ${error.message}`);
}

/**
 * Reads one map page and replaces its map chunks. The old rows are removed only
 * after the new reading and its embeddings are ready, so a failed or empty
 * reading keeps whatever the page had before.
 */
/**
 * An uploaded image is known by its file name, whatever title the scan read:
 * the uploader named it. A second map in the same image keeps its own title
 * after the file's name, so the two stay apart.
 */
export function nameImageMaps(maps: MapTranscription[], fileName: string): MapTranscription[] {
  const name = mapNameFromFile(fileName);
  if (!name) return maps;
  return maps.map((map, i) => ({ ...map, mapLabel: i === 0 ? name : `${name}: ${map.mapLabel}` }));
}

export async function indexMapPage(ctx: MapPageContext, pageNumber: number): Promise<IndexMapPageResult> {
  const isImage = isImageMapFile(ctx.fileName);
  const images = isImage ? await renderImageMap(ctx.fileBuffer) : await renderMapPage(ctx.fileBuffer, pageNumber);
  const reading = await transcribeMapPage(images);
  if (isImage && reading.maps) reading.maps = nameImageMaps(reading.maps, ctx.fileName);

  if (!reading.maps || reading.maps.length === 0) {
    return { pageNumber, mapsFound: 0, roomsFound: 0, truncated: reading.truncated, read: reading.maps !== null };
  }

  const rows: { content: string; metadata: ChunkMetadata }[] = [];
  for (const map of reading.maps) {
    const base: ChunkMetadata = {
      gameSystem: ctx.gameSystem,
      source: 'user_pdf',
      category: 'map_layout',
      title: ctx.fileName,
      pageNumber,
      mapLabel: map.mapLabel,
    };
    rows.push({
      content: formatMapOverviewMarkdown(map),
      metadata: {
        ...base,
        mapOverview: true,
        roomKeys: map.rooms.map((r) => r.key),
        ...(map.legendBox ? { legendBox: map.legendBox } : {}),
      },
    });
    for (const room of map.rooms) {
      rows.push({
        content: formatMapRoomMarkdown(map, room),
        metadata: {
          ...base,
          roomKey: room.key,
          ...(room.position ? { position: room.position } : {}),
          connectsTo: roomConnections(room.exits),
        },
      });
    }
  }

  const embeddings = await embedBatch(rows.map((r) => r.content));

  // The page image the Game Master is shown in play. A failure here doesn't
  // stop the rooms being saved: play falls back to the text alone.
  try {
    const path = mapImagePath(ctx.userId, ctx.campaignId, ctx.fileName, pageNumber);
    await saveMapPageImage(ctx.supabase, path, images.sourcePng);
  } catch (err) {
    console.warn(`[map-pages] Failed to save the image of page ${pageNumber}:`, err);
  }

  // Replace: delete the page's old rows, then insert the new ones right away.
  await deleteMapChunks(ctx.supabase, ctx.campaignId, ctx.fileName, pageNumber);
  const { error } = await ctx.supabase.from('campaign_embeddings').insert(
    rows.map((row, i) => ({
      campaign_id: ctx.campaignId,
      user_id: ctx.userId,
      game_system: ctx.gameSystem,
      content: row.content,
      embedding: embeddings[i],
      metadata: row.metadata,
      source_type: 'user_pdf' as const,
    }))
  );
  if (error) throw new Error(`Failed to save map data: ${error.message}`);

  return {
    pageNumber,
    mapsFound: reading.maps.length,
    roomsFound: reading.maps.reduce((sum, m) => sum + m.rooms.length, 0),
    truncated: reading.truncated,
    read: true,
    roomsToCheck: reading.maps.flatMap((m) => m.rooms.map((r) => ({ mapLabel: m.mapLabel, roomKey: r.key }))),
    roomsChecked: 0,
  };
}
