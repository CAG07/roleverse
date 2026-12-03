// lib/sessions/index-session-log.test.ts
import { describe, expect, it } from 'vitest';

import { chunkTranscript } from './index-session-log';

const DATE = 'Dec 3, 2026';

describe('chunkTranscript', () => {
  it('labels speakers and starts with the session date', () => {
    const [excerpt] = chunkTranscript(
      [
        { role: 'player', content: 'I ask the smith his name.' },
        { role: 'agent', agentType: 'game_master', content: '"Brannoc," he grunts.' },
        { role: 'oracle', content: 'Yes, but…' },
      ],
      DATE
    );
    expect(excerpt).toBe(
      `Session of ${DATE}:\n\nPlayer: I ask the smith his name.\n\nGame Master: "Brannoc," he grunts.\n\nOracle: Yes, but…`
    );
  });

  it('groups lines into excerpts of about 1,500 characters', () => {
    const entries = Array.from({ length: 40 }, (_, i) => ({ role: 'player', content: `${i} `.padEnd(200, 'x') }));
    const excerpts = chunkTranscript(entries, DATE);
    expect(excerpts.length).toBeGreaterThan(1);
    for (const excerpt of excerpts) {
      expect(excerpt.length).toBeLessThanOrEqual(1_500);
      expect(excerpt.startsWith(`Session of ${DATE}:`)).toBe(true);
    }
    // Every line survives, in order.
    const joined = excerpts.join('\n');
    entries.forEach((e, i) => expect(joined).toContain(`Player: ${i} `));
  });

  it('splits a single very long entry', () => {
    const excerpts = chunkTranscript([{ role: 'player', content: 'y'.repeat(4_000) }], DATE);
    expect(excerpts.length).toBe(3);
    const text = excerpts.map((e) => e.split('\n\n').slice(1).join('\n\n')).join('');
    expect(text).toBe(`Player: ${'y'.repeat(4_000)}`);
  });

  it('skips empty entries and returns nothing for an empty transcript', () => {
    expect(chunkTranscript([{ role: 'player', content: '  ' }, {}], DATE)).toEqual([]);
    expect(chunkTranscript([], DATE)).toEqual([]);
  });
});
