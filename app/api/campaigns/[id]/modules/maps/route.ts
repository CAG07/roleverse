// app/api/campaigns/[id]/modules/maps/route.ts
// Map reading for uploaded module PDFs and map images, run after a file's text is indexed
// (../ingest/route.ts). Split into small requests so no single one has to
// read every map, with progress saved in public.module_map_scans so an
// interrupted scan resumes the next time the campaign is opened:
// GET                — every map scan in this campaign (status and results).
// PUT  { fileName }  — start (or restart, for "Re-scan maps") a scan: find
//                      which pages hold maps.
// POST { fileName }  — the scan's next step: read the next unread map page and
//                      save its rooms, or check the next few of a read page's
//                      rooms one by one (lib/rag/map-room-check.ts).
// PUT and POST return 409 { busy: true } while another request is working on
// the same scan (a second tab, or a page still finishing after a reload).

import { NextRequest, NextResponse } from 'next/server';

import { findMapPages, indexMapPage, type MapPageContext } from '@/lib/rag/index-map-pages';
import { checkMapRooms } from '@/lib/rag/map-room-check';
import {
  afterRoomCheck,
  claimNewScan,
  claimReadingScan,
  finishFindingPages,
  listMapScans,
  nextStep,
  recordPageResult,
} from '@/lib/rag/map-scans';
import { hasMapsToRead } from '@/lib/rag/module-file-types';
import { authAndCampaign, downloadModuleFile } from '@/lib/campaigns/module-file-access';
import { consumeAiQuota, isAiQuotaExhausted, quotaExceededMessage, quotaExceededResponse } from '@/lib/usage/quota';
import { clientErrorMessage } from '@/lib/security/client-error';

type RouteParams = { params: Promise<{ id: string }> };

// Reading a large map (40+ rooms with exits) is one long vision call; finding
// map pages renders a thumbnail of every page. Both can pass 60 seconds.
// lib/rag/map-scans.ts treats a claim older than this as abandoned.
export const maxDuration = 300;

const BUSY = { error: 'Maps for this file are already being read.', busy: true };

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
    });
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

    const step = nextStep(scan);
    if (step === null) {
      return NextResponse.json({ scan: await recordPageResult(supabase, id, scan, null) });
    }
    const pageNumber = step.pageNumber;

    // Per-user daily caps: reading a page is one vision call and consumes one
    // map_page_read unit; checking a room is one vision call and consumes one
    // map_room_check unit, before the call. Consumed only once this request
    // holds the claim and has work to do, so a busy (409) or finished scan
    // spends nothing. When refused, the claim is released with no result
    // recorded, leaving the scan's progress (and any unchecked rooms) as it
    // was, to continue on a later day. Fails open on RPC error; see
    // lib/usage/quota.ts.
    if (step.kind === 'read' && !(await consumeAiQuota(supabase, 'map_page_read')).allowed) {
      await recordPageResult(supabase, id, scan, null);
      return quotaExceededResponse('map_page_read');
    }
    let roomsToTry = step.kind === 'check' ? step.rooms : [];
    if (step.kind === 'check') {
      const allowed: typeof roomsToTry = [];
      for (const room of roomsToTry) {
        if (!(await consumeAiQuota(supabase, 'map_room_check')).allowed) break;
        allowed.push(room);
      }
      if (allowed.length === 0) {
        await recordPageResult(supabase, id, scan, null);
        return quotaExceededResponse('map_room_check');
      }
      roomsToTry = allowed;
    }

    // A page that throws (download, embedding, or save failure) is recorded as
    // unreadable, so the scan moves on instead of retrying it forever. A room
    // check that throws leaves those rooms as first read and moves on too.
    let result;
    try {
      // Room checks work from the saved page image, not the uploaded file.
      let fileBuffer: MapPageContext['fileBuffer'] = Buffer.alloc(0);
      if (step.kind === 'read') {
        const file = await downloadModuleFile(supabase, user.id, id, fileName);
        if (file.error !== null) throw new Error(file.error);
        fileBuffer = file.buffer;
      }
      const ctx: MapPageContext = {
        supabase,
        campaignId: id,
        userId: user.id,
        gameSystem: access.gameSystem,
        fileName,
        fileBuffer,
      };
      const startedAt = Date.now();
      if (step.kind === 'read') {
        result = await indexMapPage(ctx, pageNumber);
        // Watch how long one page read takes; very long reads risk proxy and
        // serverless timeouts (maxDuration above).
        console.info(`[maps] Read page ${pageNumber} of ${fileName} in ${Date.now() - startedAt}ms`);
      } else {
        const checked = await checkMapRooms(ctx, pageNumber, roomsToTry).catch((err) => {
          console.warn(`[maps] Room check failed on page ${pageNumber} of ${fileName}:`, err);
          return [];
        });
        console.info(
          `[maps] Checked ${checked.length} of ${roomsToTry.length} rooms on page ${pageNumber} of ${fileName} in ${Date.now() - startedAt}ms`
        );
        result = afterRoomCheck(scan.pageResults.find((r) => r.pageNumber === pageNumber)!, roomsToTry, checked);
      }
    } catch (err) {
      console.warn(`[maps] Failed on map page ${pageNumber} of ${fileName}:`, err);
      result =
        step.kind === 'read'
          ? { pageNumber, mapsFound: 0, roomsFound: 0, truncated: false, read: false }
          : afterRoomCheck(scan.pageResults.find((r) => r.pageNumber === pageNumber)!, roomsToTry, []);
    }

    return NextResponse.json({ scan: await recordPageResult(supabase, id, scan, result) });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err, 'Failed to read map page') }, { status: 500 });
  }
}
