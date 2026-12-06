// lib/rag/ingest-campaign-pdf.ts
// Indexes a single player-uploaded file (PDF, plain text, or Markdown) into
// campaign_embeddings so the Rules Arbiter can retrieve it via
// match_campaign_priority_embeddings (guaranteed, non-competing against
// baseline SRD) and, on the general baseline+campaign pool, via
// match_rules_embeddings too. The Lore Keeper does not do RAG search at all —
// it reads campaigns.notes + session transcripts directly — so this content
// is Rules-Arbiter- and Game-Master-only.
//
// Unlike lib/rag/ingest.ts (baseline system rules — service-role client,
// generation-swap, campaign_id IS NULL), this writes campaign-scoped rows
// (source_type = 'user_pdf') through the request-scoped, RLS-protected
// Supabase client. RLS already allows this: the "Users can create embeddings"
// policy permits inserting rows where campaign_id IS NOT NULL AND
// auth.uid() = user_id (see 20260301000000_rag_phase_6a.sql) — no service-role
// client needed. match_rules_embeddings already unions baseline rows
// (campaign_id IS NULL) with a campaign's own rows in one query, and the
// Rules Arbiter already passes campaignId on every search, so nothing on the
// retrieval side needs to change.

import type { SupabaseClient } from '@supabase/supabase-js';
import './pdf-polyfills';
import { getDocumentProxy } from 'unpdf';
import { pageTextWithLabelsInPlace, type PageTextItem } from './page-text';
import { chunkText } from './chunk';
import { embedBatch } from './embed';
import { extractYoutubeVideoId } from '@/lib/scenes/youtube';
import { listCampaignSceneFilenames, extractImageRef } from '@/lib/scenes/image-ref';
import type { ChunkMetadata } from './types';
import { UserFacingError } from '@/lib/security/client-error';

const UPSERT_BATCH_SIZE = 50;

export interface IngestCampaignPdfOptions {
  supabase: SupabaseClient;
  campaignId: string;
  userId: string;
  gameSystem: string;
  /** Display filename — stored in metadata.title so the UI can show per-file indexed status. */
  fileName: string;
  fileBuffer: Buffer;
  /**
   * Checked once the new text is all in, before it replaces the old: false
   * (the file was deleted meanwhile) removes the new text again.
   */
  stillWanted?: () => Promise<boolean>;
}

export interface IngestCampaignPdfResult {
  chunksIndexed: number;
  pages: number;
}

/** Plain text and Markdown need no parsing — only .pdf goes through per-page extraction. */
function isPlainTextFile(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return lower.endsWith('.txt') || lower.endsWith('.md');
}

export async function ingestCampaignPdf(
  options: IngestCampaignPdfOptions
): Promise<IngestCampaignPdfResult> {
  const { supabase, campaignId, userId, gameSystem, fileName, fileBuffer } = options;
  const isPdf = !isPlainTextFile(fileName);

  // Extracted per-page (not as one flattened string) so each resulting chunk can
  // carry a real page number in its metadata. Plain .txt/.md has no page concept,
  // so it's treated as a single "page" with no page number attached to its chunks.
  // Map pages are found and read separately afterwards (lib/rag/index-map-pages.ts),
  // one request per page, so map reading never shares this request's time limit.
  let pageTexts: string[];
  let pages: number;
  if (isPdf) {
    const pdf = await getDocumentProxy(new Uint8Array(fileBuffer));
    // Room labels printed in the margin are put back in front of their own
    // line (lib/rag/page-text.ts); otherwise the text is read as extracted.
    pageTexts = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const { items } = await (await pdf.getPage(p)).getTextContent();
      const pageItems: PageTextItem[] = items
        .filter(
          (item): item is Extract<typeof item, { str: string }> & { width: number; hasEOL?: boolean } =>
            'str' in item
        )
        .map((item) => ({
          str: item.str,
          x: item.transform[4],
          y: item.transform[5],
          width: item.width,
          hasEOL: item.hasEOL,
        }));
      pageTexts.push(pageTextWithLabelsInPlace(pageItems).trim());
    }
    pages = pageTexts.length;
  } else {
    pageTexts = [fileBuffer.toString('utf-8').trim()];
    pages = 1;
  }
  const text = pageTexts.join('\n\n').trim();
  if (!text) {
    throw new UserFacingError(
      'No extractable text found in this file (a PDF may be a scanned image without OCR).'
    );
  }

  // The new chunks are written first, tagged with this run, and the file's
  // older chunks are removed only once all of them are in: a run that fails
  // part way leaves the previous text in place (its own partial rows are taken
  // out again). If two runs overlap, the newer one wins and the older one
  // removes its own rows. Map rows are left alone: map reading replaces them
  // page by page (lib/rag/index-map-pages.ts).
  const run = newIndexRun();

  // A player can reference their own already-uploaded Scene Library image by
  // filename inside this document's text — fetched once, checked per chunk
  // below, same idea as the youtubeVideoId detection.
  const sceneFilenames = await listCampaignSceneFilenames(supabase, userId, campaignId);

  // Chunked per page rather than on the flattened document, so a chunk never
  // spans a page boundary — the trade-off is that content that used to be
  // joined into one chunk right at a boundary now splits into two (each still
  // gets its own overlapChars overlap, just not across pages). That's an
  // acceptable cost: a chunk spanning two pages couldn't be given one accurate
  // page number anyway, and precise page attribution is the whole point here.
  // chunkIndex records each chunk's place on its page, so a passage that runs
  // over a chunk boundary (a room's keyed entry, for example) can be read on.
  const pageChunks: { content: string; pageNumber?: number; chunkIndex: number }[] =
    pageTexts.flatMap((pageText, i) =>
      chunkText(pageText, { overlapLongParagraphs: true }).map((content, chunkIndex) => ({
        content,
        chunkIndex,
        ...(isPdf ? { pageNumber: i + 1 } : {}),
      }))
    );
  let chunksIndexed = 0;

  try {
    for (let i = 0; i < pageChunks.length; i += UPSERT_BATCH_SIZE) {
      const batch = pageChunks.slice(i, i + UPSERT_BATCH_SIZE);
      const embeddings = await embedBatch(batch.map((c) => c.content));

      const rows = batch.map((chunk, j) => {
        // A player can write a YouTube link directly into their own uploaded
        // document (e.g. "when the party reaches the chapel: youtu.be/xyz") —
        // tag whichever chunk contains it so the Game Master can auto-attach it
        // as scene media when narration matches that same chunk. Same idea for
        // a Scene Library image referenced by filename.
        const youtubeVideoId = extractYoutubeVideoId(chunk.content);
        const imageRef = extractImageRef(chunk.content, sceneFilenames);
        const metadata: ChunkMetadata = {
          gameSystem,
          source: 'user_pdf',
          category: 'module',
          title: fileName,
          chunkIndex: chunk.chunkIndex,
          textVersion: TEXT_INDEX_VERSION,
          indexRun: run,
          ...(chunk.pageNumber != null ? { pageNumber: chunk.pageNumber } : {}),
          ...(youtubeVideoId ? { youtubeVideoId } : {}),
          ...(imageRef ? { imageRef } : {}),
        };

        return {
          campaign_id: campaignId,
          user_id: userId,
          game_system: gameSystem,
          content: chunk.content,
          embedding: embeddings[j],
          metadata,
          source_type: 'user_pdf' as const,
        };
      });

      const { error } = await supabase.from('campaign_embeddings').insert(rows);
      if (error) throw new Error(`Failed to index chunk batch: ${error.message}`);

      chunksIndexed += rows.length;
    }
  } catch (err) {
    // Leave the file as it was: take out this run's partial rows.
    await deleteIndexRun(supabase, campaignId, fileName, run).catch(() => {});
    throw err;
  }

  if (options.stillWanted && !(await options.stillWanted())) {
    await deleteIndexRun(supabase, campaignId, fileName, run);
    throw new UserFacingError('This file was deleted while it was being indexed.');
  }
  await replaceOlderRuns(supabase, campaignId, fileName, run);
  return { chunksIndexed, pages };
}

/** A sortable id for one indexing run: newer runs sort after older ones. */
function newIndexRun(): string {
  return `${String(Date.now()).padStart(15, '0')}-${Math.random().toString(36).slice(2, 8)}`;
}

function moduleTextRows(supabase: SupabaseClient, campaignId: string, fileName: string) {
  return supabase
    .from('campaign_embeddings')
    .delete()
    .eq('campaign_id', campaignId)
    .eq('source_type', 'user_pdf')
    .eq('metadata->>title', fileName)
    .neq('metadata->>category', 'map_layout');
}

async function deleteIndexRun(
  supabase: SupabaseClient,
  campaignId: string,
  fileName: string,
  run: string
) {
  const { error } = await moduleTextRows(supabase, campaignId, fileName).eq(
    'metadata->>indexRun',
    run
  );
  if (error) throw new Error(`Failed to remove a partial index: ${error.message}`);
}

/**
 * After a run's rows are all in: if a newer run has started meanwhile, this
 * one steps aside (removes its own rows); otherwise it removes the file's
 * text from older runs, and from before runs were tagged.
 */
async function replaceOlderRuns(
  supabase: SupabaseClient,
  campaignId: string,
  fileName: string,
  run: string
) {
  const { data: newer } = await supabase
    .from('campaign_embeddings')
    .select('id')
    .eq('campaign_id', campaignId)
    .eq('source_type', 'user_pdf')
    .eq('metadata->>title', fileName)
    .gt('metadata->>indexRun', run)
    .limit(1);
  if ((newer ?? []).length > 0) {
    await deleteIndexRun(supabase, campaignId, fileName, run);
    return;
  }
  const { error } = await moduleTextRows(supabase, campaignId, fileName).or(
    `metadata->>indexRun.is.null,metadata->>indexRun.lt.${run}`
  );
  if (error) throw new Error(`Failed to remove the previous index: ${error.message}`);
}

/**
 * How module text is read. Each row records it (metadata.textVersion), and a
 * file whose text was read an older way is read again once, for free:
 * 1 (no field): before 2, without chunk order or room labels put back in
 *   place;
 * 2: chunk order (chunkIndex) and margin room labels in front of their line
 *   (lib/rag/page-text.ts).
 */
export const TEXT_INDEX_VERSION = 2;

/**
 * Only rows indexed before this time qualify a file for the free re-read, so
 * it can't be repeated at will: everything indexed since is the current
 * version.
 */
export const TEXT_INDEX_SINCE = '2026-12-20T00:00:00Z';

/**
 * Whether a file still has text read an older way (no textVersion), indexed
 * before TEXT_INDEX_SINCE. A run cut short (a timeout, say) leaves those
 * rows in place, so the file still qualifies and the next run tidies up.
 */
export async function needsTextReindex(
  supabase: SupabaseClient,
  campaignId: string,
  fileName: string
): Promise<boolean> {
  const { data } = await supabase
    .from('campaign_embeddings')
    .select('id')
    .eq('campaign_id', campaignId)
    .eq('source_type', 'user_pdf')
    .eq('metadata->>title', fileName)
    .neq('metadata->>category', 'map_layout')
    .is('metadata->>textVersion', null)
    .lt('created_at', TEXT_INDEX_SINCE)
    .limit(1);
  return (data ?? []).length > 0;
}

/**
 * Remove previously indexed chunks for a given source file (used before
 * re-indexing and on delete). keepMaps leaves its map_layout rows in place.
 */
export async function deleteIndexedPdfChunks(
  supabase: SupabaseClient,
  campaignId: string,
  fileName: string,
  options: { keepMaps?: boolean } = {}
): Promise<void> {
  let query = supabase
    .from('campaign_embeddings')
    .delete()
    .eq('campaign_id', campaignId)
    .eq('source_type', 'user_pdf')
    .eq('metadata->>title', fileName);
  if (options.keepMaps) query = query.neq('metadata->>category', 'map_layout');

  const { error } = await query;

  if (error) {
    throw new Error(`Failed to delete previously indexed PDF chunks: ${error.message}`);
  }
}
