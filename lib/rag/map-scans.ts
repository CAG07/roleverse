// lib/rag/map-scans.ts
// Saved progress of reading one module PDF's maps (public.module_map_scans),
// so an interrupted scan resumes the next time the campaign is opened.
//
// Every step (finding map pages, reading one page) first claims the scan:
// claimed_at is set only if no other request holds a fresh claim. A claim
// older than CLAIM_TIMEOUT_MS (the maps route's 5-minute limit) is treated as
// abandoned. A step that can't claim the scan returns "busy", and the panel
// waits and checks again instead of reading the same page twice.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { IndexMapPageResult } from './index-map-pages';
import type { MapLinks } from './map-links';
import { MAP_SCAN_VERSION } from './map-scan-version';

export const CLAIM_TIMEOUT_MS = 5 * 60 * 1000;

export type MapScanStatus = 'finding' | 'reading' | 'done' | 'failed';

export interface MapScan {
  fileName: string;
  status: MapScanStatus;
  mapPages: number[];
  pageResults: IndexMapPageResult[];
  error: string | null;
  /** True while a request is working on this scan. */
  busy: boolean;
  /** Which version of map reading produced it (map-scan-version.ts). */
  version: number;
  /** When this file was first scanned; the order uploads are compared in. */
  createdAt: string;
  /** How this file's maps relate to same-named maps in other uploads (map-links.ts). */
  mapLinks: MapLinks;
}

interface MapScanRow {
  file_name: string;
  status: MapScanStatus;
  map_pages: number[] | null;
  page_results: unknown;
  error: string | null;
  claimed_at: string | null;
  scan_version?: number | null;
  created_at?: string | null;
  map_links?: unknown;
}

const COLUMNS = 'file_name, status, map_pages, page_results, error, claimed_at, scan_version, created_at, map_links';

function staleBefore(): string {
  return new Date(Date.now() - CLAIM_TIMEOUT_MS).toISOString();
}

function unclaimedFilter(): string {
  return `claimed_at.is.null,claimed_at.lt."${staleBefore()}"`;
}

export function toMapScan(row: MapScanRow, now = Date.now()): MapScan {
  const claimedAt = row.claimed_at ? new Date(row.claimed_at).getTime() : null;
  return {
    fileName: row.file_name,
    status: row.status,
    mapPages: row.map_pages ?? [],
    pageResults: Array.isArray(row.page_results) ? (row.page_results as IndexMapPageResult[]) : [],
    error: row.error,
    busy: claimedAt !== null && now - claimedAt < CLAIM_TIMEOUT_MS,
    version: row.scan_version ?? 1,
    createdAt: row.created_at ?? new Date(0).toISOString(),
    mapLinks:
      typeof row.map_links === 'object' && row.map_links !== null && !Array.isArray(row.map_links)
        ? (row.map_links as MapLinks)
        : {},
  };
}

/** The next map page that hasn't been read yet, or null when all are done. */
export function nextUnreadPage(scan: Pick<MapScan, 'mapPages' | 'pageResults'>): number | null {
  const done = new Set(scan.pageResults.map((r) => r.pageNumber));
  return scan.mapPages.find((page) => !done.has(page)) ?? null;
}

/** What the restart checks need from a scan; the panel's own copy of the scan type fits it too. */
type ScanState = Pick<MapScan, 'status' | 'version' | 'busy' | 'mapPages'> & {
  pageResults: Pick<IndexMapPageResult, 'pageNumber' | 'read' | 'truncated'>[];
};

/**
 * Pages of a finished, current scan that couldn't be read at all: "Try again"
 * re-reads only these. A page cut off at the output limit isn't among them:
 * reading it again would be cut off the same way.
 */
export function unreadPages(scan: ScanState): number[] {
  if (scan.busy || scan.status !== 'done' || scan.version < MAP_SCAN_VERSION) return [];
  return scan.pageResults.filter((r) => !r.read).map((r) => r.pageNumber);
}

/**
 * A scan with something a retry can fix: the page search failed, it found no
 * maps (page detection can miss them), or a page couldn't be read.
 */
export function scanCanRetry(scan: ScanState): boolean {
  if (scan.busy) return false;
  if (scan.status === 'failed') return true;
  return scan.status === 'done' && (scan.mapPages.length === 0 || scan.pageResults.some((r) => !r.read));
}

/**
 * Whether reading this file's maps (again) is worth paying for: it was never
 * read, was read by an older version of map reading, or has something to fix.
 * A current, clean scan is never restarted, so maps are read once per upload.
 */
export function scanNeedsRestart(scan: ScanState | null): boolean {
  if (!scan) return true;
  if (scan.busy) return false;
  // An interrupted page search has nothing to resume: it starts over.
  if (scan.status === 'finding') return true;
  return scan.version < MAP_SCAN_VERSION || scanCanRetry(scan);
}

/** The pages read with at least one map on them, in page order. */
export function pagesWithMaps(results: Pick<IndexMapPageResult, 'pageNumber' | 'mapsFound' | 'read'>[]): number[] {
  return results
    .filter((r) => r.read && r.mapsFound > 0)
    .map((r) => r.pageNumber)
    .sort((a, b) => a - b);
}

/**
 * The map pages a fresh page search should read: the pages it found, plus
 * every page already read with a map on it (one the player added, say), so a
 * re-scan never loses a map the search misses this time.
 */
export function mergeMapPages(found: number[], keep: number[]): number[] {
  return [...new Set([...found, ...keep])].sort((a, b) => a - b);
}

/**
 * Why a page can't be added to a file's maps, or null when it can. The page
 * count is checked only when given (it needs the file).
 */
export function addMapPageProblem(
  scan: Pick<MapScan, 'status' | 'mapPages'> | null,
  pageNumber: unknown,
  pageCount?: number
): string | null {
  if (!scan) return "This file's maps haven't been looked for yet.";
  if (scan.status === 'finding' || scan.status === 'reading') return 'Maps for this file are still being read.';
  if (typeof pageNumber !== 'number' || !Number.isInteger(pageNumber) || pageNumber < 1) {
    return 'Enter a page number.';
  }
  if (pageCount !== undefined && pageNumber > pageCount) {
    return `Page ${pageNumber} doesn't exist; this file has ${pageCount} ${pageCount === 1 ? 'page' : 'pages'}.`;
  }
  if (scan.mapPages.includes(pageNumber)) return `Page ${pageNumber} has already been read for maps.`;
  return null;
}

/**
 * Adds a page the player says is a map to a finished scan and sets it back to
 * reading, so the next step reads just that page. False when another request
 * is working on the scan or it changed since it was read.
 */
export async function addMapPage(
  supabase: SupabaseClient,
  campaignId: string,
  scan: MapScan,
  pageNumber: number
): Promise<boolean> {
  const { data, error } = await supabase
    .from('module_map_scans')
    .update({
      status: 'reading',
      map_pages: mergeMapPages(scan.mapPages, [pageNumber]),
      error: null,
      updated_at: new Date().toISOString(),
    })
    .eq('campaign_id', campaignId)
    .eq('file_name', scan.fileName)
    .eq('status', scan.status)
    .or(unclaimedFilter())
    .select('file_name');
  if (error) throw new Error(`Failed to add the map page: ${error.message}`);
  return (data ?? []).length > 0;
}

/**
 * Sets a finished scan back to reading for just its unreadable pages: their
 * results are dropped, so the next steps read only those pages. False when
 * another request is working on the scan.
 */
export async function reopenUnreadPages(
  supabase: SupabaseClient,
  campaignId: string,
  scan: MapScan,
  pages: number[]
): Promise<boolean> {
  const retry = new Set(pages);
  const { data, error } = await supabase
    .from('module_map_scans')
    .update({
      status: 'reading',
      page_results: scan.pageResults.filter((r) => !retry.has(r.pageNumber)),
      error: null,
      updated_at: new Date().toISOString(),
    })
    .eq('campaign_id', campaignId)
    .eq('file_name', scan.fileName)
    .eq('status', 'done')
    .or(unclaimedFilter())
    .select('file_name');
  if (error) throw new Error(`Failed to retry the map pages: ${error.message}`);
  return (data ?? []).length > 0;
}

export async function listMapScans(supabase: SupabaseClient, campaignId: string): Promise<MapScan[]> {
  const { data, error } = await supabase.from('module_map_scans').select(COLUMNS).eq('campaign_id', campaignId);
  if (error) throw new Error(`Failed to load map scans: ${error.message}`);
  return ((data ?? []) as MapScanRow[]).map((row) => toMapScan(row));
}

/**
 * Starts (or restarts) a scan of this file and claims it. False when another
 * request is already working on it.
 */
export async function claimNewScan(
  supabase: SupabaseClient,
  campaignId: string,
  userId: string,
  fileName: string
): Promise<boolean> {
  const { error: insertError } = await supabase
    .from('module_map_scans')
    .upsert(
      {
        campaign_id: campaignId,
        owner_id: userId,
        file_name: fileName,
        status: 'finding',
        scan_version: MAP_SCAN_VERSION,
      },
      { onConflict: 'campaign_id,file_name', ignoreDuplicates: true }
    );
  if (insertError) throw new Error(`Failed to start the map scan: ${insertError.message}`);

  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from('module_map_scans')
    .update({
      status: 'finding',
      map_pages: [],
      page_results: [],
      error: null,
      claimed_at: now,
      updated_at: now,
      scan_version: MAP_SCAN_VERSION,
    })
    .eq('campaign_id', campaignId)
    .eq('file_name', fileName)
    .or(unclaimedFilter())
    .select('file_name');
  if (error) throw new Error(`Failed to start the map scan: ${error.message}`);
  return (data ?? []).length > 0;
}

/** Records which pages hold maps (or why the check failed) and releases the claim. */
export async function finishFindingPages(
  supabase: SupabaseClient,
  campaignId: string,
  fileName: string,
  outcome: { mapPages: number[] } | { error: string }
): Promise<void> {
  const changes =
    'error' in outcome
      ? { status: 'failed' as const, error: outcome.error }
      : { status: outcome.mapPages.length > 0 ? ('reading' as const) : ('done' as const), map_pages: outcome.mapPages };
  const { error } = await supabase
    .from('module_map_scans')
    .update({ ...changes, claimed_at: null, updated_at: new Date().toISOString() })
    .eq('campaign_id', campaignId)
    .eq('file_name', fileName);
  if (error) throw new Error(`Failed to save map scan progress: ${error.message}`);
}

/** Claims a scan that is reading pages. Null when it's busy or not reading. */
export async function claimReadingScan(
  supabase: SupabaseClient,
  campaignId: string,
  fileName: string
): Promise<MapScan | null> {
  const { data, error } = await supabase
    .from('module_map_scans')
    .update({ claimed_at: new Date().toISOString() })
    .eq('campaign_id', campaignId)
    .eq('file_name', fileName)
    .eq('status', 'reading')
    .or(unclaimedFilter())
    .select(COLUMNS);
  if (error) throw new Error(`Failed to continue the map scan: ${error.message}`);
  const row = (data ?? [])[0] as MapScanRow | undefined;
  return row ? toMapScan(row) : null;
}

/**
 * Saves one page's result (null when there was nothing left to read), marks
 * the scan done after its last page, and releases the claim.
 */
export async function recordPageResult(
  supabase: SupabaseClient,
  campaignId: string,
  scan: MapScan,
  result: IndexMapPageResult | null
): Promise<MapScan> {
  const pageResults = result
    ? [...scan.pageResults.filter((r) => r.pageNumber !== result.pageNumber), result]
    : scan.pageResults;
  const updated: MapScan = { ...scan, pageResults, busy: false };
  updated.status = nextUnreadPage(updated) === null ? 'done' : 'reading';

  const { error } = await supabase
    .from('module_map_scans')
    .update({
      page_results: pageResults,
      status: updated.status,
      claimed_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq('campaign_id', campaignId)
    .eq('file_name', scan.fileName);
  if (error) throw new Error(`Failed to save map scan progress: ${error.message}`);
  return updated;
}

export async function deleteMapScan(supabase: SupabaseClient, campaignId: string, fileName: string): Promise<void> {
  const { error } = await supabase
    .from('module_map_scans')
    .delete()
    .eq('campaign_id', campaignId)
    .eq('file_name', fileName);
  if (error) throw new Error(`Failed to remove the map scan: ${error.message}`);
}
