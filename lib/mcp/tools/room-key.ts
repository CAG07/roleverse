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

/** Longest entry passed on: most are a paragraph or two, but a trapped or magical room runs long (Silver Princess Entrance Level Room 12 is about 3,000 characters). */
const MAX_ENTRY_CHARS = 4_000;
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

/**
 * Bumped when the lookup changes, so entries saved with the party's position
 * by an older version are looked up again rather than reused.
 */
export const ROOM_KEY_VERSION = 2;

/**
 * The section heading a module prints for a level, from its map label:
 * "Entrance Level (EL)" → "ENTRANCE LEVEL". Null when too short to be a
 * reliable heading.
 */
export function levelHeading(mapLabel: string): string | null {
  const heading = mapLabel
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^A-Za-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
  return heading.length >= 6 ? heading : null;
}

/** Pages of one module that print level headings, and which headings each prints. */
export type HeadingPages = { page: number; headings: string[] }[];

/**
 * The level section a page sits in: the last page at or before it that prints
 * exactly one level heading. Null when there is none, or when that page prints
 * several (a contents page or an appendix table naming every level).
 */
export function sectionOf(page: number, headingPages: HeadingPages): string | null {
  const before = headingPages.filter((h) => h.page <= page).sort((a, b) => b.page - a.page)[0];
  return before && before.headings.length === 1 ? before.headings[0] : null;
}

/** Characters each stored chunk repeats from the end of the one before it (chunk.ts). */
const CHUNK_OVERLAP = 200;
/** Most chunks followed when an entry runs on past the end of one. */
const MAX_STITCHED_CHUNKS = 6;

/** One stored chunk of a page: its text and, for files indexed since it was recorded, its place on the page. */
export interface PageChunk {
  content: string;
  chunkIndex?: number;
}

/** The room numbers keyed in a passage, in order ("12. …", "Room 13:"). */
function keyNumbers(text: string): number[] {
  const numbers: number[] = [];
  const re = new RegExp(`(?:^|${NEXT_ENTRY_SOURCE.slice(3)}`, 'g');
  for (let m = re.exec(text); m; m = re.exec(text)) numbers.push(Number(m[1] ?? m[2]));
  return numbers;
}

/**
 * The chunk that follows `current` on its page:
 * - by its recorded place (chunkIndex), for files indexed since that was stored;
 * - else by the overlap each chunk repeats from the end of the one before;
 * - else, for chunks stored without either, by room numbers: the chunk whose
 *   first keyed room comes soonest after the last one in `current`.
 */
function nextChunk(current: PageChunk, candidates: PageChunk[]): { chunk: PageChunk; skip: number } | null {
  if (current.chunkIndex !== undefined) {
    const byIndex = candidates.find((c) => c.chunkIndex === current.chunkIndex! + 1);
    if (byIndex) return { chunk: byIndex, skip: overlapLength(current.content, byIndex.content) };
  }
  const tail = current.content.slice(-CHUNK_OVERLAP).trimStart();
  if (tail.length >= 40) {
    const byOverlap = candidates.find((c) => c.content.trimStart().startsWith(tail));
    if (byOverlap) return { chunk: byOverlap, skip: overlapLength(current.content, byOverlap.content) };
  }
  const last = keyNumbers(current.content).at(-1);
  if (last === undefined) return null;
  let best: { chunk: PageChunk; first: number } | null = null;
  for (const c of candidates) {
    const first = keyNumbers(c.content)[0];
    if (first !== undefined && first > last && (!best || first < best.first)) best = { chunk: c, first };
  }
  return best ? { chunk: best.chunk, skip: 0 } : null;
}

/** How much of `next`'s start repeats the end of `previous` (0 when it doesn't). */
function overlapLength(previous: string, next: string): number {
  const tail = previous.slice(-CHUNK_OVERLAP).trimStart();
  const start = next.trimStart();
  return tail.length > 0 && start.startsWith(tail) ? next.length - start.length + tail.length : 0;
}

/**
 * A page's text from one chunk onward. A page is stored as several chunks, so
 * an entry that starts near the end of one is read on into the next (see
 * nextChunk), without repeating any overlap, and comes back whole.
 */
export function stitchFrom(start: PageChunk, pageChunks: PageChunk[]): string {
  let text = start.content;
  let current = start;
  const used = new Set<PageChunk>([start]);
  for (let i = 0; i < MAX_STITCHED_CHUNKS; i++) {
    const next = nextChunk(
      current,
      pageChunks.filter((c) => !used.has(c) && c.content !== current.content)
    );
    if (!next) break;
    used.add(next.chunk);
    const added = next.chunk.content.slice(next.skip);
    text += next.skip > 0 ? added : `\n${added}`;
    current = next.chunk;
  }
  return text;
}

const cache = new Map<string, { entry: string | null; at: number }>();

function cacheKey(campaignId: string, room: MapRoomRecord): string {
  return [campaignId, room.fileName, room.pageNumber, room.sourceLabel, normalizeRoomKey(room.roomKey)].join('|');
}

/**
 * The module's keyed entry for a mapped room, or null when none is found.
 * levelLabels: the names of all the campaign's maps, so the module's section
 * headings for other levels can be recognised. Never throws: a failed lookup
 * just leaves the entry out for that turn.
 */
export async function findRoomKeyText(
  campaignId: string,
  room: MapRoomRecord,
  levelLabels: string[] = []
): Promise<string | null> {
  const key = cacheKey(campaignId, room);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.entry;

  const entry = await lookUpRoomKeyText(campaignId, room, levelLabels);
  if (entry === undefined) return null; // the lookup failed: try again next turn
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, { entry, at: Date.now() });
  return entry;
}

interface Candidate extends PageChunk {
  id: string;
  title: string;
  page: number;
  entry: string;
  sameFile: boolean;
}

function chunkIndexOf(metadata: Record<string, unknown> | undefined): number | undefined {
  return typeof metadata?.chunkIndex === 'number' ? metadata.chunkIndex : undefined;
}

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** Each module's pages that print one of the given level headings (matched in capitals, as printed). */
async function loadHeadingPages(supabase: Supabase, campaignId: string, headings: string[]): Promise<Map<string, HeadingPages>> {
  const byFile = new Map<string, HeadingPages>();
  if (headings.length === 0) return byFile;
  const { data } = await supabase
    .from('campaign_embeddings')
    .select('content, metadata')
    .eq('campaign_id', campaignId)
    .eq('source_type', 'user_pdf')
    .neq('metadata->>category', 'map_layout')
    .or(headings.map((h) => `content.like."*${h}*"`).join(','))
    .limit(300);
  for (const row of (data ?? []) as { content: string; metadata: Record<string, unknown> }[]) {
    const title = String(row.metadata?.title ?? '');
    const page = Number(row.metadata?.pageNumber);
    if (!Number.isFinite(page)) continue;
    const found = headings.filter((h) => row.content.includes(h));
    const pages = byFile.get(title) ?? [];
    const existing = pages.find((p) => p.page === page);
    if (existing) existing.headings = [...new Set([...existing.headings, ...found])];
    else pages.push({ page, headings: found });
    byFile.set(title, pages);
  }
  return byFile;
}

/** The entry, null when the module has none, or undefined when the lookup failed. */
async function lookUpRoomKeyText(
  campaignId: string,
  room: MapRoomRecord,
  levelLabels: string[]
): Promise<string | null | undefined> {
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

    let found: Candidate[] = (data as { id: string; content: string; metadata: Record<string, unknown> }[])
      .map((c) => ({
        id: c.id,
        content: c.content,
        chunkIndex: chunkIndexOf(c.metadata),
        title: String(c.metadata?.title ?? ''),
        page: Number(c.metadata?.pageNumber),
        entry: extractKeyedEntry(c.content, room.roomKey, abbreviation) ?? '',
        // The module the map came from (an image map has no text of its own).
        sameFile: c.metadata?.title === room.fileName,
      }))
      .filter((c) => !!c.entry);
    if (found.length === 0) return null;

    // The level's own section of the module first: modules print a heading
    // ("ENTRANCE LEVEL") before each level's keyed rooms, and a room number
    // repeats in every level's section and in appendix tables.
    const ownHeading = levelHeading(room.sourceLabel) ?? levelHeading(room.mapLabel);
    if (ownHeading && found.length > 1) {
      const headings = [
        ...new Set([room.sourceLabel, room.mapLabel, ...levelLabels].map(levelHeading).filter((h): h is string => !!h)),
      ];
      const headingPages = await loadHeadingPages(supabase, campaignId, headings);
      const rank = (c: Candidate) => {
        const section = Number.isFinite(c.page) ? sectionOf(c.page, headingPages.get(c.title) ?? []) : null;
        return section === ownHeading ? 0 : section === null ? 1 : 2;
      };
      const best = Math.min(...found.map(rank));
      found = found.filter((c) => rank(c) === best);
    }

    const chosen = await chooseCandidate(supabase, room, shortlistEntries(found));
    if (!chosen) return null;

    // The whole entry: it can start near the end of a stored chunk and run on
    // into the next ones on the same page.
    if (!Number.isFinite(chosen.page)) return chosen.entry;
    const { data: pageRows } = await supabase
      .from('campaign_embeddings')
      .select('content, metadata')
      .eq('campaign_id', campaignId)
      .eq('source_type', 'user_pdf')
      .neq('metadata->>category', 'map_layout')
      .eq('metadata->>title', chosen.title)
      .eq('metadata->>pageNumber', String(chosen.page));
    const pageChunks: PageChunk[] = ((pageRows ?? []) as { content: string; metadata: Record<string, unknown> }[]).map(
      (r) => ({ content: r.content, chunkIndex: chunkIndexOf(r.metadata) })
    );
    return extractKeyedEntry(stitchFrom(chosen, pageChunks), room.roomKey, abbreviation) ?? chosen.entry;
  } catch (err) {
    console.warn('[room-key] Could not look up the room entry:', err);
    return undefined;
  }
}

/**
 * Of the passages still in the running, the one closest in meaning to the
 * room's map reading. Without the embedding service, the first one still
 * beats none.
 */
async function chooseCandidate(supabase: Supabase, room: MapRoomRecord, shortlist: Candidate[]): Promise<Candidate | null> {
  if (shortlist.length <= 1) return shortlist[0] ?? null;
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
    return best;
  } catch (err) {
    console.warn('[room-key] Could not compare room entries; using the first:', err);
    return shortlist[0];
  }
}
