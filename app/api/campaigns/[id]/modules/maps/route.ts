// app/api/campaigns/[id]/modules/maps/route.ts
// Map reading for uploaded module PDFs and map images, run after a file's text is indexed
// (../ingest/route.ts). Split into small requests so no single one has to
// read every map, with progress saved in public.module_map_scans so an
// interrupted scan resumes the next time the campaign is opened:
// GET                — every map scan in this campaign (status and results).
// PUT  { fileName }  — start (or restart, for "Re-scan maps") a scan: find
//                      which pages hold maps.
// POST { fileName }  — read the scan's next unread map page and save its rooms.
// PATCH { fileName, pageNumber } — add a page the search missed (a PDF's map
//                      the player names by page number); POST then reads it.
// PUT and POST return 409 { busy: true } while another request is working on
// the same scan (a second tab, or a page still finishing after a reload).

import { NextRequest, NextResponse } from 'next/server';

import { findMapPages, indexMapPage, type MapPageContext } from '@/lib/rag/index-map-pages';
import { hasMapsToRead, isImageMapFile } from '@/lib/rag/module-file-types';
import { pdfPageCount } from '@/lib/rag/pdf-pages';
import {
  addMapPage,
  addMapPageProblem,
  claimNewScan,
  claimReadingScan,
  finishFindingPages,
  listMapScans,
  nextUnreadPage,
  pagesWithMaps,
  recordPageResult,
  reopenUnreadPages,
  scanNeedsRestart,
  unreadPages,
} from '@/lib/rag/map-scans';
import { authAndCampaign, downloadModuleFile } from '@/lib/campaigns/module-file-access';
import { consumeAiQuota, isAiQuotaExhausted, quotaExceededMessage, quotaExceededResponse } from '@/lib/usage/quota';
import { clientErrorMessage } from '@/lib/security/client-error';

type RouteParams = { params: Promise<{ id: string }> };

// Reading a large map (40+ rooms with exits) is one long vision call; finding
// map pages renders a thumbnail of every page. Both can pass 60 seconds.
// lib/rag/map-scans.ts treats a claim older than this as abandoned.
export const maxDuration = 300;

const BUSY = { error: 'Maps for this file are already being read.', busy: true };
const UP_TO_DATE = { error: 'Maps for this file are already up to date.', upToDate: true };

async function readPdfFileName(request: NextRequest): Promise<string | NextResponse> {
  let body: { fileName?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  if (!body.fileName) {
    return NextResponse.json({ error: 'Missing required field: fileName' }, { status: 400 });
  }
  if (!hasMapsToRead(body.fileName)) {
    return NextResponse.json({ error: 'Only PDF files and map images contain maps.' }, { status: 400 });
  }
  return body.fileName;
}

function errorMessage(err: unknown, fallback: string): string {
  return clientErrorMessage(err, fallback, 'maps');
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const access = await authAndCampaign(id);
  if (access.error !== null) return NextResponse.json({ error: access.error }, { status: access.status });

  try {
    return NextResponse.json({ scans: await listMapScans(access.supabase, id) });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err, 'Failed to load map scans') }, { status: 500 });
  }
}

export async function PUT(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const access = await authAndCampaign(id);
  if (access.error !== null) return NextResponse.json({ error: access.error }, { status: access.status });
  const fileName = await readPdfFileName(request);
  if (fileName instanceof NextResponse) return fileName;

  const { supabase, user } = access;

  // Maps are read once per upload, and once more after a map-reading
  // improvement. A current, clean scan is never restarted: it would cost a
  // vision call per map page for the same result. Checked before anything is
  // claimed or charged.
  // Pages already read with a map stay map pages, so a fresh search can't
  // lose one it misses (a page the player added, say).
  let keepPages: number[] = [];
  try {
    const existing = (await listMapScans(supabase, id)).find((s) => s.fileName === fileName) ?? null;
    if (existing?.busy) return NextResponse.json(BUSY, { status: 409 });
    if (!scanNeedsRestart(existing)) return NextResponse.json(UP_TO_DATE, { status: 409 });
    keepPages = existing ? pagesWithMaps(existing.pageResults) : [];
    // Only some pages couldn't be read: read just those again (each read is
    // charged as a page read in POST), not the whole file.
    const retryPages = existing ? unreadPages(existing) : [];
    if (existing && retryPages.length > 0) {
      if (!(await reopenUnreadPages(supabase, id, existing, retryPages))) {
        return NextResponse.json(BUSY, { status: 409 });
      }
      return NextResponse.json({ mapPages: existing.mapPages, retryingPages: retryPages });
    }
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err, 'Failed to start the map scan') }, { status: 500 });
  }

  // Per-user daily cap: finding map pages sends a thumbnail of every page to
  // a vision model. Claiming restarts the scan and clears its saved progress,
  // so a user already at the cap is refused here, before the claim, without
  // spending anything. The unit itself is consumed only after the claim and
  // the download succeed (below). Fails open on error; see lib/usage/quota.ts.
  if (await isAiQuotaExhausted(supabase, user.id, 'map_scan_start')) {
    return quotaExceededResponse('map_scan_start');
  }

  try {
    if (!(await claimNewScan(supabase, id, user.id, fileName))) {
      return NextResponse.json(BUSY, { status: 409 });
    }
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err, 'Failed to start the map scan') }, { status: 500 });
  }

  try {
    const file = await downloadModuleFile(supabase, user.id, id, fileName);
    if (file.error !== null) throw new Error(file.error);
    // Only refused here if another request used the last unit since the
    // check above; the scan is released as failed with the limit message.
    if (!(await consumeAiQuota(supabase, 'map_scan_start')).allowed) {
      await finishFindingPages(supabase, id, fileName, { error: quotaExceededMessage('map_scan_start') }).catch(() => {});
      return quotaExceededResponse('map_scan_start');
    }
    const mapPages = await findMapPages({
      supabase,
      campaignId: id,
      userId: user.id,
      gameSystem: access.gameSystem,
      fileName,
      fileBuffer: file.buffer,
    }, keepPages);
    await finishFindingPages(supabase, id, fileName, { mapPages });
    return NextResponse.json({ mapPages });
  } catch (err) {
    const message = errorMessage(err, 'Failed to look for maps.');
    await finishFindingPages(supabase, id, fileName, { error: message }).catch(() => {});
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const access = await authAndCampaign(id);
  if (access.error !== null) return NextResponse.json({ error: access.error }, { status: access.status });
  const fileName = await readPdfFileName(request);
  if (fileName instanceof NextResponse) return fileName;

  const { supabase, user } = access;

  try {
    const scan = await claimReadingScan(supabase, id, fileName);
    if (!scan) return NextResponse.json(BUSY, { status: 409 });

    const pageNumber = nextUnreadPage(scan);
    if (pageNumber === null) {
      return NextResponse.json({ scan: await recordPageResult(supabase, id, scan, null) });
    }

    // Per-user daily cap: each POST reads one map page with one vision call.
    // Consumed only once this request holds the claim and has a page to read,
    // so a busy (409) or finished scan spends nothing. When refused, the
    // claim is released with no result recorded, leaving the scan's progress
    // as it was. Fails open on RPC error; see lib/usage/quota.ts.
    if (!(await consumeAiQuota(supabase, 'map_page_read')).allowed) {
      await recordPageResult(supabase, id, scan, null);
      return quotaExceededResponse('map_page_read');
    }

    // A page that throws (download, embedding, or save failure) is recorded as
    // unreadable, so the scan moves on instead of retrying it forever.
    let result;
    try {
      const file = await downloadModuleFile(supabase, user.id, id, fileName);
      if (file.error !== null) throw new Error(file.error);
      const ctx: MapPageContext = {
        supabase,
        campaignId: id,
        userId: user.id,
        gameSystem: access.gameSystem,
        fileName,
        fileBuffer: file.buffer,
      };
      const startedAt = Date.now();
      result = await indexMapPage(ctx, pageNumber);
      // Watch how long one page read takes; very long reads risk proxy and
      // serverless timeouts (maxDuration above).
      console.info(`[maps] Read page ${pageNumber} of ${fileName} in ${Date.now() - startedAt}ms`);
    } catch (err) {
      console.warn(`[maps] Failed to read map page ${pageNumber} of ${fileName}:`, err);
      result = { pageNumber, mapsFound: 0, roomsFound: 0, truncated: false, read: false };
    }

    return NextResponse.json({ scan: await recordPageResult(supabase, id, scan, result) });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err, 'Failed to read map page') }, { status: 500 });
  }
}

// Adds a page the search missed. Nothing is read or charged here: the page is
// queued, and POST reads it (one page read, as for any map page).
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const access = await authAndCampaign(id);
  if (access.error !== null) return NextResponse.json({ error: access.error }, { status: access.status });

  let body: { fileName?: unknown; pageNumber?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const fileName = typeof body.fileName === 'string' ? body.fileName : '';
  if (!fileName || !hasMapsToRead(fileName) || isImageMapFile(fileName)) {
    return NextResponse.json({ error: 'Map pages can be added to PDF files only.' }, { status: 400 });
  }
  const { supabase, user } = access;

  try {
    const scan = (await listMapScans(supabase, id)).find((s) => s.fileName === fileName) ?? null;
    if (scan?.busy) return NextResponse.json(BUSY, { status: 409 });
    const problem = addMapPageProblem(scan, body.pageNumber);
    if (problem || !scan) return NextResponse.json({ error: problem }, { status: 400 });

    const file = await downloadModuleFile(supabase, user.id, id, fileName);
    if (file.error !== null) throw new Error(file.error);
    const outOfRange = addMapPageProblem(scan, body.pageNumber, await pdfPageCount(file.buffer));
    if (outOfRange) return NextResponse.json({ error: outOfRange }, { status: 400 });

    const pageNumber = body.pageNumber as number;
    if (!(await addMapPage(supabase, id, scan, pageNumber))) {
      return NextResponse.json(BUSY, { status: 409 });
    }
    return NextResponse.json({ pageNumber });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err, 'Failed to add the map page.') }, { status: 500 });
  }
}
