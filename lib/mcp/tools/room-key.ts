// lib/mcp/tools/room-key.ts
// The module's own keyed entry for a mapped room: the text printed under the
// room's number in the module ("14. This open area is a small worship
// alcove…"). Module text is otherwise found by meaning, from the player's
// message, so "I search the room" rarely brings up the room's own entry, and
// a search for "Room 14" doesn't match a key printed as just "14.". This looks
// the entry up by its printed key instead, so the Game Master has it while
// the party is in the room.
//
// Finding the right passage:
// - Keys in the common printed forms: "14.", "Room 14:", "AREA 14 —", "EL 14",
//   "A1 Entrance Hall", or "Room 14" on a heading line (roomKeyPattern).
// - Numbered tables and lists ("2. Ghouls (2d4)") also start with a number:
//   real descriptions win over short rows, and the map's own module first.
// - Room numbers repeat between levels: a passage counts for a level when the
//   last level heading before it, on the page or earlier, is that level's
//   ("ENTRANCE LEVEL", or "Entrance Level" on a line of its own).
// - What's still tied is settled by meaning, against the room's map reading.
//
// Reading all of it: an entry often starts near the end of a stored chunk.
// It is read on through the page's following chunks, and onto the next page,
// until the next room's key or the next level's heading.
//
// An entry doesn't change during play: it is kept with the party's saved
// position and in a small in-memory cache, so most turns don't look it up.

import { embedText } from '@/lib/rag/embed';
import { normalizeRoomKey } from '@/lib/rag/map-links';
import { createClient } from '@/lib/supabase/server';
import type { MapRoomRecord } from './map-rooms';

/** Longest entry passed on: most are a paragraph or two, but a trapped or magical room runs long (Silver Princess Entrance Level Room 12 is about 3,000 characters). */
const MAX_ENTRY_CHARS = 4_000;
/** Most passages that start with the key, from which the entry is chosen. */
const MAX_CANDIDATES = 50;
/** Shorter than this, a numbered passage is likely a table row or list item, not a room description. */
const MIN_DESCRIPTION_CHARS = 80;
/** How long a looked-up entry is reused in this server process. */
const CACHE_MS = 15 * 60 * 1000;
const CACHE_MAX = 500;
/** Characters each stored chunk repeats from the end of the one before it (chunk.ts). */
const CHUNK_OVERLAP = 200;
/** Most chunks followed on one page when an entry runs on. */
const MAX_STITCHED_CHUNKS = 8;
/** Most heading-bearing chunks read to place passages in level sections. */
const MAX_HEADING_ROWS = 1_000;

/**
 * Bumped when the lookup changes, so entries saved with the party's position
 * by an older version are looked up again rather than reused.
 */
export const ROOM_KEY_VERSION = 5;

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

/** The word a module may key its rooms with ("Area 1-2", "ROOM 14"). */
const KEYED_WITH_WORD = /\b(?:room|area|location)\b/i;
/** Words some modules put before the number: "Room 14.", "AREA 14:". */
const KEY_WORD = '(room|area|location)';

/** Keys of letters and numbers ("A1", "C12", "B3a"), which newer modules print without punctuation. */
function isLetterNumberKey(key: string): boolean {
  return /^[a-z]{1,3}\d+[a-z]?$/i.test(key);
}

/**
 * The start of a room's keyed entry, at the start of the text, a line, or
 * right after the end of a sentence (PDF text extraction can run lines
 * together), optionally after the level's abbreviation:
 * - the key and a mark: "14.", "EL 14:", "14)", "14 — Worship Alcove";
 * - "Room", "Area" or "Location" and the key, with a mark or at the end of a
 *   heading line: "Room 14.", "ROOM 14:", "Area 14" on its own line;
 * - a letter-and-number key followed by its title: "A1 Entrance Hall".
 * A bare number ending a line isn't matched (that is usually a page number),
 * and neither is a mention inside a sentence ("found in room 14. Then…",
 * "Room 14 is to the north"). Written so the same pattern works in JavaScript
 * and in Postgres regular expressions, both used case-insensitively.
 */
export function roomKeyPattern(roomKey: string, abbreviation: string | null): string {
  const normalized = normalizeRoomKey(roomKey);
  const key = escapeRegex(normalized);
  const level = abbreviation ? `(${escapeRegex(abbreviation)}\\s*)?` : '';
  const forms = [`${KEY_WORD}\\s*${key}(\\s*${KEY_MARK}\\s|\\s*\\n)`, `${key}\\s*${KEY_MARK}\\s`];
  if (isLetterNumberKey(normalized)) forms.push(`${key}\\s+[a-z]`);
  return `(^|\\n|[.!?"”)]\\s)\\s*${level}(${forms.join('|')})`;
}

/** A key's number, or numbers for a compound key ("1-2" in DCC modules, "3.4"), as compared in order. */
type KeyNumber = number[];

/** The number(s) of a key: "14" → [14], "1-2" → [1, 2], "12A" → [12]; null for a key with no leading number. */
export function keyNumberOf(key: string): KeyNumber | null {
  const match = /^\d+(?:[-.]\d+)*/.exec(key);
  return match ? match[0].split(/[-.]/).map(Number) : null;
}

/** Negative, zero or positive as key number a comes before, with, or after b ("1-2" after "1-1", "2" after "1-9"). */
function compareKeyNumbers(a: KeyNumber, b: KeyNumber): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? -1) - (b[i] ?? -1);
    if (d !== 0) return d;
  }
  return 0;
}

/** Digits of a key: "14", or a compound "1-2" (DCC) / "3.4". */
const KEY_DIGITS = '(\\d+(?:[-.]\\d+)*)';

/**
 * Any keyed entry in the forms above, with its number and letter captured
 * (number in groups 1, 3, 5; letter in 2, 4, 6). `boundary` is what may come
 * before it. The unpunctuated letter-and-number form ("A2 Guard Post") is only
 * looked for in modules keyed that way (`letterNumber`): elsewhere it would
 * match stat text such as "DC15 Dexterity".
 */
function entryPattern(boundary: string, letterNumber = false): RegExp {
  return new RegExp(
    `(?:${boundary})\\s*(?:[A-Z]{1,6}\\s*)?` +
      `(?:(?:[Rr]oom|ROOM|[Aa]rea|AREA|[Ll]ocation|LOCATION)\\s*${KEY_DIGITS}([A-Za-z]?)(?:\\s*${KEY_MARK}\\s|\\s*\\n)` +
      `|${KEY_DIGITS}([A-Za-z]?)\\s*${KEY_MARK}\\s` +
      (letterNumber ? `|[A-Z]{1,3}${KEY_DIGITS}([a-z]?)\\s+[A-Z]` : '|(?!)()()') +
      ')',
    'g'
  );
}

function matchedKeyNumber(m: RegExpExecArray): KeyNumber {
  return keyNumberOf(m[1] ?? m[3] ?? m[5]) ?? [];
}

function matchedKeyLetter(m: RegExpExecArray): string {
  return (m[2] ?? m[4] ?? m[6] ?? '').toLowerCase();
}

/** The key numbers in a passage, in order. */
function keyNumbers(text: string, letterNumber = false): KeyNumber[] {
  const numbers: KeyNumber[] = [];
  const re = entryPattern('^|\\n|[.!?"”)]\\s', letterNumber);
  for (let m = re.exec(text); m; m = re.exec(text)) numbers.push(matchedKeyNumber(m));
  return numbers;
}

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

/** Longest line still treated as a heading line. */
const MAX_HEADING_LINE = 80;

/**
 * Where a level's heading is printed in a passage. One rule, the way modules
 * print section titles:
 * - a line written entirely in capitals that ends with the level's name, or
 *   gives it before a colon or dash
 *   ("KEY TO THE ENTRANCE LEVEL", "LEVEL 1: THE CAVES"; not "LEVEL 10" for
 *   "LEVEL 1", nor "ENTRANCE LEVEL ENCOUNTERS"), or
 * - a line that is only the level's name, in any capitalisation ("Entrance
 *   Level").
 * The name inside an ordinary sentence ("The DUNGEON MASTER should roll…")
 * doesn't count. Punctuation between words is allowed ("LORD'S TOWER" for
 * the heading "LORD S TOWER").
 */
export function headingOffsets(content: string, heading: string): number[] {
  const words = heading.split(' ').map(escapeRegex).join('[^A-Za-z0-9\\n]{1,3}');
  // The name ends the heading (perhaps with its abbreviation, "(EL)", or a
  // full stop), or a title follows it after a colon or a spaced dash:
  // "ENTRANCE LEVEL ENCOUNTERS" is a table about the level, not its key, and
  // "LEVEL 1-2" is another level, not "LEVEL 1".
  const inLine = new RegExp(
    `(?<![A-Za-z0-9])${words}(?=(?:\\s*\\([A-Za-z]{1,4}\\))?(?:\\s*\\.?\\s*$|\\s*:|\\s+[-–—]\\s))`
  );
  const wholeLine = new RegExp(`^\\s*(${words})\\s*:?\\s*$`, 'i');
  const offsets: number[] = [];
  let lineStart = 0;
  for (const line of content.split('\n')) {
    if (line.trim().length <= MAX_HEADING_LINE) {
      const letters = line.replace(/[^A-Za-z]/g, '');
      const allCapitals = letters.length >= 4 && letters === letters.toUpperCase();
      const capitals = allCapitals ? inLine.exec(line) : null;
      const own = wholeLine.exec(line);
      if (capitals) offsets.push(lineStart + capitals.index);
      else if (own) offsets.push(lineStart + line.indexOf(own[1]));
    }
    lineStart += line.length + 1;
  }
  return offsets;
}

/** A place in a module: page, chunk order on the page (when stored), chunk, and offset in the chunk. */
export interface TextPlace {
  file: string;
  page: number;
  order: number | null;
  chunk: string;
  offset: number;
}

/** Where a level heading is printed. */
export interface HeadingMark extends TextPlace {
  heading: string;
}

/** Whether a heading comes before a passage: true, false, or null when their order on a page isn't known. */
function comesBefore(mark: TextPlace, place: TextPlace): boolean | null {
  if (mark.page !== place.page) return mark.page < place.page;
  if (mark.chunk === place.chunk) return mark.offset < place.offset;
  if (mark.order !== null && place.order !== null) return mark.order < place.order;
  return null;
}

/**
 * The level section a passage sits in: the last level heading printed before
 * it in the same module. 'unknown' when a heading on the same page can't be
 * placed before or after it; null when no heading comes before it.
 */
export function sectionAt(place: TextPlace, marks: HeadingMark[]): string | 'unknown' | null {
  let last: HeadingMark | null = null;
  for (const mark of marks) {
    if (mark.file !== place.file) continue;
    const before = comesBefore(mark, place);
    if (before === null) return 'unknown';
    if (!before) continue;
    if (
      !last ||
      mark.page > last.page ||
      (mark.page === last.page && (comesBefore(last, mark) ?? mark.offset > last.offset))
    ) {
      last = mark;
    }
  }
  return last ? last.heading : null;
}

/**
 * The room's entry from a passage: from its key to the start of the next
 * room's entry, the next level's heading, or the end of the passage.
 * `complete` says whether it ended at one of those (rather than running off
 * the end). For a numbered room, only a higher number ends it, so a numbered
 * list inside the entry ("1. Potion of healing") stays in. Null when the
 * passage doesn't hold the entry.
 */
export function readEntry(
  content: string,
  roomKey: string,
  abbreviation: string | null,
  stopHeadings: string[] = []
): { entry: string; complete: boolean; keyOffset: number } | null {
  const start = new RegExp(roomKeyPattern(roomKey, abbreviation), 'i').exec(content);
  if (!start) return null;
  const keyOffset = start.index + start[1].length;
  const rest = content.slice(keyOffset);
  const ownKey = normalizeRoomKey(roomKey);
  const ownNumber = keyNumberOf(ownKey);
  const ownLetter = /^\d+(?:[-.]\d+)*([a-z]?)$/.exec(ownKey)?.[1] ?? '';
  const ownWord = KEYED_WITH_WORD.test(start[0]);
  let end = rest.length;
  const next = entryPattern('\\n|[.!?"”)]\\s', isLetterNumberKey(ownKey));
  next.lastIndex = 1;
  for (let m = next.exec(rest); m; m = next.exec(rest)) {
    const number = matchedKeyNumber(m);
    // A key of another shape is a list or table row inside the entry: a
    // plain "2." inside DCC area "1-2", a dice range "3-4:" inside room "3".
    if (ownNumber && number.length !== ownNumber.length) continue;
    // Keyed with "Area"/"Room" ("Area 1-2"), the next room is too; a bare
    // "3-4:" there is a dice range.
    if (ownWord && !KEYED_WITH_WORD.test(m[0])) continue;
    // The next room: a higher number, or the same number with another letter
    // ("1A" after "1"). A lower number is a list inside this entry.
    const order = ownNumber ? compareKeyNumbers(number, ownNumber) : 1;
    if (order > 0 || (order === 0 && matchedKeyLetter(m) !== ownLetter)) {
      end = m.index + 1;
      break;
    }
  }
  for (const heading of stopHeadings) {
    const at = headingOffsets(rest, heading).find((o) => o > 0);
    if (at !== undefined && at < end) end = at;
  }
  const entry = rest.slice(0, end).trim();
  // Only the key, with nothing after it, isn't an entry.
  if (!/[A-Za-z]{3}/.test(entry.slice(start[0].length - start[1].length))) return null;
  return {
    entry: entry.length > MAX_ENTRY_CHARS ? `${entry.slice(0, MAX_ENTRY_CHARS)}…` : entry,
    complete: end < rest.length || entry.length > MAX_ENTRY_CHARS,
    keyOffset,
  };
}

/** The room's entry from a passage (see readEntry), or null. */
export function extractKeyedEntry(
  content: string,
  roomKey: string,
  abbreviation: string | null
): string | null {
  return readEntry(content, roomKey, abbreviation)?.entry ?? null;
}

/**
 * The passages that come first in the module: on the earliest page, and on
 * that page the earliest chunk when the order is known. Others on the same
 * spot stay in the running.
 */
export function earliestPassages<T extends { place: TextPlace }>(found: T[]): T[] {
  // Page numbers only compare within one file.
  if (found.length < 2 || new Set(found.map((c) => c.place.file)).size > 1) return found;
  const firstPage = Math.min(...found.map((c) => c.place.page));
  const onPage = found.filter((c) => c.place.page === firstPage);
  const ordered = onPage.filter((c) => c.place.order !== null);
  if (ordered.length !== onPage.length) return onPage;
  const firstOrder = Math.min(...ordered.map((c) => c.place.order!));
  return onPage.filter((c) => c.place.order === firstOrder);
}

/**
 * Which of several passages' entries to use: real descriptions over short
 * table rows, and the map's own module over other uploads. Returns the
 * passages still in the running, in order.
 */
export function shortlistEntries<T extends { entry: string; sameFile: boolean; runsOn?: boolean }>(
  found: T[]
): T[] {
  // An entry that runs on past the end of its chunk ("14. Shrine of Orcus:"
  // at the bottom of a page) is a description still to be read in full.
  const described = found.filter((f) => f.entry.length >= MIN_DESCRIPTION_CHARS || f.runsOn);
  const pool = described.length > 0 ? described : found;
  const sameFile = pool.filter((f) => f.sameFile);
  return sameFile.length > 0 ? sameFile : pool;
}

/** One stored chunk of a page: its text and, for files indexed since it was recorded, its place on the page. */
export interface PageChunk {
  content: string;
  chunkIndex?: number;
}

/** How much of `next`'s start repeats the end of `previous` (0 when it doesn't). */
function overlapLength(previous: string, next: string): number {
  const tail = previous.slice(-CHUNK_OVERLAP).trimStart();
  const start = next.trimStart();
  return tail.length >= 40 && start.startsWith(tail) ? next.length - start.length + tail.length : 0;
}

/**
 * The chunk that follows `current` on its page, or null when it can't be told
 * for certain:
 * - by its recorded place (chunkIndex), for files indexed since that is stored
 *   (and only that way: the last chunk of a page has no next one);
 * - else by the overlap each chunk repeats from the end of the one before;
 * - else, for chunks stored without either, by room numbers: the chunk whose
 *   first keyed room comes soonest after the last one in `current`, but only
 *   when every other chunk on the page is keyed; a chunk without a key could
 *   be the real continuation, and guessing past it would drop text.
 */
function nextChunk(
  current: PageChunk,
  candidates: PageChunk[],
  letterNumber: boolean
): { chunk: PageChunk; skip: number } | null {
  if (current.chunkIndex !== undefined) {
    const byIndex = candidates.find((c) => c.chunkIndex === current.chunkIndex! + 1);
    return byIndex
      ? { chunk: byIndex, skip: overlapLength(current.content, byIndex.content) }
      : null;
  }
  const byOverlap = candidates.find((c) => overlapLength(current.content, c.content) > 0);
  if (byOverlap)
    return { chunk: byOverlap, skip: overlapLength(current.content, byOverlap.content) };
  const last = keyNumbers(current.content, letterNumber).at(-1);
  if (last === undefined) return null;
  let best: { chunk: PageChunk; first: KeyNumber } | null = null;
  for (const c of candidates) {
    const first = keyNumbers(c.content, letterNumber)[0];
    if (first === undefined) return null;
    if (compareKeyNumbers(first, last) > 0 && (!best || compareKeyNumbers(first, best.first) < 0)) {
      best = { chunk: c, first };
    }
  }
  return best ? { chunk: best.chunk, skip: 0 } : null;
}

/**
 * A page's text from one chunk onward. A page is stored as several chunks, so
 * an entry that starts near the end of one is read on into the next (see
 * nextChunk), without repeating any overlap.
 */
export function stitchFrom(
  start: PageChunk,
  pageChunks: PageChunk[],
  letterNumber = false
): string {
  let text = start.content;
  let current = start;
  const used = new Set<string>([start.content]);
  for (let i = 0; i < MAX_STITCHED_CHUNKS; i++) {
    const next = nextChunk(
      current,
      pageChunks.filter((c) => !used.has(c.content)),
      letterNumber
    );
    if (!next) break;
    used.add(next.chunk.content);
    const added = next.chunk.content.slice(next.skip);
    text += next.skip > 0 ? added : `\n${added}`;
    current = next.chunk;
  }
  return text;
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
  return [
    campaignId,
    room.fileName,
    room.pageNumber,
    room.sourceLabel,
    normalizeRoomKey(room.roomKey),
  ].join('|');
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
  cache.delete(key);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, { entry, at: Date.now() });
  return entry;
}

interface StoredRow {
  id: string;
  content: string;
  metadata: Record<string, unknown>;
}

interface Candidate extends PageChunk {
  id: string;
  place: TextPlace;
  entry: string;
  sameFile: boolean;
  /** The entry runs on past the end of this chunk. */
  runsOn: boolean;
}

type Supabase = Awaited<ReturnType<typeof createClient>>;

function chunkIndexOf(metadata: Record<string, unknown> | undefined): number | undefined {
  return typeof metadata?.chunkIndex === 'number' ? metadata.chunkIndex : undefined;
}

function placeOf(row: StoredRow, offset: number): TextPlace {
  return {
    file: String(row.metadata?.title ?? ''),
    page: Number(row.metadata?.pageNumber),
    order: chunkIndexOf(row.metadata) ?? null,
    chunk: row.id,
    offset,
  };
}

/** Module text rows (not map readings) of this campaign's uploads. */
function moduleRows(supabase: Supabase, campaignId: string, columns: string) {
  return supabase
    .from('campaign_embeddings')
    .select(columns)
    .eq('campaign_id', campaignId)
    .eq('source_type', 'user_pdf')
    .neq('metadata->>category', 'map_layout');
}

const headingCache = new Map<string, { marks: HeadingMark[]; at: number }>();

/**
 * Where the given level headings are printed in the given modules, cached
 * for a while per module (headings don't change between turns). Empty when
 * they can't be loaded in full, which leaves passages unranked by section
 * rather than ranked on partial information.
 */
async function loadHeadingMarks(
  supabase: Supabase,
  campaignId: string,
  files: string[],
  headings: string[],
  /** Changes when a file is indexed again, so marks of replaced chunks aren't reused. */
  indexVersion: string
): Promise<HeadingMark[]> {
  if (headings.length === 0 || files.length === 0) return [];
  const key = JSON.stringify([campaignId, [...files].sort(), [...headings].sort(), indexVersion]);
  const hit = headingCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.marks;

  // One narrow query per heading: its words as whole words, any case, then
  // the exact heading-line rule below. Headings hold only capitals, digits
  // and spaces, so the pattern needs no further escaping.
  const results = await Promise.all(
    headings.map((h) =>
      moduleRows(supabase, campaignId, 'id, content, metadata')
        .in('metadata->>title', files)
        .filter('content', 'imatch', `\\m${h.split(' ').join('[^[:alnum:]]{1,3}')}\\M`)
        .limit(MAX_HEADING_ROWS)
    )
  );
  if (results.some((r) => r.error || !r.data || r.data.length >= MAX_HEADING_ROWS)) return [];
  const rows = new Map<string, StoredRow>();
  for (const r of results)
    for (const row of r.data as unknown as StoredRow[]) rows.set(row.id, row);

  const marks: HeadingMark[] = [];
  for (const row of rows.values()) {
    for (const heading of headings) {
      for (const offset of headingOffsets(row.content, heading))
        marks.push({ ...placeOf(row, offset), heading });
    }
  }
  const found = dropOverlapCopies(
    marks.filter((m) => Number.isFinite(m.page)),
    rows
  );
  headingCache.delete(key);
  if (headingCache.size >= CACHE_MAX) headingCache.delete(headingCache.keys().next().value!);
  headingCache.set(key, { marks: found, at: Date.now() });
  return found;
}

/**
 * A heading in the last 200 characters of a chunk is printed again at the
 * start of the next chunk (the overlap). Ordered by chunk alone, the earlier
 * copy would place text that comes before the heading in the next chunk after
 * it; so when the next chunk holds the copy, the earlier one is dropped.
 */
export function dropOverlapCopies(
  marks: HeadingMark[],
  rows: Map<string, StoredRow>
): HeadingMark[] {
  return marks.filter((m) => {
    if (m.order === null) return true;
    const length = rows.get(m.chunk)?.content.length ?? 0;
    if (m.offset < length - CHUNK_OVERLAP) return true;
    return !marks.some(
      (n) =>
        n !== m &&
        n.heading === m.heading &&
        n.file === m.file &&
        n.page === m.page &&
        n.order === m.order! + 1 &&
        n.offset < CHUNK_OVERLAP
    );
  });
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
    const { data, error } = await moduleRows(supabase, campaignId, 'id, content, metadata')
      .filter('content', 'imatch', roomKeyPattern(room.roomKey, abbreviation))
      .limit(MAX_CANDIDATES);
    if (error) return undefined;
    if (!data || data.length === 0) return null;

    const ownHeadings = [
      ...new Set(
        [room.sourceLabel, room.mapLabel].map(levelHeading).filter((h): h is string => !!h)
      ),
    ];
    const allHeadings = [
      ...new Set([
        ...ownHeadings,
        ...levelLabels.map(levelHeading).filter((h): h is string => !!h),
      ]),
    ];
    const otherHeadings = allHeadings.filter((h) => !ownHeadings.includes(h));

    const found: Candidate[] = [];
    for (const row of data as unknown as StoredRow[]) {
      const read = readEntry(row.content, room.roomKey, abbreviation, otherHeadings);
      if (!read?.entry) continue;
      found.push({
        id: row.id,
        content: row.content,
        chunkIndex: chunkIndexOf(row.metadata),
        place: placeOf(row, read.keyOffset),
        entry: read.entry,
        // The module the map came from (an image map has no text of its own).
        sameFile: row.metadata?.title === room.fileName,
        runsOn: !read.complete,
      });
    }
    if (found.length === 0) return null;

    // Real descriptions and the map's own module first. In a module that
    // prints this level's heading, only passages in its section count (or on
    // a page where it can't be told): introductions, rumour tables and other
    // levels' sections number things too, and no entry is better than the
    // wrong one.
    let shortlist = shortlistEntries(found);
    if (ownHeadings.length > 0) {
      const files = [...new Set(found.map((c) => c.place.file))];
      // The candidates' index runs: a file indexed again gets new ones.
      const indexVersion = [
        ...new Set((data as unknown as StoredRow[]).map((r) => String(r.metadata?.indexRun ?? ''))),
      ]
        .sort()
        .join(',');
      const marks = await loadHeadingMarks(supabase, campaignId, files, allHeadings, indexVersion);
      const printsOwn = new Set(
        marks.filter((m) => ownHeadings.includes(m.heading)).map((m) => m.file)
      );
      const rank = (c: Candidate) => {
        if (!printsOwn.has(c.place.file)) return 1;
        const section = sectionAt(c.place, marks);
        if (section === 'unknown') return 1;
        return section !== null && ownHeadings.includes(section) ? 0 : 2;
      };
      shortlist = shortlistEntries(found.filter((c) => rank(c) < 2));
      const best = Math.min(...shortlist.map(rank));
      shortlist = shortlist.filter((c) => rank(c) === best);
      // Within the level's own section, the room key comes before any
      // appendix (encounter or treasure tables numbered the same way).
      if (best === 0) shortlist = earliestPassages(shortlist);
    }

    const chosen = await chooseCandidate(supabase, room, shortlist);
    if (!chosen) return null;
    return await readWholeEntry(supabase, campaignId, room, chosen, abbreviation, otherHeadings);
  } catch (err) {
    console.warn('[room-key] Could not look up the room entry:', err);
    return undefined;
  }
}

/**
 * The chosen passage's whole entry: read on through the rest of its page and,
 * when the page's chunks are in a known order and the entry is still running
 * at the bottom, onto the next page.
 */
async function readWholeEntry(
  supabase: Supabase,
  campaignId: string,
  room: MapRoomRecord,
  chosen: Candidate,
  abbreviation: string | null,
  stopHeadings: string[]
): Promise<string> {
  const { file, page } = chosen.place;
  if (!Number.isFinite(page)) return chosen.entry;
  const pageChunks = async (pageNumber: number): Promise<PageChunk[]> => {
    const { data } = await moduleRows(supabase, campaignId, 'content, metadata')
      .eq('metadata->>title', file)
      .eq('metadata->>pageNumber', String(pageNumber));
    return ((data ?? []) as unknown as StoredRow[]).map((r) => ({
      content: r.content,
      chunkIndex: chunkIndexOf(r.metadata),
    }));
  };

  const letterNumber = isLetterNumberKey(normalizeRoomKey(room.roomKey));
  let text = stitchFrom(chosen, await pageChunks(page), letterNumber);
  let read = readEntry(text, room.roomKey, abbreviation, stopHeadings);
  if (read && !read.complete && chosen.chunkIndex !== undefined) {
    const nextPage = await pageChunks(page + 1);
    const top = nextPage.find((c) => c.chunkIndex === 0);
    if (top) {
      text += `\n${stitchFrom(top, nextPage, letterNumber)}`;
      read = readEntry(text, room.roomKey, abbreviation, stopHeadings);
    }
  }
  return read?.entry ?? chosen.entry;
}

/**
 * Of the passages still in the running, the one closest in meaning to the
 * room's map reading. Without the embedding service, the first one still
 * beats none.
 */
async function chooseCandidate(
  supabase: Supabase,
  room: MapRoomRecord,
  shortlist: Candidate[]
): Promise<Candidate | null> {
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
    const byId = new Map(
      ((vectors.data ?? []) as { id: string; embedding: unknown }[]).map((v) => [v.id, v.embedding])
    );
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
