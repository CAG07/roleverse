// lib/rag/map-scans.test.ts
import { describe, expect, it } from 'vitest';

import { CLAIM_TIMEOUT_MS, afterRoomCheck, nextStep, toMapScan } from './map-scans';

const result = (pageNumber: number) => ({ pageNumber, mapsFound: 1, roomsFound: 10, truncated: false, read: true });
const room = (roomKey: string) => ({ mapLabel: 'Entrance Level (EL)', roomKey });

describe('nextStep', () => {
  it('reads the first map page without a result', () => {
    expect(nextStep({ mapPages: [3, 18, 30], pageResults: [result(3)] })).toEqual({ kind: 'read', pageNumber: 18 });
  });

  it("checks a read page's rooms before reading the next page, a batch at a time", () => {
    const rooms = ['1', '2', '3', '4', '5', '6', '7', '8'].map(room);
    const step = nextStep({ mapPages: [3, 18], pageResults: [{ ...result(3), roomsToCheck: rooms, roomsChecked: 0 }] });
    expect(step).toEqual({ kind: 'check', pageNumber: 3, rooms: rooms.slice(0, 6) });
  });

  it('is null once every page is read and every room checked, unreadable pages included', () => {
    expect(
      nextStep({
        mapPages: [3, 18],
        pageResults: [{ ...result(3), roomsToCheck: [], roomsChecked: 10 }, { ...result(18), read: false }],
      })
    ).toBeNull();
  });
});

describe('afterRoomCheck', () => {
  it('takes tried rooms off the queue, counting failures apart from checks', () => {
    const page = { ...result(3), roomsToCheck: [room('1'), room('2'), room('3')], roomsChecked: 4 };
    expect(afterRoomCheck(page, [room('1'), room('2')], [room('1')])).toEqual({
      ...page,
      roomsToCheck: [room('3')],
      roomsChecked: 5,
      roomsUnchecked: 1,
    });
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
