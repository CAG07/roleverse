// lib/maps/explored.ts
// What the party has explored, for the session's fog-of-war map, kept in
// campaigns.explored_rooms as a list of short keys. <map> is the scanned
// map's own label, so two maps printed on one page stay apart.
//   room|<file>|<page>|<map>|<room key>     a move the Game Master recorded
//   seen|<file>|<page>|<map>|<room key>     a position the player set by hand
//   mark|<file>|<page>|<map>|<room key>     a room the player marked explored on the map
//   found|<file>|<page>|<map>|<room key>|<wall>|<exit>  a hidden exit marked found
//                                           (by the player on the map, or by the Game Master's
//                                           recordHiddenExitFound when the party finds it in play)
// The room and seen entries form the party's trail, in order. Two Game
// Master moves next to each other in it are a walk from one room to the
// next: going through a secret door between them marks that door found. A
// position set by hand (a correction, say) never counts as a walk. A room
// marked explored is not part of the trail (the party didn't move), so the
// player can unmark it again; a room on the trail stays explored for good.

import type { SupabaseClient } from '@supabase/supabase-js';
import { normKey, type HiddenExit } from './fog';

/** Most entries kept. Repeat visits go first, then the oldest rooms; found marks are kept. */
export const MAX_EXPLORED_ENTRIES = 2000;

export interface ExploredRoom {
  fileName: string;
  pageNumber: number;
  /** The scanned map's own label. */
  mapLabel: string;
  roomKey: string;
}

type TrailKind = 'room' | 'seen';

/** A room's identity in the list: file, page, map and key. */
export function roomId(room: ExploredRoom): string {
  return `${room.fileName}|${room.pageNumber}|${room.mapLabel}|${normKey(room.roomKey)}`;
}

/** A move the Game Master recorded. */
export function roomEntry(room: ExploredRoom): string {
  return `room|${roomId(room)}`;
}

/** A position the player set by hand. */
export function seenEntry(room: ExploredRoom): string {
  return `seen|${roomId(room)}`;
}

/** A room the player marked explored on the map, without moving the party. */
export function markEntry(room: ExploredRoom): string {
  return `mark|${roomId(room)}`;
}

export function foundEntry(
  room: ExploredRoom,
  exit: Pick<HiddenExit, 'direction' | 'via'>
): string {
  return `found|${roomId(room)}|${exit.direction ?? ''}|${exit.via}`;
}

interface TrailStep extends ExploredRoom {
  kind: TrailKind;
  id: string;
}

/** A room, seen or mark entry's room. */
function parseRoomEntry(entry: string): (ExploredRoom & { kind: string; id: string }) | null {
  const parts = entry.split('|');
  const kind = parts[0];
  if ((kind !== 'room' && kind !== 'seen' && kind !== 'mark') || parts.length < 5) return null;
  const roomKey = parts[parts.length - 1];
  const mapLabel = parts[parts.length - 2];
  const pageNumber = Number(parts[parts.length - 3]);
  const fileName = parts.slice(1, -3).join('|');
  if (!Number.isFinite(pageNumber)) return null;
  const room = { fileName, pageNumber, mapLabel, roomKey };
  return { ...room, kind, id: roomId(room) };
}

function parseTrail(entry: string): TrailStep | null {
  const step = parseRoomEntry(entry);
  return step && (step.kind === 'room' || step.kind === 'seen')
    ? { ...step, kind: step.kind }
    : null;
}

const isTrail = (entry: string) => entry.startsWith('room|') || entry.startsWith('seen|');

/**
 * Keeps the list within MAX_EXPLORED_ENTRIES: repeat visits go first (the
 * room stays explored through its later visit), then the oldest trail
 * entries. Found marks are never dropped.
 */
function trimmed(list: string[]): string[] {
  if (list.length <= MAX_EXPLORED_ENTRIES) return list;
  let excess = list.length - MAX_EXPLORED_ENTRIES;
  const lastIndex = new Map<string, number>();
  list.forEach((e, i) => {
    const step = parseTrail(e);
    if (step) lastIndex.set(step.id, i);
  });
  let next = list.filter((e, i) => {
    if (excess === 0) return true;
    const step = parseTrail(e);
    if (step && lastIndex.get(step.id)! > i) {
      excess--;
      return false;
    }
    return true;
  });
  next = next.filter((e) => {
    if (excess === 0 || !isTrail(e)) return true;
    excess--;
    return false;
  });
  return next;
}

/** The list with an entry added: a trail entry unless it repeats the last place in the trail; a found mark once. */
export function withEntry(list: string[], entry: string): string[] {
  const step = parseTrail(entry);
  if (step) {
    const last = [...list].reverse().find(isTrail);
    const lastStep = last ? parseTrail(last) : null;
    if (lastStep && lastStep.id === step.id && lastStep.kind === step.kind) return list;
  } else if (list.includes(entry)) {
    return list;
  }
  return trimmed([...list, entry]);
}

/** The explored rooms' ids (roomId): the whole trail and the rooms marked explored. */
export function exploredRoomSet(list: string[]): Set<string> {
  return new Set(list.map(parseRoomEntry).flatMap((s) => (s ? [s.id] : [])));
}

/** The rooms (roomId) only marked explored, not on the trail: the ones the player may unmark. */
export function markedOnlySet(list: string[]): Set<string> {
  const trail = new Set(list.map(parseTrail).flatMap((s) => (s ? [s.id] : [])));
  return new Set(
    list
      .map(parseRoomEntry)
      .flatMap((s) => (s && s.kind === 'mark' && !trail.has(s.id) ? [s.id] : []))
  );
}

/**
 * The hidden exits found: those the player marked, plus each one the party
 * walked through (two Game Master moves next to each other in the trail, on
 * the same map, joined by a hidden exit of either room, directly or along a
 * corridor).
 */
export function foundExitSet(
  list: string[],
  hiddenExits: (room: ExploredRoom) => HiddenExit[]
): Set<string> {
  const found = new Set(list.filter((e) => e.startsWith('found|')));
  const trail = list.map(parseTrail).filter((s): s is TrailStep => s !== null);
  for (let i = 1; i < trail.length; i++) {
    const [a, b] = [trail[i - 1], trail[i]];
    if (a.kind !== 'room' || b.kind !== 'room') continue;
    if (a.fileName !== b.fileName || a.pageNumber !== b.pageNumber || a.mapLabel !== b.mapLabel)
      continue;
    for (const [from, to] of [
      [a, b],
      [b, a],
    ]) {
      const toKey = normKey(to.roomKey);
      for (const exit of hiddenExits(from)) {
        if (normKey(exit.to) === toKey || exit.reaches.some((k) => normKey(k) === toKey)) {
          found.add(foundEntry(from, exit));
        }
      }
    }
  }
  return found;
}

function asList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((e): e is string => typeof e === 'string') : [];
}

/** The list without a room's mark (only the mark: trail entries and found marks stay). */
export function withoutMark(list: string[], room: ExploredRoom): string[] {
  const mark = markEntry(room);
  return list.includes(mark) ? list.filter((e) => e !== mark) : list;
}

/**
 * Changes a campaign's list (read, change, write); true when saved or nothing
 * needed changing. Best effort: a lost write in a race only leaves one room
 * fogged or one mark to make again. Works with the server or the browser
 * client; RLS limits it to the campaign's owner.
 */
async function editExploredList(
  supabase: SupabaseClient,
  campaignId: string,
  edit: (list: string[]) => string[]
): Promise<boolean> {
  try {
    const { data, error } = await supabase
      .from('campaigns')
      .select('explored_rooms')
      .eq('id', campaignId)
      .maybeSingle();
    if (error || !data) return false;
    const list = asList(data.explored_rooms);
    const next = edit(list);
    if (next === list) return true;
    const { error: writeError } = await supabase
      .from('campaigns')
      .update({ explored_rooms: next })
      .eq('id', campaignId);
    if (writeError) {
      console.warn('[explored] Could not save:', writeError.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[explored] Could not save:', err);
    return false;
  }
}

/** Adds an entry to a campaign's list; true when saved. */
export function addExploredEntry(
  supabase: SupabaseClient,
  campaignId: string,
  entry: string
): Promise<boolean> {
  return editExploredList(supabase, campaignId, (list) => withEntry(list, entry));
}

/** Removes a room's mark from a campaign's list; true when saved. */
export function removeExploredMark(
  supabase: SupabaseClient,
  campaignId: string,
  room: ExploredRoom
): Promise<boolean> {
  return editExploredList(supabase, campaignId, (list) => withoutMark(list, room));
}

export { asList as exploredList };
