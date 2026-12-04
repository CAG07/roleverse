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

import type { SupabaseClient } from '@supabase/supabase-js';
import { embedBatch } from './embed';
import { deleteMapImages, mapImagePath, saveMapPageImage } from './map-images';
import { renderMapPage, renderPageThumbnails } from './pdf-pages';
import {
  classifyMapPages,
  formatMapOverviewMarkdown,
  formatMapRoomMarkdown,
  transcribeMapPage,
} from './map-vision';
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
  const thumbnails = await renderPageThumbnails(ctx.fileBuffer);
  const mapPages = await classifyMapPages(thumbnails);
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
export async function indexMapPage(ctx: MapPageContext, pageNumber: number): Promise<IndexMapPageResult> {
  const images = await renderMapPage(ctx.fileBuffer, pageNumber);
  const reading = await transcribeMapPage(images);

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
      metadata: { ...base, mapOverview: true, roomKeys: map.rooms.map((r) => r.key) },
    });
    for (const room of map.rooms) {
      rows.push({
        content: formatMapRoomMarkdown(map, room),
        metadata: {
          ...base,
          roomKey: room.key,
          ...(room.position ? { position: room.position } : {}),
          // Rooms reached along a corridor count as connected, so the Game
          // Master sees where a corridor exit actually leads.
          connectsTo: [
            ...new Set(room.exits.filter((e) => !e.toLevel).flatMap((e) => [e.to, ...e.reaches])),
          ].filter((key) => key !== 'corridor' && key !== 'outside'),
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
  };
}
