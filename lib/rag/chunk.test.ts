// lib/rag/chunk.test.ts
import { describe, expect, it } from 'vitest';

import { chunkText } from './chunk';

describe('chunkText', () => {
  it('keeps short text whole', () => {
    expect(chunkText('One short paragraph.')).toEqual(['One short paragraph.']);
  });

  it('overlaps chunks split inside one long paragraph, as it does between paragraphs', () => {
    // A module page often comes out of a PDF as one long paragraph of single lines.
    const page = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} describes the room.`).join(' ');
    const chunks = chunkText(page);
    expect(chunks.length).toBeGreaterThan(1);
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i].startsWith(chunks[i - 1].slice(-200))).toBe(true);
      expect(chunks[i].length).toBeLessThanOrEqual(1200);
    }
  });

  it('loses no text', () => {
    const page = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} describes the room.`).join(' ');
    const joined = chunkText(page).join(' ');
    for (let i = 0; i < 60; i++) expect(joined).toContain(`Sentence number ${i} describes`);
  });
});
