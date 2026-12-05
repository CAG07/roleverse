// lib/mcp/tools/room-key.ts
// The module's own keyed entry for a mapped room: the text printed under the
// room's number in the module ("14. This open area is a small worship
// alcove…"). Module text is otherwise found by meaning, from the player's
// message, so "I search the room" rarely brings up the room's own entry, and
// a search for "Room 14" doesn't match a key printed as just "14.". This looks
// the entry up by its printed number instead, so the Game Master always has
// it while the party is in the room.
//
// Room numbers repeat between levels, so when several entries start with the
// same number, the one closest in meaning to the room's map reading (its
// level, shape and features) is used. Read only; nothing is stored.

import { embedText } from '@/lib/rag/embed';
import { normalizeRoomKey } from '@/lib/rag/map-links';
import { createClient } from '@/lib/supabase/server';
import type { MapRoomRecord } from './map-rooms';

/** Longest entry passed on; a keyed entry is usually a paragraph or two. */
const MAX_ENTRY_CHARS = 2_500;
/** Most candidate passages compared when a number appears on several levels. */
const MAX_CANDIDATES = 20;

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The level's printed abbreviation, e.g. "Entrance Level (EL)" → "EL". */
export function levelAbbreviation(mapLabel: string): string | null {
  const match = mapLabel.match(/\(([A-Za-z0-9]{1,6})\)/);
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

/** The start of the next keyed entry after a room's: another number in any of the forms above. */
const NEXT_ENTRY = new RegExp(
  `(?:\\n|[.!?"”)]\\s)\\s*(?:[A-Z]{1,6}\\s*)?` +
    `(?:(?:[Rr]oom|ROOM|[Aa]rea|AREA|[Ll]ocation|LOCATION)\\s*\\d+[A-Za-z]?(?:\\s*${KEY_MARK}\\s|\\s*\\n)` +
    `|\\d+[A-Za-z]?\\s*${KEY_MARK}\\s)`
);

/**
 * The room's entry from a passage: from its number to the start of the next
 * numbered entry (or the end of the passage). Null when the passage doesn't
 * hold the entry.
 */
export function extractKeyedEntry(content: string, roomKey: string, abbreviation: string | null): string | null {
  const start = new RegExp(roomKeyPattern(roomKey, abbreviation), 'i').exec(content);
  if (!start) return null;
  const from = start.index + start[1].length;
  const rest = content.slice(from);
  const next = NEXT_ENTRY.exec(rest.slice(1));
  const entry = (next ? rest.slice(0, next.index + 2) : rest).trim();
  return entry.length > MAX_ENTRY_CHARS ? `${entry.slice(0, MAX_ENTRY_CHARS)}…` : entry;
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

interface Candidate {
  content: string;
  metadata: Record<string, unknown>;
  embedding: unknown;
}

/**
 * The module's keyed entry for a mapped room, or null when none is found.
 * Never throws: a failed lookup just leaves the entry out for that turn.
 */
export async function findRoomKeyText(campaignId: string, room: MapRoomRecord): Promise<string | null> {
  try {
    const abbreviation = levelAbbreviation(room.sourceLabel) ?? levelAbbreviation(room.mapLabel);
    const supabase = await createClient();
    const { data, error } = await supabase
      .from('campaign_embeddings')
      .select('content, metadata, embedding')
      .eq('campaign_id', campaignId)
      .eq('source_type', 'user_pdf')
      .neq('metadata->>category', 'map_layout')
      .filter('content', 'imatch', roomKeyPattern(room.roomKey, abbreviation))
      .limit(MAX_CANDIDATES);
    if (error || !data || data.length === 0) return null;

    let candidates = data as Candidate[];
    // The module the map came from, when it has the entry (an image map has no text of its own).
    const sameFile = candidates.filter((c) => c.metadata?.title === room.fileName);
    if (sameFile.length > 0) candidates = sameFile;

    let best = candidates[0];
    if (candidates.length > 1) {
      // Several levels number a room the same: pick the passage closest to
      // this room's map reading (its level, shape and features).
      const query = await embedText(`${room.sourceLabel} — Room ${room.roomKey}\n${room.content}`);
      let bestScore = -Infinity;
      for (const c of candidates) {
        const vector = parseEmbedding(c.embedding);
        const score = vector ? cosine(query, vector) : -Infinity;
        if (score > bestScore) {
          bestScore = score;
          best = c;
        }
      }
    }
    return extractKeyedEntry(best.content, room.roomKey, abbreviation);
  } catch (err) {
    console.warn('[room-key] Could not look up the room entry:', err);
    return null;
  }
}
