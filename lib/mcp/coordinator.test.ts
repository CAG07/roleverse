// lib/mcp/coordinator.test.ts
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The router reads its model at load time; any value works for these tests.
  process.env.ANTHROPIC_HAIKU_MODEL ??= 'test-model';
});

import { routeByKeywords } from './coordinator';

describe('keyword routing fallback', () => {
  it("sends questions about a place's contents to the Game Master, who reads the module", () => {
    expect(routeByKeywords('Can you describe what is in room 7?')).toBe('game_master');
    expect(routeByKeywords('I am confused, you said room 7 is empty. What was in Room 7?')).toBe('game_master');
  });

  it('still sends past-tense recall to the Lore Keeper', () => {
    expect(routeByKeywords("What was the barkeep's name?")).toBe('lore_keeper');
    expect(routeByKeywords('What happened in the last session?')).toBe('lore_keeper');
  });
});
