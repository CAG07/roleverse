// lib/rag/map-scans.ts
// Saved progress of reading one module PDF's maps (public.module_map_scans),
// so an interrupted scan resumes the next time the campaign is opened.
//
// Every step (finding map pages, reading one page, checking a batch of a
// page's rooms) first claims the scan:
// claimed_at is set only if no other request holds a fresh claim. A claim
// older than CLAIM_TIMEOUT_MS (the maps route's 5-minute limit) is treated as
// abandoned. A step that can't claim the scan returns "busy", and the panel
// waits and checks again instead of reading the same page twice.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { IndexMapPageResult } from './index-map-pages';
import { ROOMS_PER_CHECK_STEP, type RoomToCheck } from './map-room-check';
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

export type MapScanStep =
  | { kind: 'read'; pageNumber: number }
  | { kind: 'check'; pageNumber: number; rooms: RoomToCheck[] };

/**
 * The scan's next step, in page order: read a page that hasn't been read, or
 * check the next batch of a read page's rooms. Null when everything is done.
 */
export function nextStep(scan: Pick<MapScan, 'mapPages' | 'pageResults'>): MapScanStep | null {
  for (const pageNumber of scan.mapPages) {
    const result = scan.pageResults.find((r) => r.pageNumber === pageNumber);
    if (!result) return { kind: 'read', pageNumber };
    if (result.roomsToCheck && result.roomsToCheck.length > 0) {
      return { kind: 'check', pageNumber, rooms: result.roomsToCheck.slice(0, ROOMS_PER_CHECK_STEP) };
    }
  }
  return null;
}

/** A page's result after a batch of its rooms was checked. */
export function afterRoomCheck(result: IndexMapPageResult, checked: RoomToCheck[]): IndexMapPageResult {
  const done = new Set(checked.map((r) => `${r.mapLabel}|${r.roomKey}`));
  const remaining = (result.roomsToCheck ?? []).filter((r) => !done.has(`${r.mapLabel}|${r.roomKey}`));
  return {
    ...result,
    roomsToCheck: remaining,
    roomsChecked: (result.roomsChecked ?? 0) + ((result.roomsToCheck?.length ?? 0) - remaining.length),
  };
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
  updated.status = nextStep(updated) === null ? 'done' : 'reading';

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

/** Saves how this file's maps relate to same-named maps in other uploads. */
export async function saveMapLinks(
  supabase: SupabaseClient,
  campaignId: string,
  fileName: string,
  mapLinks: MapLinks
): Promise<void> {
  const { error } = await supabase
    .from('module_map_scans')
    .update({ map_links: mapLinks, updated_at: new Date().toISOString() })
    .eq('campaign_id', campaignId)
    .eq('file_name', fileName);
  if (error) throw new Error(`Failed to save the map choice: ${error.message}`);
}

export async function deleteMapScan(supabase: SupabaseClient, campaignId: string, fileName: string): Promise<void> {
  const { error } = await supabase
    .from('module_map_scans')
    .delete()
    .eq('campaign_id', campaignId)
    .eq('file_name', fileName);
  if (error) throw new Error(`Failed to remove the map scan: ${error.message}`);
}
