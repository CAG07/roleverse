// lib/mcp/tools/room-key.test.ts
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import {
  dropOverlapCopies,
  earliestPassages,
  extractKeyedEntry,
  headingOffsets,
  keyNumberOf,
  levelAbbreviation,
  levelHeading,
  readEntry,
  roomKeyPattern,
  sectionAt,
  shortlistEntries,
  stitchFrom,
  type HeadingMark,
  type TextPlace,
} from './room-key';
import { chunkText } from '@/lib/rag/chunk';

describe('level sections', () => {
  it('finds headings by the line rule', () => {
    const found = (line: string, heading = 'ENTRANCE LEVEL') =>
      headingOffsets(line, heading).length > 0;
    expect(found('PART 3: KEY TO THE ENTRANCE LEVEL')).toBe(true);
    expect(found('THE ENTRANCE LEVEL (EL)')).toBe(true);
    expect(found('ENTRANCE LEVEL.')).toBe(true);
    expect(found('Entrance Level')).toBe(true);
    expect(found('LEVEL 1: THE CAVES', 'LEVEL 1')).toBe(true);
    expect(found('LEVEL 1 - THE CAVES', 'LEVEL 1')).toBe(true);
    expect(found('ENTRANCE LEVEL ENCOUNTERS')).toBe(false);
    expect(found('The ENTRANCE LEVEL is dark.')).toBe(false);
    expect(found('LEVEL 1-2', 'LEVEL 1')).toBe(false);
    expect(found('LEVEL 10', 'LEVEL 1')).toBe(false);
  });

  it('turns a map label into the heading a module prints', () => {
    expect(levelHeading('Entrance Level (EL)')).toBe('ENTRANCE LEVEL');
    expect(levelHeading('Guard Tower Level (TL)')).toBe('GUARD TOWER LEVEL');
    expect(levelHeading('L4')).toBeNull();
  });

  it('finds a heading in capitals as whole words, or on a line of its own in any case', () => {
    expect(headingOffsets('Intro.\nENTRANCE LEVEL\n1. Gate.', 'ENTRANCE LEVEL')).toEqual([7]);
    expect(headingOffsets('LEVEL 10 is below.', 'LEVEL 1')).toEqual([]);
    expect(headingOffsets('Text.\nEntrance Level\n1. Gate.', 'ENTRANCE LEVEL')).toEqual([6]);
    expect(headingOffsets('The Entrance Level lies above.', 'ENTRANCE LEVEL')).toEqual([]);
    expect(headingOffsets("THE LORD'S TOWER\n1. Hall.", 'THE LORD S TOWER')).toEqual([0]);
  });

  const place = (
    page: number,
    chunk = `c${page}`,
    offset = 0,
    order: number | null = null
  ): TextPlace => ({
    file: 'module.pdf',
    page,
    order,
    chunk,
    offset,
  });
  const mark = (
    heading: string,
    page: number,
    chunk = `c${page}`,
    offset = 0,
    order: number | null = null
  ): HeadingMark => ({
    ...place(page, chunk, offset, order),
    heading,
  });

  it('places a passage in the section of the last level heading before it', () => {
    // Silver Princess: ENTRANCE LEVEL on page 10, UPPER LEVEL on 19.
    const marks = [mark('ENTRANCE LEVEL', 10), mark('UPPER LEVEL', 19)];
    expect(sectionAt(place(14), marks)).toBe('ENTRANCE LEVEL');
    expect(sectionAt(place(22), marks)).toBe('UPPER LEVEL');
    expect(sectionAt(place(5), marks)).toBeNull();
  });

  it('tells rooms before and after a heading on the same page apart', () => {
    const marks = [mark('ENTRANCE LEVEL', 10), mark('UPPER LEVEL', 18, 'c18', 900)];
    expect(sectionAt(place(18, 'c18', 200), marks)).toBe('ENTRANCE LEVEL');
    expect(sectionAt(place(18, 'c18', 1200), marks)).toBe('UPPER LEVEL');
    expect(sectionAt(place(18, 'other', 0, 3), [mark('UPPER LEVEL', 18, 'c18', 0, 2)])).toBe(
      'UPPER LEVEL'
    );
    // Different chunks on one page with no recorded order: can't tell.
    expect(sectionAt(place(18, 'other'), marks)).toBe('unknown');
  });
});

describe('module key styles across systems', () => {
  it('reads letter-and-number keys with or without punctuation (WotC, Paizo)', () => {
    expect(
      extractKeyedEntry('K1. Front Courtyard. Ravens watch.\nK2. Center Court.', 'K1', null)
    ).toBe('K1. Front Courtyard. Ravens watch.');
    expect(
      extractKeyedEntry(
        'A1 Entrance Hall\nThe doors are oak.\nA2 Guard Post\nTwo guards.',
        'A1',
        null
      )
    ).toBe('A1 Entrance Hall\nThe doors are oak.');
  });

  it('reads DCC-style compound keys and stops at the next area', () => {
    expect(keyNumberOf('1-2')).toEqual([1, 2]);
    const text = 'Area 1-1 – The Entrance: A ramp descends.\nArea 1-2 – Guard Room: Two guards.';
    expect(extractKeyedEntry(text, '1-1', null)).toBe('Area 1-1 – The Entrance: A ramp descends.');
  });

  it("keeps a DCC area's own numbered list", () => {
    const text =
      'Area 1-2 – The Shrine: Roll 1d4:\n1. The idol glows.\n2. A ghost appears.\n3. Nothing.\nArea 1-3 – Hall';
    expect(extractKeyedEntry(text, '1-2', null)).toBe(
      'Area 1-2 – The Shrine: Roll 1d4:\n1. The idol glows.\n2. A ghost appears.\n3. Nothing.'
    );
  });

  it('keeps dice-range rows inside an area or room', () => {
    const area =
      'Area 1-2 - The Crypt: Roll 1d6 when opened:\n1-2: Nothing happens here.\n3-4: A skeleton rises.\n5-6: Gas.\nArea 1-3 - Hall';
    expect(extractKeyedEntry(area, '1-2', null)).toBe(
      'Area 1-2 - The Crypt: Roll 1d6 when opened:\n1-2: Nothing happens here.\n3-4: A skeleton rises.\n5-6: Gas.'
    );
    const room = '3. Den: Goblins dice here.\n3-4: they play dice.\n4. Store: Sacks.';
    expect(extractKeyedEntry(room, '3', null)).toBe(
      '3. Den: Goblins dice here.\n3-4: they play dice.'
    );
  });

  it('reads dotted keys and stops at the next one', () => {
    const text = '3.4. Guard Room: Two guards.\n3.5. Armory: Racks of spears.\n4. Next';
    expect(extractKeyedEntry(text, '3.4', null)).toBe('3.4. Guard Room: Two guards.');
  });

  it("doesn't take stat text for the next room's key", () => {
    const text =
      '14. Vault: The lock is tricky. DC15 Dexterity check opens it without the trap.\n15. Hall';
    expect(extractKeyedEntry(text, '14', null)).toBe(
      '14. Vault: The lock is tricky. DC15 Dexterity check opens it without the trap.'
    );
  });

  it('treats a level name inside a sentence as text, not a heading', () => {
    const text =
      '14. Shrine: The altar is cold. The DUNGEON MASTER should roll for surprise.\n15. Hall';
    expect(readEntry(text, '14', null, ['DUNGEON'])?.entry).toBe(
      '14. Shrine: The altar is cold. The DUNGEON MASTER should roll for surprise.'
    );
  });

  it('keeps a short entry that runs on past its chunk as a description', () => {
    const titleOnly = { entry: '14. Shrine of Orcus:', sameFile: true, runsOn: true };
    const rumour = {
      entry: `14. ${'A rumour about a shrine somewhere in the hills. '.repeat(3)}`,
      sameFile: true,
      runsOn: false,
    };
    expect(shortlistEntries([titleOnly, rumour])).toEqual([titleOnly, rumour]);
  });

  it('drops a heading copied into the next chunk’s overlap, keeping the one that orders correctly', () => {
    const chunk3 = 'x'.repeat(1000) + '\n12. Last room.\nDUNGEON LEVEL\n1. Guard.';
    const chunk4 = chunk3.slice(-200) + '\n2. Store.';
    const rows = new Map([
      ['c3', { id: 'c3', content: chunk3, metadata: {} }],
      ['c4', { id: 'c4', content: chunk4, metadata: {} }],
    ]);
    const at3 = chunk3.indexOf('DUNGEON LEVEL');
    const at4 = chunk4.indexOf('DUNGEON LEVEL');
    const marks = [
      { file: 'f', page: 9, order: 3, chunk: 'c3', offset: at3, heading: 'DUNGEON LEVEL' },
      { file: 'f', page: 9, order: 4, chunk: 'c4', offset: at4, heading: 'DUNGEON LEVEL' },
    ];
    const kept = dropOverlapCopies(marks, rows);
    expect(kept).toEqual([marks[1]]);
    // "12." in chunk 4's overlap comes before the heading copy there.
    const twelve = { file: 'f', page: 9, order: 4, chunk: 'c4', offset: chunk4.indexOf('12.') };
    expect(
      sectionAt(twelve, [
        { file: 'f', page: 2, order: null, chunk: 'c2', offset: 0, heading: 'ENTRANCE LEVEL' },
        ...kept,
      ])
    ).toBe('ENTRANCE LEVEL');
  });

  it('ignores a bare key with nothing after it', () => {
    expect(extractKeyedEntry('Contents\n1.\n1A. Two passageways.', '1', null)).toBeNull();
    expect(extractKeyedEntry('Contents\n1.\n1A. Two passageways.', '1A', null)).toBe(
      '1A. Two passageways.'
    );
  });

  it("stops at the next level's heading even when its rooms number from 1 again", () => {
    const text = '30. The last room. A throne.\nDUNGEON LEVEL\n1. Guard room.\n2. Store room.';
    expect(readEntry(text, '30', null, ['DUNGEON LEVEL'])).toMatchObject({
      entry: '30. The last room. A throne.',
      complete: true,
    });
  });
});

describe('stitchFrom', () => {
  it('rejoins an entry that starts near the end of one chunk and runs into the next', () => {
    const para = (n: number) =>
      `Paragraph ${n}. ${'The mosaic shows a red dragon and a silver maiden. '.repeat(14)}`;
    const page = [
      '11. A pool room.',
      para(1),
      `12. This hexagonal room is decorated with mosaic tiles.`,
      para(2),
      para(3),
    ].join('\n\n');
    const chunks = chunkText(page).map((content) => ({ content }));
    expect(chunks.length).toBeGreaterThan(1);
    const start = chunks.find((c) => c.content.includes('12. This hexagonal'))!;
    const entry = extractKeyedEntry(stitchFrom(start, [...chunks].reverse()), '12', null)!;
    expect(entry).toContain('12. This hexagonal room');
    expect(entry).toContain('Paragraph 3.');
    expect(entry.split('Paragraph 2.').length).toBe(2); // the overlap isn't repeated
  });

  it('follows the recorded chunk order when there is one', () => {
    const chunks = [
      { content: '11. A pool room. 12. A mosaic room begins here', chunkIndex: 0 },
      { content: 'Unrelated text from elsewhere on the page.', chunkIndex: 2 },
      { content: 'and the mosaic shows a red dragon. 13. A small room.', chunkIndex: 1 },
    ];
    const entry = extractKeyedEntry(stitchFrom(chunks[0], chunks), '12', null);
    expect(entry).toBe('12. A mosaic room begins here\nand the mosaic shows a red dragon.');
  });

  it('for chunks stored without order or overlap, reads on into the chunk keyed next', () => {
    const chunks = [
      { content: 'The pendant has no value. 12. This hexagonal room is decorated with mosaics.' },
      { content: 'The illusion fades. 18. A guard room.' },
      { content: 'A keyhole glows blue-white in the floor. 13. A small room.' },
    ];
    const entry = extractKeyedEntry(stitchFrom(chunks[0], chunks), '12', null);
    expect(entry).toBe(
      '12. This hexagonal room is decorated with mosaics.\nA keyhole glows blue-white in the floor.'
    );
  });

  it("stops at a page's last chunk instead of re-reading earlier ones", () => {
    const chunks = [
      { content: '12. A mosaic room.', chunkIndex: 0 },
      { content: 'The chest holds:\n1. Potion\n2. Scroll', chunkIndex: 1 },
    ];
    expect(stitchFrom(chunks[0], chunks)).toBe(
      '12. A mosaic room.\nThe chest holds:\n1. Potion\n2. Scroll'
    );
  });

  it('stops guessing when an unordered chunk without a key could be the real continuation', () => {
    const chunks = [
      { content: 'The pendant has no value. 12. This hexagonal room is decorated with mosaics.' },
      { content: 'A keyhole glows blue-white in the floor, and a slab may fall.' },
      { content: 'The illusion fades. 13. A small room.' },
    ];
    expect(stitchFrom(chunks[0], chunks)).toBe(chunks[0].content);
  });

  it('returns the chunk alone when nothing follows it', () => {
    const start = { content: '12. A small room.' };
    expect(stitchFrom(start, [start, { content: 'Unrelated text.' }])).toBe('12. A small room.');
  });
});

const PAGE = [
  '13. This small room is bare except for a broken stool.',
  '',
  '14. This open area is a small worship alcove. On a raised platform along the western wall is a',
  'beautifully carved statue of a woman holding a small girl child in her lap.',
  'A small opening beneath the inscription is the lock to open the compartment in the base of the',
  'statue. One of the gold coin like octagons found in room EL 6 will open it.',
  '',
  '15. A long hall with a statue at its east end.',
].join('\n');

describe('room key lookup', () => {
  it("reads the level's printed abbreviation", () => {
    expect(levelAbbreviation('Entrance Level (EL)')).toBe('EL');
    expect(levelAbbreviation('Level 4 Tower Top')).toBeNull();
  });

  it("extracts a room's entry up to the next numbered entry", () => {
    const entry = extractKeyedEntry(PAGE, '14', 'EL');
    expect(entry).toMatch(/^14\. This open area is a small worship alcove/);
    expect(entry).toContain('A small opening beneath the inscription');
    expect(entry).toContain('room EL 6 will open it.');
    expect(entry).not.toContain('15.');
    expect(entry).not.toContain('13.');
  });

  it('finds an entry run together with the text before it, but not a mention inside a sentence', () => {
    const runTogether =
      'The door is locked. 14. This open area is a small worship alcove. 15. A long hall.';
    expect(extractKeyedEntry(runTogether, '14', null)).toBe(
      '14. This open area is a small worship alcove.'
    );
    expect(
      extractKeyedEntry('The key is found in room 14. Then the party leaves.', '14', null)
    ).toBeNull();
  });

  it('accepts "Room 14" and the level abbreviation in front of the number', () => {
    expect(extractKeyedEntry('EL 14: A worship alcove.', 'Room 14', 'EL')).toBe(
      'EL 14: A worship alcove.'
    );
  });

  it('finds entries printed as "Room 14", "AREA 14:", "14 —" or a "Room 14" heading line', () => {
    const forms = [
      'Room 14. A worship alcove.\nRoom 15. A long hall.',
      'ROOM 14: A worship alcove.\nROOM 15: A long hall.',
      '14 — Worship Alcove. A raised platform.\n15 — Long Hall.',
      'Area 14\nA worship alcove.\nArea 15\nA long hall.',
    ];
    for (const text of forms) {
      const entry = extractKeyedEntry(text, '14', null);
      expect(entry, text).toMatch(/14/);
      expect(entry, text).toMatch(/[Ww]orship [Aa]lcove/);
      expect(entry, text).not.toMatch(/15/);
    }
  });

  it('keeps a numbered list inside the entry, stopping only at a higher room number', () => {
    const text =
      '14. An alcove. The chest holds:\n1. Potion of healing\n2. Scroll of light\n15. A long hall.';
    expect(extractKeyedEntry(text, '14', null)).toBe(
      '14. An alcove. The chest holds:\n1. Potion of healing\n2. Scroll of light'
    );
  });

  it('ignores an all-digit level abbreviation, which would make Room 14 match "114."', () => {
    expect(levelAbbreviation('Dungeon Level (1)')).toBeNull();
    expect(
      extractKeyedEntry('114. The throne room.', '14', levelAbbreviation('Dungeon Level (1)'))
    ).toBeNull();
  });

  it('prefers a real description to a table row, and the map’s own module', () => {
    const row = { entry: '2. Ghouls (2d4)', sameFile: true };
    const otherFile = {
      entry: `2. ${'A dusty guard room with a broken table. '.repeat(3)}`,
      sameFile: false,
    };
    const ownFile = {
      entry: `2. ${'A cold cellar lined with empty racks. '.repeat(3)}`,
      sameFile: true,
    };
    expect(shortlistEntries([row, otherFile, ownFile])).toEqual([ownFile]);
    expect(shortlistEntries([row, otherFile])).toEqual([otherFile]);
    expect(shortlistEntries([row])).toEqual([row]);
  });

  it('ignores page numbers and mentions of a room inside a sentence', () => {
    expect(extractKeyedEntry('end of the page.\n14\nNext page text.', '14', null)).toBeNull();
    expect(extractKeyedEntry('The door is open. Room 14 is to the north.', '14', null)).toBeNull();
  });

  it('escapes the room key so it is matched literally', () => {
    // Keys are compared without case: the pattern is used case-insensitively.
    expect(extractKeyedEntry('1A. A guard post.', '1A', null)).toBe('1A. A guard post.');
    expect(roomKeyPattern('1A', null)).toContain('1a');
    expect(roomKeyPattern('2+', null)).toContain('2\\+');
    expect(extractKeyedEntry('2+. Odd key.', '2+', null)).toBe('2+. Odd key.');
  });
});

describe('earliestPassages', () => {
  const at = (page: number, order: number | null) => ({ place: { file: 'f', page, order, chunk: `c${page}.${order}`, offset: 0 } });
  it('keeps the passage that comes first in the module', () => {
    expect(earliestPassages([at(32, 0), at(19, 2), at(19, 1)])).toEqual([at(19, 1)]);
  });
  it('keeps every passage on the first page when the order there is unknown', () => {
    expect(earliestPassages([at(19, null), at(19, 3), at(32, 0)])).toEqual([at(19, null), at(19, 3)]);
  });
});

describe('earliestPassages across files', () => {
  it("doesn't compare page numbers between different uploads", () => {
    const a = { place: { file: 'a.pdf', page: 19, order: 0, chunk: 'a', offset: 0 } };
    const b = { place: { file: 'b.pdf', page: 3, order: 0, chunk: 'b', offset: 0 } };
    expect(earliestPassages([a, b])).toEqual([a, b]);
  });
});
