// lib/mcp/tools/room-key.ts
// The module's own keyed entry for a mapped room: the text printed under the
// room's number in the module ("14. This open area is a small worship
// alcove…"). Module text is otherwise found by meaning, from the player's
// message, so "I search the room" rarely brings up the room's own entry, and
// a search for "Room 14" doesn't match a key printed as just "14.". This looks
// the entry up by its printed number instead, so the Game Master has it while
// the party is in the room.
//
// Numbered tables and lists ("2. Ghouls (2d4)") also start with a number, so
// passages are compared by what they hold: short rows are passed over when a
// real description exists. Room numbers repeat between levels, so when
// several descriptions remain, the one closest in meaning to the room's map
// reading (its level, shape and features) is used.
//
// An entry doesn't change during play: it is kept with the party's saved
// position when they move (update-location.ts) and in a small in-memory
// cache, so most turns don't look it up again.

import { embedText } from '@/lib/rag/embed';
import { normalizeRoomKey } from '@/lib/rag/map-links';
import { createClient } from '@/lib/supabase/server';
import type { MapRoomRecord } from './map-rooms';

/** Longest entry passed on; a keyed entry is usually a paragraph or two. */
const MAX_ENTRY_CHARS = 2_500;
/** Most passages that start with the number, from which the entry is chosen. */
const MAX_CANDIDATES = 50;
/** Shorter than this, a numbered passage is likely a table row or list item, not a room description. */
const MIN_DESCRIPTION_CHARS = 80;
/** How long a looked-up entry is reused in this server process. */
const CACHE_MS = 15 * 60 * 1000;
const CACHE_MAX = 500;

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The level's printed abbreviation, e.g. "Entrance Level (EL)" → "EL". Only
 * letters count: an all-digit "(1)" placed before a room number would turn
 * Room 14 into "114".
 */
export function levelAbbreviation(mapLabel: string): string | null {
  const match = mapLabel.match(/\(([A-Za-z][A-Za-z0-9]{0,5})\)/);
  return match ? match[1] : null;
}

/** Punctuation that can follow a room number in a module's key: "14." "14:" "14)" "14 —". */
const KEY_MARK = '[.:)–—-]';
/** Words some modules put before the number: "Room 14.", "AREA 14:". */
const KEY_WORD = '(room|area|location)';

/**
 * The start of a room's keyed entry, at the start of the text, a line, or
 * right after the end of a sentence (PDF text extraction can run lines
 * together), optionally after the level's abbreviation:
 * - the number and a mark: "14.", "EL 14:", "14)", "14 — Worship Alcove";
 * - "Room", "Area" or "Location" and the number, with a mark or at the end of
 *   a heading line: "Room 14.", "ROOM 14:", "Area 14" on its own line.
 * A bare number ending a line isn't matched (that is usually a page number),
 * and neither is a mention inside a sentence ("found in room 14. Then…",
 * "Room 14 is to the north"). Written so the same pattern works in JavaScript
 * and in Postgres regular expressions, both used case-insensitively.
 */
export function roomKeyPattern(roomKey: string, abbreviation: string | null): string {
  const key = escapeRegex(normalizeRoomKey(roomKey));
  const level = abbreviation ? `(${escapeRegex(abbreviation)}\\s*)?` : '';
  const withWord = `${KEY_WORD}\\s*${key}(\\s*${KEY_MARK}\\s|\\s*\\n)`;
  const bare = `${key}\\s*${KEY_MARK}\\s`;
  return `(^|\\n|[.!?"”)]\\s)\\s*${level}(${withWord}|${bare})`;
}

/** A later keyed entry in any of the forms above, with its number captured. */
const NEXT_ENTRY_SOURCE =
  `(?:\\n|[.!?"”)]\\s)\\s*(?:[A-Z]{1,6}\\s*)?` +
  `(?:(?:[Rr]oom|ROOM|[Aa]rea|AREA|[Ll]ocation|LOCATION)\\s*(\\d+)[A-Za-z]?(?:\\s*${KEY_MARK}\\s|\\s*\\n)` +
  `|(\\d+)[A-Za-z]?\\s*${KEY_MARK}\\s)`;

/**
 * The room's entry from a passage: from its number to the start of the next
 * room's entry (or the end of the passage). For a numbered room, only a higher
 * number ends it, so a numbered list inside the entry ("1. Potion of healing")
 * stays in. Null when the passage doesn't hold the entry.
 */
export function extractKeyedEntry(content: string, roomKey: string, abbreviation: string | null): string | null {
  const start = new RegExp(roomKeyPattern(roomKey, abbreviation), 'i').exec(content);
  if (!start) return null;
  const rest = content.slice(start.index + start[1].length);
  const ownNumber = /^\d+/.exec(normalizeRoomKey(roomKey));
  const next = new RegExp(NEXT_ENTRY_SOURCE, 'g');
  next.lastIndex = 1;
  let end = rest.length;
  for (let m = next.exec(rest); m; m = next.exec(rest)) {
    const number = Number(m[1] ?? m[2]);
    if (!ownNumber || number > Number(ownNumber[0])) {
      end = m.index + 1;
      break;
    }
  }
  const entry = rest.slice(0, end).trim();
  return entry.length > MAX_ENTRY_CHARS ? `${entry.slice(0, MAX_ENTRY_CHARS)}…` : entry;
}

/**
 * Which of several passages' entries to use, before comparing meaning: real
 * descriptions over short table rows, and the map's own module over other
 * uploads. Returns the passages still in the running, in order.
 */
export function shortlistEntries<T extends { entry: string; sameFile: boolean }>(found: T[]): T[] {
  const described = found.filter((f) => f.entry.length >= MIN_DESCRIPTION_CHARS);
  const pool = described.length > 0 ? described : found;
  const sameFile = pool.filter((f) => f.sameFile);
  return sameFile.length > 0 ? sameFile : pool;
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

function parseEmbedding(value: unknown): number[] | null {
  if (Array.isArray(value)) return value.map(Number);
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? parsed.map(Number) : null;
    } catch {
      return null;
    }
  }
  return null;
}

const cache = new Map<string, { entry: string | null; at: number }>();

function cacheKey(campaignId: string, room: MapRoomRecord): string {
  return [campaignId, room.fileName, room.pageNumber, room.sourceLabel, normalizeRoomKey(room.roomKey)].join('|');
}

/**
 * The module's keyed entry for a mapped room, or null when none is found.
 * Never throws: a failed lookup just leaves the entry out for that turn.
 */
export async function findRoomKeyText(campaignId: string, room: MapRoomRecord): Promise<string | null> {
  const key = cacheKey(campaignId, room);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.entry;

  const entry = await lookUpRoomKeyText(campaignId, room);
  if (entry === undefined) return null; // the lookup failed: try again next turn
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, { entry, at: Date.now() });
  return entry;
}

/** The entry, null when the module has none, or undefined when the lookup failed. */
async function lookUpRoomKeyText(campaignId: string, room: MapRoomRecord): Promise<string | null | undefined> {
  try {
    const abbreviation = levelAbbreviation(room.sourceLabel) ?? levelAbbreviation(room.mapLabel);
    const supabase = await createClient();
    const { data, error } = await supabase
      .from('campaign_embeddings')
      .select('id, content, metadata')
      .eq('campaign_id', campaignId)
      .eq('source_type', 'user_pdf')
      .neq('metadata->>category', 'map_layout')
      .filter('content', 'imatch', roomKeyPattern(room.roomKey, abbreviation))
      .limit(MAX_CANDIDATES);
    if (error) return undefined;
    if (!data || data.length === 0) return null;

    const found = (data as { id: string; content: string; metadata: Record<string, unknown> }[])
      .map((c) => ({
        id: c.id,
        entry: extractKeyedEntry(c.content, room.roomKey, abbreviation),
        // The module the map came from (an image map has no text of its own).
        sameFile: c.metadata?.title === room.fileName,
      }))
      .filter((c): c is { id: string; entry: string; sameFile: boolean } => !!c.entry);
    const shortlist = shortlistEntries(found);
    if (shortlist.length <= 1) return shortlist[0]?.entry ?? null;

    // Several levels number a room the same: pick the passage closest to this
    // room's map reading. Without the embedding service, the first one still beats none.
    try {
      const [query, vectors] = await Promise.all([
        embedText(`${room.sourceLabel} — Room ${room.roomKey}\n${room.content}`),
        supabase
          .from('campaign_embeddings')
          .select('id, embedding')
          .in(
            'id',
            shortlist.map((c) => c.id)
          ),
      ]);
      const byId = new Map(((vectors.data ?? []) as { id: string; embedding: unknown }[]).map((v) => [v.id, v.embedding]));
      let best = shortlist[0];
      let bestScore = -Infinity;
      for (const c of shortlist) {
        const vector = parseEmbedding(byId.get(c.id));
        const score = vector ? cosine(query, vector) : -Infinity;
        if (score > bestScore) {
          bestScore = score;
          best = c;
        }
      }
      return best.entry;
    } catch (err) {
      console.warn('[room-key] Could not compare room entries; using the first:', err);
      return shortlist[0].entry;
    }
  } catch (err) {
    console.warn('[room-key] Could not look up the room entry:', err);
    return undefined;
  }
}
