// app/api/campaigns/[id]/modules/ingest/route.ts
// POST — index (or re-index) one uploaded module file's text from the
// 'campaign-pdfs' Storage bucket into campaign_embeddings, so the Game Master
// and Rules Arbiter can retrieve it (the Lore Keeper does not do RAG search).
// Map pages are found and read afterwards through ../maps/route.ts; an
// uploaded map image has no text and goes straight there.
// PUT — the one-time upgrade of a file whose text was read an older way
// (TEXT_INDEX_VERSION in lib/rag/ingest-campaign-pdf.ts): its text is read
// again (maps untouched), so room entries are complete and in order. Runs only for a file that needs it (409 otherwise)
// and doesn't count against the daily indexing limit; the new text replaces
// the old only once it is all in.
// DELETE — remove a file's indexed chunks, map chunks included, and its map
// scan progress (called when the file itself is deleted from Storage, so RAG
// content doesn't outlive its source).

import { NextRequest, NextResponse } from 'next/server';

import {
  ingestCampaignPdf,
  deleteIndexedPdfChunks,
  needsTextReindex,
} from '@/lib/rag/ingest-campaign-pdf';
import { deleteMapScan } from '@/lib/rag/map-scans';
import { deleteMapImages } from '@/lib/rag/map-images';
import { isImageMapFile } from '@/lib/rag/module-file-types';
import {
  authAndCampaign,
  downloadModuleFile,
  moduleFileExists,
} from '@/lib/campaigns/module-file-access';
import { consumeAiQuota, quotaExceededResponse } from '@/lib/usage/quota';
import { clientErrorMessage } from '@/lib/security/client-error';

type RouteParams = { params: Promise<{ id: string }> };

export const maxDuration = 60;

async function readFileName(request: NextRequest): Promise<string | NextResponse> {
  try {
    const body = (await request.json()) as { fileName?: string };
    if (!body.fileName) {
      return NextResponse.json({ error: 'Missing required field: fileName' }, { status: 400 });
    }
    return body.fileName;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const { error, status, supabase, user, gameSystem } = await authAndCampaign(id);

  if (error || !supabase || !user || !gameSystem) {
    return NextResponse.json({ error }, { status });
  }

  const fileName = await readFileName(request);
  if (fileName instanceof NextResponse) return fileName;

  // A map image has no text to index; its map is read through ../maps.
  if (isImageMapFile(fileName)) return NextResponse.json({ chunksIndexed: 0 });

  const file = await downloadModuleFile(supabase, user.id, id, fileName);
  if (file.error !== null) {
    return NextResponse.json({ error: file.error }, { status: 404 });
  }

  // Per-user daily cap: indexing embeds every chunk of the file. Checked after
  // the download succeeds so a missing file costs nothing. Fails open on RPC
  // error; see lib/usage/quota.ts.
  if (!(await consumeAiQuota(supabase, 'module_ingest')).allowed) {
    return quotaExceededResponse('module_ingest');
  }

  try {
    const result = await ingestCampaignPdf({
      supabase,
      campaignId: id,
      userId: user.id,
      gameSystem,
      fileName,
      fileBuffer: file.buffer,
      stillWanted: () => moduleFileExists(supabase, user.id, id, fileName),
    });
    return NextResponse.json(result);
  } catch (err) {
    const message = clientErrorMessage(err, 'Failed to index file', 'module-ingest');
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function PUT(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const { error, status, supabase, user, gameSystem } = await authAndCampaign(id);
  if (error || !supabase || !user || !gameSystem) {
    return NextResponse.json({ error }, { status });
  }

  const fileName = await readFileName(request);
  if (fileName instanceof NextResponse) return fileName;

  try {
    if (isImageMapFile(fileName) || !(await needsTextReindex(supabase, id, fileName))) {
      return NextResponse.json(
        { error: 'This file is already up to date.', upToDate: true },
        { status: 409 }
      );
    }
    const file = await downloadModuleFile(supabase, user.id, id, fileName);
    if (file.error !== null) return NextResponse.json({ error: file.error }, { status: 404 });
    const result = await ingestCampaignPdf({
      supabase,
      campaignId: id,
      userId: user.id,
      gameSystem,
      fileName,
      fileBuffer: file.buffer,
      stillWanted: () => moduleFileExists(supabase, user.id, id, fileName),
    });
    console.info(
      `[module-ingest] Upgraded the index of ${fileName}: ${result.chunksIndexed} chunks`
    );
    return NextResponse.json(result);
  } catch (err) {
    const message = clientErrorMessage(err, 'Failed to update the file index', 'module-ingest');
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const { error, status, supabase, user } = await authAndCampaign(id);

  if (error || !supabase) {
    return NextResponse.json({ error }, { status });
  }

  const fileName = await readFileName(request);
  if (fileName instanceof NextResponse) return fileName;

  try {
    await deleteIndexedPdfChunks(supabase, id, fileName);
    await deleteMapScan(supabase, id, fileName);
    await deleteMapImages(supabase, user.id, id, fileName);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = clientErrorMessage(err, 'Failed to delete indexed chunks', 'module-ingest');
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
