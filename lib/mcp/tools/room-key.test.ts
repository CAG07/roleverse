// lib/mcp/tools/room-key.test.ts
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import { extractKeyedEntry, levelAbbreviation, roomKeyPattern } from './room-key';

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
    const runTogether = 'The door is locked. 14. This open area is a small worship alcove. 15. A long hall.';
    expect(extractKeyedEntry(runTogether, '14', null)).toBe('14. This open area is a small worship alcove.');
    expect(extractKeyedEntry('The key is found in room 14. Then the party leaves.', '14', null)).toBeNull();
  });

  it('accepts "Room 14" and the level abbreviation in front of the number', () => {
    expect(extractKeyedEntry('EL 14: A worship alcove.', 'Room 14', 'EL')).toBe('EL 14: A worship alcove.');
  });

  it('escapes the room key so it is matched literally', () => {
    // Keys are compared without case: the pattern is used case-insensitively.
    expect(extractKeyedEntry('1A. A guard post.', '1A', null)).toBe('1A. A guard post.');
    expect(roomKeyPattern('1A', null)).toContain('1a');
    expect(roomKeyPattern('2+', null)).toContain('2\\+');
    expect(extractKeyedEntry('2+. Odd key.', '2+', null)).toBe('2+. Odd key.');
  });
});
