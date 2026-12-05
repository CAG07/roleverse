// lib/rag/map-scans.test.ts
import { describe, expect, it } from 'vitest';

import { CLAIM_TIMEOUT_MS, nextUnreadPage, scanCanRetry, scanNeedsRestart, toMapScan } from './map-scans';
import { MAP_SCAN_VERSION } from './map-scan-version';

const result = (pageNumber: number) => ({ pageNumber, mapsFound: 1, roomsFound: 10, truncated: false, read: true });

describe('scanNeedsRestart and scanCanRetry', () => {
  const clean = {
    status: 'done' as const,
    pageResults: [result(3), result(18)],
    version: MAP_SCAN_VERSION,
    busy: false,
  };

  it('never restarts a current, clean scan, so maps are read once', () => {
    expect(scanNeedsRestart(clean)).toBe(false);
    expect(scanCanRetry(clean)).toBe(false);
  });

  it('reads a file never read, or read by an older version, without offering Try again', () => {
    expect(scanNeedsRestart(null)).toBe(true);
    expect(scanNeedsRestart({ ...clean, version: MAP_SCAN_VERSION - 1 })).toBe(true);
    expect(scanCanRetry({ ...clean, version: MAP_SCAN_VERSION - 1 })).toBe(false);
  });

  it('offers Try again when the scan failed or a page was unreadable or cut off', () => {
    for (const scan of [
      { ...clean, status: 'failed' as const },
      { ...clean, pageResults: [result(3), { ...result(18), read: false }] },
      { ...clean, pageResults: [{ ...result(3), truncated: true }] },
    ]) {
      expect(scanCanRetry(scan)).toBe(true);
      expect(scanNeedsRestart(scan)).toBe(true);
    }
  });

  it('leaves a running scan alone', () => {
    const running = { ...clean, status: 'reading' as const, busy: true };
    expect(scanNeedsRestart(running)).toBe(false);
    expect(scanCanRetry(running)).toBe(false);
    expect(scanCanRetry({ ...clean, status: 'reading' as const })).toBe(false);
  });

  it('starts an interrupted page search over', () => {
    expect(scanNeedsRestart({ ...clean, status: 'finding' as const })).toBe(true);
  });
});

describe('nextUnreadPage', () => {
  it('returns the first map page without a result', () => {
    expect(nextUnreadPage({ mapPages: [3, 18, 30], pageResults: [result(3)] })).toBe(18);
  });

  it('is null once every map page has a result, unreadable pages included', () => {
    expect(
      nextUnreadPage({ mapPages: [3, 18], pageResults: [result(3), { ...result(18), read: false }] })
    ).toBeNull();
  });
});

describe('toMapScan', () => {
  const row = {
    file_name: '123-module.pdf',
    status: 'reading' as const,
    map_pages: [3, 18],
    page_results: [result(3)],
    error: null,
  };
  const now = Date.parse('2026-10-31T12:00:00Z');

  it('is busy while a fresh claim is held', () => {
    const claimedAt = new Date(now - 60_000).toISOString();
    expect(toMapScan({ ...row, claimed_at: claimedAt }, now).busy).toBe(true);
  });

  it('treats a claim older than the request time limit as abandoned', () => {
    const claimedAt = new Date(now - CLAIM_TIMEOUT_MS - 1000).toISOString();
    expect(toMapScan({ ...row, claimed_at: claimedAt }, now).busy).toBe(false);
  });

  it('maps columns and tolerates missing lists', () => {
    expect(toMapScan({ ...row, map_pages: null, page_results: null, claimed_at: null }, now)).toEqual({
      fileName: '123-module.pdf',
      status: 'reading',
      mapPages: [],
      pageResults: [],
      error: null,
      busy: false,
      version: 1,
      createdAt: new Date(0).toISOString(),
      mapLinks: {},
    });
  });

  it('reads the upload time and map choices', () => {
    const links = { '1|Level 4': { mode: 'separate' as const, target: null, name: 'Tower Top' } };
    const scan = toMapScan({ ...row, claimed_at: null, created_at: '2026-12-01T00:00:00Z', map_links: links }, now);
    expect(scan.createdAt).toBe('2026-12-01T00:00:00Z');
    expect(scan.mapLinks).toEqual(links);
  });
});
