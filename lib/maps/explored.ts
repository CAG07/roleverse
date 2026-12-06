// lib/maps/explored.ts
// What the party has explored, for the session's fog-of-war map, kept in
// campaigns.explored_rooms as a list of short keys:
//   room|<file>|<page>|<room key>                  the trail of rooms, in order
//   found|<file>|<page>|<room key>|<wall>|<exit>   a hidden exit marked found
// The trail keeps its order, so two rooms next to each other in it are a
// move: walking through a secret door between them marks that door found.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { HiddenExit } from './fog';

/** Most entries kept; the oldest go first. */
export const MAX_EXPLORED_ENTRIES = 2000;

export interface ExploredRoom {
  fileName: string;
  pageNumber: number;
  roomKey: string;
}

const norm = (key: string) => key.trim().toLowerCase();

export function roomEntry(room: ExploredRoom): string {
  return `room|${room.fileName}|${room.pageNumber}|${norm(room.roomKey)}`;
}

export function foundEntry(
  room: ExploredRoom,
  exit: Pick<HiddenExit, 'direction' | 'via'>
): string {
  return `found|${room.fileName}|${room.pageNumber}|${norm(room.roomKey)}|${exit.direction ?? ''}|${exit.via}`;
}

/** The list with an entry added: a room only when it isn't already the last room in the trail; a found exit once. */
export function withEntry(list: string[], entry: string): string[] {
  if (entry.startsWith('room|')) {
    const lastRoom = [...list].reverse().find((e) => e.startsWith('room|'));
    if (lastRoom === entry) return list;
  } else if (list.includes(entry)) {
    return list;
  }
  const next = [...list, entry];
  return next.length > MAX_EXPLORED_ENTRIES ? next.slice(next.length - MAX_EXPLORED_ENTRIES) : next;
}

function parseRoom(entry: string): ExploredRoom | null {
  const parts = entry.split('|');
  if (parts[0] !== 'room' || parts.length < 4) return null;
  const pageNumber = Number(parts[parts.length - 2]);
  const roomKey = parts[parts.length - 1];
  const fileName = parts.slice(1, -2).join('|');
  return Number.isFinite(pageNumber) ? { fileName, pageNumber, roomKey } : null;
}

/** The explored rooms, as room entries (a set for lookups). */
export function exploredRoomSet(list: string[]): Set<string> {
  return new Set(list.filter((e) => e.startsWith('room|')));
}

/**
 * The hidden exits found: those marked by the player, plus each one the party
 * walked through (two rooms next to each other in the trail, on the same page,
 * joined by a hidden exit of either room).
 */
export function foundExitSet(
  list: string[],
  hiddenExits: (room: ExploredRoom) => HiddenExit[]
): Set<string> {
  const found = new Set(list.filter((e) => e.startsWith('found|')));
  const trail = list.map(parseRoom).filter((r): r is ExploredRoom => r !== null);
  for (let i = 1; i < trail.length; i++) {
    const [a, b] = [trail[i - 1], trail[i]];
    if (a.fileName !== b.fileName || a.pageNumber !== b.pageNumber) continue;
    for (const [from, to] of [
      [a, b],
      [b, a],
    ]) {
      for (const exit of hiddenExits(from)) {
        if (norm(exit.to) === norm(to.roomKey)) found.add(foundEntry(from, exit));
      }
    }
  }
  return found;
}

function asList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((e): e is string => typeof e === 'string') : [];
}

/**
 * Adds an entry to a campaign's list (read, add, write). Best effort: a lost
 * write in a race only leaves one room fogged. Works with the server or the
 * browser client; RLS limits it to the campaign's owner.
 */
export async function addExploredEntry(
  supabase: SupabaseClient,
  campaignId: string,
  entry: string
): Promise<void> {
  try {
    const { data, error } = await supabase
      .from('campaigns')
      .select('explored_rooms')
      .eq('id', campaignId)
      .maybeSingle();
    if (error || !data) return;
    const list = asList(data.explored_rooms);
    const next = withEntry(list, entry);
    if (next === list) return;
    const { error: writeError } = await supabase
      .from('campaigns')
      .update({ explored_rooms: next })
      .eq('id', campaignId);
    if (writeError) console.warn('[explored] Could not save:', writeError.message);
  } catch (err) {
    console.warn('[explored] Could not save:', err);
  }
}

export { asList as exploredList };
